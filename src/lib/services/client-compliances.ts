import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { addDays, dateOnly, todayDateOnly, toIsoDate } from "@/lib/dates";
import { GST_TYPE_KEYS, gstItemApplies, type GstType } from "@/lib/domain/gst-type";
import { parseSchedule, type Schedule } from "@/lib/domain/compliance-schedule";
import { comboWarnings } from "@/lib/domain/compliance-combos";
import { closeTasksOfRemoved } from "./compliance-cleanup";
import { holidaySet, itemsOf, loadRules } from "./compliance-rules";

// The departments a client is with, and the compliances of those departments that apply to it
// (client feedback: picking GST in client registration lists all of GST's compliances). Each compliance
// can carry the date its automatic tasks start from and its own maker / checker / final reviewer
// (compliance rules, Dec 2026).

/** Departments with no statutory compliance of their own in the master list. */
export const EXTRA_DEPARTMENTS = ["Day Book"] as const;

export const clientComplianceFields = {
  "departments[]": z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  "complianceItemIds[]": z.array(z.uuid()).max(300).default([]),
  /** Regular / Composition / Surrendered: the GST compliances follow it. Absent = not shown on the form. */
  gstRegistrationType: z.enum(GST_TYPE_KEYS as [GstType, ...GstType[]]).optional(),
  /** JSON { [complianceItemId]: { start, maker, checker, reviewer } } kept by the picker. Absent = not on the form. */
  complianceSchedule: z.string().max(200_000).optional(),
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const scheduleEntry = z.object({
  start: isoDate.or(z.literal("")).optional(),
  maker: z.uuid().or(z.literal("")).optional(),
  checker: z.uuid().or(z.literal("")).optional(),
  reviewer: z.uuid().or(z.literal("")).optional(),
});
export type ComplianceScheduleInput = Record<string, z.infer<typeof scheduleEntry>>;

/** The picker's JSON, checked. Undefined when the form did not carry it (the saved dates are kept). */
export function parseComplianceSchedule(raw: string | undefined): ComplianceScheduleInput | undefined {
  if (raw === undefined || raw === "") return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new BusinessRuleError("The compliance dates could not be read. Reload the page and try again.");
  }
  const r = z.record(z.uuid(), scheduleEntry).safeParse(json);
  if (!r.success) throw new BusinessRuleError("A compliance date or person is not valid.");
  return r.data;
}

export type ComplianceChoice = {
  id: string; department: string; name: string; form: string | null; frequency: string | null; dueDateRule: string | null;
  code: string | null; schedule: Schedule | null; leadDays: number; internalDays: number; optional: boolean; autoTasks: boolean;
  fallbackName: string | null;
};

/**
 * Compliances to choose from for a client (not the firm-only ones), with the rule data the form needs to
 * preview task dates, and the departments in master-data order. Without a firm: the shared list only.
 */
export async function complianceChoices(organizationId?: string): Promise<{ items: ComplianceChoice[]; departments: string[]; holidays: string[] }> {
  if (!organizationId) {
    const rows = await prisma.complianceItem.findMany({ where: { organizationId: null, isActive: true, isFirmOnly: false }, orderBy: { sortOrder: "asc" } });
    const items = rows.map((i) => ({
      id: i.id, department: i.department, name: i.name, form: i.form, frequency: i.frequency, dueDateRule: i.dueDateRule, code: i.code,
      schedule: parseSchedule(i.schedule), leadDays: i.taskLeadDays ?? 10, internalDays: i.internalDueDays, optional: i.isOptional, autoTasks: true, fallbackName: null,
    }));
    return { items, departments: [...new Set([...items.map((i) => i.department), ...EXTRA_DEPARTMENTS])], holidays: [] };
  }
  const [rules, holidays] = await Promise.all([loadRules(organizationId), holidaySet(organizationId)]);
  const items = [...rules.values()].filter((r) => !r.isFirmOnly).map((r) => ({
    id: r.itemId, department: r.department, name: r.name, form: r.form, frequency: r.frequency, dueDateRule: r.dueDateRule, code: r.code,
    schedule: r.schedule, leadDays: r.leadDays, internalDays: r.internalDays, optional: r.isOptional, autoTasks: r.autoTasks, fallbackName: r.fallbackName,
  }));
  return { items, departments: [...new Set([...items.map((i) => i.department), ...EXTRA_DEPARTMENTS])], holidays: [...holidays] };
}

/** Matches a department typed in a sheet ("income tax", "GST ") to the list. */
export function matchDepartment(text: string, departments: string[]) {
  const t = text.trim().toLowerCase();
  return departments.find((d) => d.toLowerCase() === t) ?? null;
}

/**
 * Replaces the client's departments and compliances. Only compliances of a chosen department
 * are kept, so unticking a department drops its compliances too. With `schedule`, each kept compliance's
 * date and people are saved as given; without it they stay as they were.
 */
export async function saveClientCompliances(tx: Prisma.TransactionClient, clientId: string, departments: string[], itemIds: string[], gstType?: GstType | "", schedule?: ComplianceScheduleInput, actorUserId: string | null = null) {
  const client = await tx.client.findUniqueOrThrow({ where: { id: clientId }, select: { organizationId: true, gstRegistrationType: true } });
  const organizationId = client.organizationId;
  const choices = await tx.complianceItem.findMany({ where: { AND: [itemsOf(organizationId), { isFirmOnly: false }] }, select: { id: true, code: true, department: true, name: true, form: true, schedule: true } });
  const known = new Set([...choices.map((i) => i.department), ...EXTRA_DEPARTMENTS]);
  const depts = [...new Set(departments)].filter((d) => known.has(d));
  // The GST compliances follow the registration type (a composition dealer has no GSTR-1 / 3B, a
  // surrendered registration none at all). Without a type on the form, the saved type is kept.
  const type = gstType === undefined ? client.gstRegistrationType as GstType | null : gstType || null;
  // A GSTIN with its own type (e.g. an ISD registration, tracker S.No. 100 / 107) brings its compliances too.
  const gstinTypes = (await tx.clientGstRegistration.findMany({ where: { clientId, registrationType: { not: null } }, select: { registrationType: true } })).map((g) => g.registrationType as GstType);
  const wanted = new Set(itemIds);
  const items = choices.filter((i) => wanted.has(i.id) && depts.includes(i.department) && gstItemApplies(type || gstinTypes.length ? [type, ...gstinTypes] : null, i));
  await tx.client.update({ where: { id: clientId }, data: { departments: depts, ...(gstType !== undefined ? { gstRegistrationType: type } : {}) } });

  const keep = new Set(items.map((i) => i.id));
  const offered = new Set(choices.map((i) => i.id));
  const current = await tx.clientCompliance.findMany({ where: { clientId }, select: { id: true, complianceItemId: true, startDate: true } });
  // A compliance the firm has since removed from its list is not on the form: the client keeps it.
  const dropped = current.filter((c) => !keep.has(c.complianceItemId) && offered.has(c.complianceItemId));
  if (dropped.length) await tx.clientCompliance.deleteMany({ where: { id: { in: dropped.map((d) => d.id) } } });
  // Their open tasks go with them (client, 26 Dec 2026).
  const closed = await closeTasksOfRemoved(tx, organizationId, dropped.map((d) => ({ clientId, complianceItemId: d.complianceItemId })), actorUserId);

  // Dates are checked against today: a little in the past is allowed (the task for a period still open is
  // then created at once); periods already past their due date on the day it is entered are never created.
  const today = todayDateOnly();
  const people = schedule ? [...new Set(Object.values(schedule).flatMap((s) => [s.maker, s.checker, s.reviewer]).filter((x): x is string => !!x))] : [];
  if (people.length) {
    const ok = await tx.employee.count({ where: { id: { in: people }, organizationId, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } } });
    if (ok !== people.length) throw new BusinessRuleError("Choose current team members for the compliance maker, checker and reviewer.");
  }
  const byItem = new Map(current.map((c) => [c.complianceItemId, c]));
  let scheduled = 0;
  for (const i of items) {
    const s = schedule?.[i.id];
    const has = byItem.get(i.id);
    if (!schedule) {
      if (!has) await tx.clientCompliance.create({ data: { clientId, complianceItemId: i.id } });
      continue;
    }
    const start = s?.start ? dateOnly(s.start) : null;
    if (start && (start < addDays(today, -400) || start > addDays(today, 800))) throw new BusinessRuleError(`The date for ${i.name} must be within about a year back and two years ahead.`);
    if (start && !parseSchedule(i.schedule)) throw new BusinessRuleError(`${i.name} has no fixed due date, so no task date can be set for it.`);
    const changed = (start ? toIsoDate(start) : null) !== (has?.startDate ? toIsoDate(has.startDate) : null);
    const data = {
      startDate: start,
      ...(changed ? { scheduledOn: start ? today : null } : {}),
      makerEmployeeId: s?.maker || null, checkerEmployeeId: s?.checker || null, reviewerEmployeeId: s?.reviewer || null,
    };
    if (start) scheduled++;
    if (has) await tx.clientCompliance.update({ where: { id: has.id }, data });
    else await tx.clientCompliance.create({ data: { clientId, complianceItemId: i.id, ...data, scheduledOn: start ? today : null } });
  }
  return { departments: depts.length, compliances: items.length, scheduled, closed, warnings: comboWarnings(items.map((i) => i.code)).map((w) => w.text) };
}

/**
 * Trackers → "Applicable to which clients" (client video, 18 Dec 2026): tick a return / compliance Yes or No for
 * many clients at once. Yes adds it to the client's compliances (and its department), with the date for rules
 * that need one (order date of an appeal, AGM date …); No removes it from the client and closes its open tasks
 * (client, 26 Dec 2026), except one whose return is already filed.
 */
export async function setApplicable(
  organizationId: string, clientIds: string[], itemId: string, yes: boolean, date?: string | null, actorUserId: string | null = null,
): Promise<{ changed: number; closed: number; warnings: string[] }> {
  const item = await prisma.complianceItem.findFirst({ where: { AND: [itemsOf(organizationId), { id: itemId, isFirmOnly: false }] }, select: { id: true, code: true, department: true, name: true, schedule: true } });
  if (!item) throw new BusinessRuleError("Compliance not found.");
  const clients = await prisma.client.findMany({ where: { id: { in: clientIds }, organizationId }, select: { id: true, departments: true } });
  const start = date ? dateOnly(date) : null;
  if (start && !parseSchedule(item.schedule)) throw new BusinessRuleError(`${item.name} has no due date rule, so no date is needed.`);
  const today = todayDateOnly();
  if (start && (start < addDays(today, -400) || start > addDays(today, 800))) throw new BusinessRuleError("The date must be within about a year back and two years ahead.");
  let changed = 0, closed = 0;
  await prisma.$transaction(async (tx) => {
    const current = await tx.clientCompliance.findMany({ where: { clientId: { in: clients.map((c) => c.id) }, complianceItemId: item.id }, select: { id: true, clientId: true } });
    const has = new Map(current.map((c) => [c.clientId, c.id]));
    for (const c of clients) {
      if (yes) {
        if (!c.departments.includes(item.department)) await tx.client.update({ where: { id: c.id }, data: { departments: [...c.departments, item.department] } });
        const id = has.get(c.id);
        if (id) { if (start) { await tx.clientCompliance.update({ where: { id }, data: { startDate: start, scheduledOn: today } }); changed++; } }
        else { await tx.clientCompliance.create({ data: { clientId: c.id, complianceItemId: item.id, startDate: start, scheduledOn: start ? today : null } }); changed++; }
      } else if (has.has(c.id)) {
        await tx.clientCompliance.delete({ where: { id: has.get(c.id)! } });
        changed++;
      }
    }
    if (!yes) closed = await closeTasksOfRemoved(tx, organizationId, clients.filter((c) => has.has(c.id)).map((c) => ({ clientId: c.id, complianceItemId: item.id })), actorUserId);
  }, { timeout: 60_000 });
  // Composition with regular returns, monthly with QRMP, two ITRs: said at once, to be put right.
  const warnings: string[] = [];
  if (yes && changed) {
    const after = await prisma.client.findMany({ where: { id: { in: clients.map((c) => c.id) } }, select: { tradeName: true, compliances: { select: { item: { select: { code: true } } } } } });
    for (const c of after) for (const w of comboWarnings(c.compliances.map((x) => x.item.code))) if (w.codes.includes(item.code ?? "")) warnings.push(`${c.tradeName}: ${w.text}`);
  }
  return { changed, closed, warnings };
}
