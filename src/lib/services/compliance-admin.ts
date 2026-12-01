import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zCheckbox, zIsoDate, zOptionalText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, hhmmToMinutes, todayDateOnly, toIsoDate, zonedDateTime } from "@/lib/dates";
import { periodsBetween, planOccurrences, previousWorkingDay, plusDays, type Schedule } from "@/lib/domain/compliance-schedule";
import { WORKFLOW_CODES } from "@/lib/domain/compliance-workflows";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { holidaySet, isEmployeeOf, itemsOf, loadRules } from "./compliance-rules";

// Compliance rules administration (sheet: "Admin can change the days (yellow cells) and add new compliance
// codes without developer help"; "due dates can be extended by the government — update the date").

async function itemOf(ctx: AppContext, itemId: string) {
  const item = await prisma.complianceItem.findFirst({ where: { AND: [itemsOf(ctx.organization.id), { id: itemId }] } });
  if (!item) throw new BusinessRuleError("Compliance not found.");
  return item;
}

export const ruleSettingsSchema = z.object({
  leadDays: z.coerce.number({ error: "Enter the days" }).int().min(0, "0 or more").max(120, "At most 120 days"),
  internalDays: z.coerce.number({ error: "Enter the days" }).int().min(0, "0 or more").max(30, "At most 30 days"),
  fallbackEmployeeId: z.uuid().optional(),
  autoTasks: zCheckbox.optional(),
});

/** The firm's own days, fallback person and on / off for one compliance. */
export async function saveRuleSettings(ctx: AppContext, itemId: string, v: z.infer<typeof ruleSettingsSchema>) {
  const item = await itemOf(ctx, itemId);
  if (!(await isEmployeeOf(ctx.organization.id, v.fallbackEmployeeId))) throw new BusinessRuleError("Choose a current team member.");
  const data = {
    taskLeadDays: v.leadDays === item.taskLeadDays && !item.organizationId ? null : v.leadDays,
    internalDueDays: v.internalDays === item.internalDueDays ? null : v.internalDays,
    fallbackEmployeeId: v.fallbackEmployeeId ?? null,
    autoTasks: !!v.autoTasks,
  };
  await prisma.$transaction(async (tx) => {
    await tx.organizationComplianceSetting.upsert({
      where: { organizationId_complianceItemId: { organizationId: ctx.organization.id, complianceItemId: itemId } },
      update: data,
      create: { organizationId: ctx.organization.id, complianceItemId: itemId, ...data },
    });
    if (item.organizationId) await tx.complianceItem.update({ where: { id: item.id }, data: { taskLeadDays: v.leadDays, internalDueDays: v.internalDays } });
    await audit(tx, ctx, "compliance.rule_updated", "compliance_item", itemId, { ...data, code: item.code });
  });
}

export const bulkStartSchema = z.object({ startDate: zIsoDate });

/**
 * Starts automatic tasks of a compliance for every active client that has it and no date yet, from the given
 * first task date. Returns how many clients got the date.
 */
export async function bulkStart(ctx: AppContext, itemId: string, startIso: string) {
  const item = await itemOf(ctx, itemId);
  if (!item.schedule) throw new BusinessRuleError("This compliance has no fixed due date.");
  const today = todayDateOnly(ctx.organization.timezone);
  const start = dateOnly(startIso);
  if (start < addDays(today, -400) || start > addDays(today, 800)) throw new BusinessRuleError("Choose a date within about a year back and two years ahead.");
  return prisma.$transaction(async (tx) => {
    const res = await tx.clientCompliance.updateMany({
      where: { complianceItemId: itemId, startDate: null, client: { organizationId: ctx.organization.id, status: "ACTIVE" } },
      data: { startDate: start, scheduledOn: today },
    });
    await audit(tx, ctx, "compliance.bulk_started", "compliance_item", itemId, { code: item.code, startDate: startIso, clients: res.count });
    return res.count;
  });
}

/** Periods around today a due date can be extended for (labels for the form). */
export async function extendablePeriods(organizationId: string, itemId: string) {
  const rule = (await loadRules(organizationId)).get(itemId);
  if (!rule?.schedule || rule.schedule.kind === "agm" || rule.schedule.kind === "event") return [];
  const today = todayDateOnly();
  return periodsBetween(rule.schedule, addDays(today, -120), addDays(today, 400)).map((p) => ({ key: p.key, label: p.label, due: toIsoDate(p.due) }));
}

export const extensionSchema = z.object({ periodKey: z.string().min(2).max(30), dueDate: zIsoDate, remark: zOptionalText(300) });

/**
 * A government extension for one period: calendars and future tasks use the new date, and the filings
 * already created for that period move (due date, internal due date, task due) with fresh reminders.
 */
export async function addExtension(ctx: AppContext, itemId: string, v: z.infer<typeof extensionSchema>) {
  const item = await itemOf(ctx, itemId);
  const period = (await extendablePeriods(ctx.organization.id, itemId)).find((p) => p.key === v.periodKey);
  if (!period) throw new BusinessRuleError("Choose one of the periods.");
  const due = dateOnly(v.dueDate);
  if (due < dateOnly(period.due)) throw new BusinessRuleError("An extended date is after the usual due date.");
  const moved = await moveFilings(ctx, itemId, v.periodKey, due);
  await prisma.$transaction(async (tx) => {
    await tx.complianceDueExtension.upsert({
      where: { organizationId_complianceItemId_periodKey: { organizationId: ctx.organization.id, complianceItemId: itemId, periodKey: v.periodKey } },
      update: { dueDate: due, remark: v.remark ?? null, periodLabel: period.label },
      create: { organizationId: ctx.organization.id, complianceItemId: itemId, periodKey: v.periodKey, periodLabel: period.label, dueDate: due, remark: v.remark ?? null, createdById: ctx.user.id },
    });
    // Keep the old free-text "Remark (If Date Extend)" in step, for the tracker and its export.
    await tx.organizationComplianceSetting.upsert({
      where: { organizationId_complianceItemId: { organizationId: ctx.organization.id, complianceItemId: itemId } },
      update: { extendedDateRemark: `${period.label}: extended to ${formatDate(due)}${v.remark ? ` (${v.remark})` : ""}` },
      create: { organizationId: ctx.organization.id, complianceItemId: itemId, extendedDateRemark: `${period.label}: extended to ${formatDate(due)}${v.remark ? ` (${v.remark})` : ""}` },
    });
    await audit(tx, ctx, "compliance.due_extended", "compliance_item", itemId, { code: item.code, period: v.periodKey, dueDate: v.dueDate, filingsMoved: moved });
  });
  return { moved, label: period.label };
}

export async function removeExtension(ctx: AppContext, extensionId: string) {
  const ext = await prisma.complianceDueExtension.findFirst({ where: { id: extensionId, organizationId: ctx.organization.id } });
  if (!ext) throw new BusinessRuleError("Extension not found.");
  const period = (await extendablePeriods(ctx.organization.id, ext.complianceItemId)).find((p) => p.key === ext.periodKey);
  if (period) await moveFilings(ctx, ext.complianceItemId, ext.periodKey, dateOnly(period.due));
  await prisma.$transaction(async (tx) => {
    await tx.complianceDueExtension.delete({ where: { id: ext.id } });
    await tx.organizationComplianceSetting.updateMany({ where: { organizationId: ctx.organization.id, complianceItemId: ext.complianceItemId }, data: { extendedDateRemark: null } });
    await audit(tx, ctx, "compliance.extension_removed", "compliance_item", ext.complianceItemId, { period: ext.periodKey });
  });
}

/** Moves the open filings of one period to a new statutory due date (internal due and task due follow). */
async function moveFilings(ctx: AppContext, itemId: string, periodKey: string, due: Date) {
  const rule = (await loadRules(ctx.organization.id)).get(itemId)!;
  const holidays = await holidaySet(ctx.organization.id);
  const policy = await prisma.attendancePolicy.findUnique({ where: { organizationId: ctx.organization.id }, select: { officeEnd: true } });
  const entries = await prisma.complianceEntry.findMany({ where: { organizationId: ctx.organization.id, complianceItemId: itemId, periodKey, actionTaken: false }, select: { id: true, taskId: true, taskDate: true } });
  for (const e of entries) {
    let internal = previousWorkingDay(plusDays(due, -rule.internalDays), holidays);
    if (e.taskDate && internal < e.taskDate) internal = e.taskDate;
    await prisma.$transaction(async (tx) => {
      await tx.complianceEntry.update({ where: { id: e.id }, data: { dueDate: due, internalDueDate: internal, reminderSentAt: null, escalatedAt: null } });
      if (e.taskId) {
        await tx.task.update({ where: { id: e.taskId }, data: { dueAt: zonedDateTime(toIsoDate(internal), hhmmToMinutes(policy?.officeEnd ?? "18:30"), ctx.organization.timezone), overdueNotifiedAt: null } });
        await tx.taskActivity.create({ data: { taskId: e.taskId, actorUserId: ctx.user.id, type: "UPDATED", note: `Due date extended to ${formatDate(due)}: internal due now ${formatDate(internal)}` } });
      }
    });
  }
  return entries.length;
}

// ------------------------------------------------------------------ the firm's own compliances

export const customComplianceSchema = z.object({
  department: z.string({ error: "Choose or type the department" }).trim().min(2, "Choose or type the department").max(60),
  name: z.string({ error: "Name the compliance" }).trim().min(3, "Name the compliance").max(160),
  form: zOptionalText(120),
  code: z.string().trim().max(20).regex(/^[A-Za-z0-9_-]*$/, "Letters, digits, - and _ only").optional(),
  kind: z.enum(["monthly", "quarterly", "half-yearly", "annual", "event"]),
  day: z.coerce.number().int().min(1, "Day 1–31").max(31, "Day 1–31").optional(),
  monthsAfter: z.coerce.number().int().min(1).max(3).default(1),
  month: z.coerce.number().int().min(1).max(12).optional(),
  yearOffset: z.coerce.number().int().min(0).max(2).default(1),
  eventDays: z.coerce.number().int().min(0).max(366).default(0),
  dateLabel: zOptionalText(60),
  leadDays: z.coerce.number().int().min(0).max(120).default(10),
  internalDays: z.coerce.number().int().min(0).max(30).default(2),
  workflowCode: z.enum(WORKFLOW_CODES as [string, ...string[]]).optional(),
  fallbackEmployeeId: z.uuid().optional(),
  applicableTo: zOptionalText(200),
});

export function scheduleFromForm(v: z.infer<typeof customComplianceSchema>): Schedule {
  if (v.kind === "event") return { kind: "event", days: v.eventDays, months: 0, dateLabel: v.dateLabel ?? "Event date" };
  if (!v.day) throw new BusinessRuleError("Enter the due day of the month.");
  if (v.kind === "monthly") return { kind: "monthly", day: v.day };
  if (v.kind === "quarterly") return { kind: "quarterly", day: v.day, monthsAfter: v.monthsAfter };
  if (v.kind === "half-yearly") return { kind: "half-yearly", day: v.day, monthsAfter: v.monthsAfter };
  if (!v.month) throw new BusinessRuleError("Choose the due month.");
  return { kind: "annual", day: v.day, month: v.month, yearOffset: v.yearOffset };
}

export async function addCustomCompliance(ctx: AppContext, v: z.infer<typeof customComplianceSchema>) {
  const schedule = scheduleFromForm(v);
  // Proves the rule gives dates before saving it.
  if (schedule.kind !== "event" && !planOccurrences({ schedule, startDate: null, leadDays: v.leadDays, internalDays: v.internalDays }, todayDateOnly(), addDays(todayDateOnly(), 800)).length) {
    throw new BusinessRuleError("This rule gives no due date.");
  }
  if (!(await isEmployeeOf(ctx.organization.id, v.fallbackEmployeeId))) throw new BusinessRuleError("Choose a current team member.");
  const code = v.code ? v.code.toUpperCase() : null;
  if (code && (await prisma.complianceItem.findFirst({ where: { AND: [itemsOf(ctx.organization.id), { code }] }, select: { id: true } }))) throw new BusinessRuleError(`The code ${code} is already used.`);
  const last = await prisma.complianceItem.aggregate({ _max: { sortOrder: true } });
  const frequency = { monthly: "Monthly", quarterly: "Quarterly", "half-yearly": "Half-Yearly", annual: "Annual", event: "Event-based" }[v.kind];
  await prisma.$transaction(async (tx) => {
    const item = await tx.complianceItem.create({
      data: {
        organizationId: ctx.organization.id, department: v.department, name: v.name, form: v.form ?? null, code, frequency, applicableTo: v.applicableTo ?? null,
        schedule: schedule as Prisma.InputJsonValue, taskLeadDays: v.leadDays, internalDueDays: v.internalDays, workflowCode: v.workflowCode ?? null,
        isOptional: v.kind === "event", sortOrder: (last._max.sortOrder ?? 0) + 1, dueDateRule: null,
      },
    });
    if (v.fallbackEmployeeId) {
      await tx.organizationComplianceSetting.create({ data: { organizationId: ctx.organization.id, complianceItemId: item.id, fallbackEmployeeId: v.fallbackEmployeeId } });
    }
    await audit(tx, ctx, "compliance.item_added", "compliance_item", item.id, { name: v.name, code });
  });
}

/** A firm's own compliance can be switched off (hidden from new clients; clients that have it keep it). */
export async function setCustomActive(ctx: AppContext, itemId: string, active: boolean) {
  const item = await prisma.complianceItem.findFirst({ where: { id: itemId, organizationId: ctx.organization.id } });
  if (!item) throw new BusinessRuleError("Only the firm's own compliances can be removed.");
  await prisma.$transaction(async (tx) => {
    await tx.complianceItem.update({ where: { id: itemId }, data: { isActive: active } });
    await audit(tx, ctx, active ? "compliance.item_restored" : "compliance.item_removed", "compliance_item", itemId, { name: item.name });
  });
}

/** Clients with each compliance, and how many have a date for automatic tasks. */
export async function ruleUsage(organizationId: string) {
  const rows = await prisma.clientCompliance.groupBy({
    by: ["complianceItemId"],
    where: { client: { organizationId, status: "ACTIVE" } },
    _count: { _all: true, startDate: true },
  });
  return new Map(rows.map((r) => [r.complianceItemId, { clients: r._count._all, scheduled: r._count.startDate }]));
}
