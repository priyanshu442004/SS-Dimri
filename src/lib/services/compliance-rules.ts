import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { addDays, todayDateOnly, toIsoDate } from "@/lib/dates";
import { parseSchedule, type Schedule } from "@/lib/domain/compliance-schedule";
import { NO_EMPLOYEE } from "@/lib/ids";

// A firm's compliance rules: the shared master list (and the firm's own additions) with the firm's own
// "task created N days before due", "internal due = due − N days", "if not allocated → goes to" and
// on / off for automatic tasks. Plus office holidays and government due-date extensions.

/** Compliances a firm sees: the shared master list and its own additions. */
export function itemsOf(organizationId: string): Prisma.ComplianceItemWhereInput {
  return { isActive: true, OR: [{ organizationId: null }, { organizationId }] };
}

export type EffectiveRule = {
  itemId: string;
  code: string | null;
  department: string;
  name: string;
  form: string | null;
  frequency: string | null;
  dueDateRule: string | null;
  applicableTo: string | null;
  remarks: string | null;
  workflowCode: string | null;
  schedule: Schedule | null;
  leadDays: number;
  internalDays: number;
  /** Master value of the lead days (the firm may have its own). */
  defaultLeadDays: number | null;
  defaultInternalDays: number;
  fallbackId: string | null;
  fallbackName: string | null;
  /** The sheet's name ("Sanjay"), when no one is chosen in the firm's settings. */
  fallbackHint: string | null;
  autoTasks: boolean;
  isOptional: boolean;
  isFirmOnly: boolean;
  isCustom: boolean;
  sortOrder: number;
};

const fullName = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

export async function loadRules(organizationId: string): Promise<Map<string, EffectiveRule>> {
  const [items, settings, people] = await Promise.all([
    prisma.complianceItem.findMany({ where: itemsOf(organizationId), orderBy: { sortOrder: "asc" } }),
    prisma.organizationComplianceSetting.findMany({ where: { organizationId } }),
    prisma.employee.findMany({ where: { organizationId, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, select: { id: true, firstName: true, lastName: true } }),
  ]);
  const set = new Map(settings.map((s) => [s.complianceItemId, s]));
  const byId = new Map(people.map((p) => [p.id, p]));
  // The sheet names people by first name: it counts only when exactly one current employee has it.
  const byFirst = new Map<string, string | null>();
  for (const p of people) {
    const k = p.firstName.trim().split(/\s+/)[0].toLowerCase();
    byFirst.set(k, byFirst.has(k) ? null : p.id);
  }
  const out = new Map<string, EffectiveRule>();
  for (const i of items) {
    const s = set.get(i.id);
    const hinted = i.fallbackHint ? byFirst.get(i.fallbackHint.trim().split(/\s+/)[0].toLowerCase()) ?? null : null;
    const fallbackId = s?.fallbackEmployeeId && byId.has(s.fallbackEmployeeId) ? s.fallbackEmployeeId : hinted;
    out.set(i.id, {
      itemId: i.id, code: i.code, department: i.department, name: i.name, form: i.form, frequency: i.frequency, dueDateRule: i.dueDateRule,
      applicableTo: i.applicableTo, remarks: i.remarks, workflowCode: i.workflowCode, schedule: parseSchedule(i.schedule),
      leadDays: s?.taskLeadDays ?? i.taskLeadDays ?? 10, internalDays: s?.internalDueDays ?? i.internalDueDays,
      defaultLeadDays: i.taskLeadDays, defaultInternalDays: i.internalDueDays,
      fallbackId, fallbackName: fallbackId ? fullName(byId.get(fallbackId)!) : null, fallbackHint: i.fallbackHint,
      autoTasks: s?.autoTasks ?? true, isOptional: i.isOptional, isFirmOnly: i.isFirmOnly, isCustom: !!i.organizationId, sortOrder: i.sortOrder,
    });
  }
  return out;
}

/** Office holidays ("YYYY-MM-DD") from a year back to two years ahead: task / internal due dates move off them. */
export async function holidaySet(organizationId: string): Promise<Set<string>> {
  const today = todayDateOnly();
  const rows = await prisma.holiday.findMany({ where: { organizationId, holidayDate: { gte: addDays(today, -400), lte: addDays(today, 800) } }, select: { holidayDate: true } });
  return new Set(rows.map((r) => toIsoDate(r.holidayDate)));
}

/** Government extensions: compliance → period key → extended due date. */
export async function extensionMap(organizationId: string): Promise<Map<string, Map<string, Date>>> {
  const rows = await prisma.complianceDueExtension.findMany({ where: { organizationId }, select: { complianceItemId: true, periodKey: true, dueDate: true } });
  const out = new Map<string, Map<string, Date>>();
  for (const r of rows) {
    const m = out.get(r.complianceItemId) ?? new Map<string, Date>();
    m.set(r.periodKey, r.dueDate);
    out.set(r.complianceItemId, m);
  }
  return out;
}

/** First two digits of the client's first GSTIN (GSTR-3B QRMP 22nd / 24th group). */
export function stateCodeOf(c: { gstRegistrations?: { gstin: string }[] }): string | null {
  const g = c.gstRegistrations?.[0]?.gstin;
  return g && /^\d{2}/.test(g) ? g.slice(0, 2) : null;
}

export const isEmployeeOf = async (organizationId: string, id: string | null | undefined) =>
  !id || !!(await prisma.employee.findFirst({ where: { id: id ?? NO_EMPLOYEE, organizationId, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, select: { id: true } }));
