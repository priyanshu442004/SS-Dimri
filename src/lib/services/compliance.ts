import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zCheckbox, zIsoDate, zOptionalText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, todayDateOnly } from "@/lib/dates";
import { itemsOf } from "./compliance-rules";
import { COMPLIANCE_FREQUENCIES, complianceStatus, daysRemaining, ESCALATION_DAYS, nextDueDate, NOT_DONE } from "@/lib/domain/compliance";
import { referenceLabel, referenceProblem } from "@/lib/domain/tracker-registers";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { inLine, seesFirm } from "@/lib/hierarchy";
import { clientScope } from "./clients";
import { audit } from "./audit";
import { NoticeBatch } from "./notice-batch";

/**
 * Rows the caller may see (hierarchy rule, client 4 Dec 2026: "only what is related to them"): the owner /
 * administrators (or the right given by name) every row; a Senior / Team Lead the rows of the clients they
 * see, their own rows, and their line's rows without a client; others only the rows where they are the maker
 * (responsible), checker or final reviewer.
 */
export function complianceScope(ctx: AppContext): Prisma.ComplianceEntryWhereInput {
  if (seesFirm(ctx, "compliance.manage")) return { organizationId: ctx.organization.id };
  const me = ctx.employee?.id ?? "00000000-0000-0000-0000-000000000000";
  if (can(ctx, "compliance.manage")) {
    const line = inLine(ctx);
    // A line member's row counts only for a client the lead sees, or one without a client (12 Dec 2026).
    return {
      organizationId: ctx.organization.id,
      OR: [
        { client: clientScope(ctx) },
        { responsibleEmployeeId: me }, { checkerEmployeeId: me }, { reviewerEmployeeId: me },
        { AND: [{ OR: [{ responsible: line }, { checker: line }, { reviewer: line }] }, { clientId: null }] },
      ],
    };
  }
  return { organizationId: ctx.organization.id, OR: [{ responsibleEmployeeId: me }, { checkerEmployeeId: me }, { reviewerEmployeeId: me }] };
}

/**
 * Client notices the caller may see: the owner / administrators (or the right given by name) all; everyone
 * else their own notices and the notices of the clients they see.
 */
export function noticeScope(ctx: AppContext): Prisma.ClientNoticeWhereInput {
  if (seesFirm(ctx, "compliance.manage")) return { organizationId: ctx.organization.id };
  // Notices of the clients the caller sees, and their own (12 Dec 2026: a line member's notice no longer
  // brings in a client the caller does not see).
  return { organizationId: ctx.organization.id, OR: [{ client: clientScope(ctx) }, { responsibleEmployeeId: ctx.employee?.id ?? "00000000-0000-0000-0000-000000000000" }] };
}

export const complianceEntrySchema = z.object({
  department: z.string({ error: "Select a module" }).min(1, "Select a module").max(60),
  complianceItemId: z.uuid().optional(),
  complianceType: z.string({ error: "Select or type the compliance" }).min(2, "Select or type the compliance").max(200),
  clientId: z.uuid().optional(),
  issuingAuthority: zOptionalText(120),
  registrationNumber: zOptionalText(60),
  dueDate: zIsoDate,
  frequency: z.enum(COMPLIANCE_FREQUENCIES).optional(),
  responsibleEmployeeId: z.uuid().optional(),
  reminderLeadDays: z.coerce.number().int().min(0).max(365).default(7),
  actionTaken: zCheckbox.optional(),
  actionTakenOn: zIsoDate.optional(),
  remarks: zOptionalText(1000),
});
type EntryInput = z.infer<typeof complianceEntrySchema>;

/** Values of the firm's own columns are posted as custom:<columnId>. */
async function readCustomValues(organizationId: string, fd: FormData) {
  const columns = await prisma.complianceColumn.findMany({ where: { organizationId }, select: { id: true } });
  const out: Record<string, string> = {};
  for (const c of columns) {
    const v = fd.get(`custom:${c.id}`);
    if (typeof v === "string" && v.trim()) out[c.id] = v.trim().slice(0, 500);
  }
  return out;
}

async function assertLinks(ctx: AppContext, v: EntryInput) {
  const organizationId = ctx.organization.id;
  // Only a client the person can see (a Senior: the clients of their line).
  if (v.clientId && !(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: v.clientId }] }, select: { id: true } }))) throw new BusinessRuleError("Client not found.");
  if (v.responsibleEmployeeId && !(await prisma.employee.findFirst({ where: { id: v.responsibleEmployeeId, organizationId }, select: { id: true } }))) throw new BusinessRuleError("Select a valid responsible person.");
  if (v.complianceItemId && !(await prisma.complianceItem.findFirst({ where: { AND: [itemsOf(organizationId), { id: v.complianceItemId }] }, select: { id: true } }))) throw new BusinessRuleError("Select a valid compliance.");
}

function entryData(v: EntryInput) {
  return {
    department: v.department,
    complianceItemId: v.complianceItemId ?? null,
    complianceType: v.complianceType,
    clientId: v.clientId ?? null,
    issuingAuthority: v.issuingAuthority ?? null,
    registrationNumber: v.registrationNumber ?? null,
    dueDate: dateOnly(v.dueDate),
    frequency: v.frequency ?? null,
    responsibleEmployeeId: v.responsibleEmployeeId ?? null,
    reminderLeadDays: v.reminderLeadDays,
    actionTaken: !!v.actionTaken,
    actionTakenOn: v.actionTaken ? dateOnly(v.actionTakenOn ?? new Date().toISOString().slice(0, 10)) : null,
    remarks: v.remarks ?? null,
  };
}

export async function createComplianceEntry(ctx: AppContext, v: EntryInput, fd: FormData) {
  await assertLinks(ctx, v);
  const customValues = await readCustomValues(ctx.organization.id, fd);
  return prisma.$transaction(async (tx) => {
    const e = await tx.complianceEntry.create({ data: { ...entryData(v), organizationId: ctx.organization.id, customValues, createdById: ctx.user.id } });
    await audit(tx, ctx, "compliance.created", "compliance_entry", e.id);
    return e;
  });
}

export async function updateComplianceEntry(ctx: AppContext, id: string, v: EntryInput, fd: FormData) {
  const existing = await prisma.complianceEntry.findFirst({ where: { AND: [complianceScope(ctx), { id }] }, select: { id: true, dueDate: true } });
  if (!existing) throw new BusinessRuleError("This row was not found.");
  await assertLinks(ctx, v);
  const customValues = await readCustomValues(ctx.organization.id, fd);
  const data = entryData(v);
  const dueChanged = data.dueDate.getTime() !== existing.dueDate.getTime();
  await prisma.$transaction(async (tx) => {
    // A new due date earns new reminders.
    await tx.complianceEntry.update({ where: { id }, data: { ...data, customValues, ...(dueChanged ? { reminderSentAt: null, escalatedAt: null } : {}) } });
    await audit(tx, ctx, "compliance.updated", "compliance_entry", id);
  });
}

/**
 * Mark a filing done (the person responsible, or a lead). A recurring filing gets its
 * next row automatically, so nobody has to remember to add next month's return.
 */
export async function completeComplianceEntry(ctx: AppContext, id: string, filing?: { reference?: string; filedOn?: string }) {
  const e = await prisma.complianceEntry.findFirst({ where: { AND: [complianceScope(ctx), { id }] }, include: { task: { select: { status: true } }, item: { select: { code: true } } } });
  if (!e) throw new BusinessRuleError("This row was not found.");
  if (e.actionTaken) throw new BusinessRuleError("This is already marked as done.");
  // A filing with a task is done when its task is approved (maker → checker), not from the tracker.
  if (e.task && !["COMPLETED", "CANCELLED"].includes(e.task.status)) throw new BusinessRuleError("This filing has a task: finish it there (the checker's approval marks the filing done).");
  const today = todayDateOnly(ctx.organization.timezone);
  // A return is not done without its ARN / Ack. / Token / SRN (client, 26 Dec 2026).
  const label = e.clientId && !e.filingReference ? referenceLabel(e.item?.code) : null;
  if (label) {
    const wrong = referenceProblem(label, filing?.reference);
    if (wrong) throw new BusinessRuleError(wrong);
  }
  const filedOn = filing?.filedOn ? dateOnly(filing.filedOn) : today;
  if (filedOn > today) throw new BusinessRuleError("The filing date cannot be in the future.");
  // Rows of the compliance rules: the next period's row comes from the rules on its own task date.
  const next = e.periodKey ? null : nextDueDate(e.dueDate, e.frequency);
  return prisma.$transaction(async (tx) => {
    await tx.complianceEntry.update({ where: { id }, data: { actionTaken: true, actionTakenOn: filedOn, ...(label ? { filingReference: filing!.reference!.trim().slice(0, 100), filedOn } : {}) } });
    let nextDue: Date | null = null;
    if (next) {
      // The next period's row, unless someone already added it.
      const exists = await tx.complianceEntry.findFirst({ where: { organizationId: e.organizationId, clientId: e.clientId, department: e.department, complianceItemId: e.complianceItemId, complianceType: e.complianceType, dueDate: next }, select: { id: true } });
      if (!exists) {
        await tx.complianceEntry.create({
          data: {
            organizationId: e.organizationId, clientId: e.clientId, department: e.department, complianceItemId: e.complianceItemId, complianceType: e.complianceType,
            issuingAuthority: e.issuingAuthority, registrationNumber: e.registrationNumber, dueDate: next, frequency: e.frequency,
            responsibleEmployeeId: e.responsibleEmployeeId, reminderLeadDays: e.reminderLeadDays, customValues: e.customValues as Prisma.InputJsonValue, createdById: ctx.user.id,
          },
        });
        nextDue = next;
      }
    }
    await audit(tx, ctx, "compliance.completed", "compliance_entry", id);
    return { nextDue };
  });
}

export const complianceColumnSchema = z.object({ label: z.string({ error: "Name the column" }).trim().min(2, "Name the column").max(60) });

export async function addComplianceColumn(ctx: AppContext, label: string) {
  const count = await prisma.complianceColumn.count({ where: { organizationId: ctx.organization.id } });
  if (count >= 12) throw new BusinessRuleError("A tracker can have at most 12 extra columns.");
  await prisma.$transaction(async (tx) => {
    const c = await tx.complianceColumn.create({ data: { organizationId: ctx.organization.id, label, sortOrder: count + 1 } });
    await audit(tx, ctx, "compliance.column_added", "compliance_column", c.id, { label });
  });
}

/** Removing a column hides its values; rows keep them should the column come back under the same id. */
export async function removeComplianceColumn(ctx: AppContext, id: string) {
  const c = await prisma.complianceColumn.findFirst({ where: { id, organizationId: ctx.organization.id } });
  if (!c) throw new BusinessRuleError("This column was not found.");
  await prisma.$transaction(async (tx) => {
    await tx.complianceColumn.delete({ where: { id } });
    await audit(tx, ctx, "compliance.column_removed", "compliance_column", id, { label: c.label });
  });
}

/** The firm's own Yes/No for "Applies to the firm itself?" on a compliance. */
export async function setAppliesToFirm(ctx: AppContext, complianceItemId: string, appliesToFirm: boolean) {
  await prisma.organizationComplianceSetting.upsert({
    where: { organizationId_complianceItemId: { organizationId: ctx.organization.id, complianceItemId } },
    update: { appliesToFirm },
    create: { organizationId: ctx.organization.id, complianceItemId, appliesToFirm },
  });
}

/** "Remark (If Date Extend)": the extended due date the department notified, in the firm's words. */
export async function setExtendedDateRemark(ctx: AppContext, complianceItemId: string, remark: string | undefined) {
  if (!(await prisma.complianceItem.findFirst({ where: { AND: [itemsOf(ctx.organization.id), { id: complianceItemId }] }, select: { id: true } }))) throw new BusinessRuleError("Select a valid compliance.");
  await prisma.$transaction(async (tx) => {
    await tx.organizationComplianceSetting.upsert({
      where: { organizationId_complianceItemId: { organizationId: ctx.organization.id, complianceItemId } },
      update: { extendedDateRemark: remark ?? null },
      create: { organizationId: ctx.organization.id, complianceItemId, extendedDateRemark: remark ?? null },
    });
    await audit(tx, ctx, "compliance.date_extended", "compliance_item", complianceItemId, { remark: remark ?? null });
  });
}

/**
 * One-time reminder when a row comes within its lead days, and one-time escalation to the
 * owner and administrators when it is within 7 days and not done (the workbook's
 * "ESCALATE TO SUNIL"). Runs on page load, like task reminders; claims via a timestamp
 * so concurrent page loads never notify twice.
 */
export async function deliverComplianceNotices(organizationId: string) {
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true } });
  if (!org) return;
  const today = todayDateOnly(org.timezone);
  const horizon = addDays(today, 370);
  const open = await prisma.complianceEntry.findMany({
    where: { organizationId, AND: [NOT_DONE], dueDate: { lte: horizon }, OR: [{ reminderSentAt: null }, { escalatedAt: null }], NOT: { task: { status: "CANCELLED" } } },
    // Most pressing first, so a long list of later rows never holds back today's reminders.
    orderBy: [{ internalDueDate: { sort: "asc", nulls: "last" } }, { dueDate: "asc" }],
    take: 300,
    include: { client: { select: { tradeName: true } } },
  });
  // Claimed one by one (never twice), told once per person.
  const batch = new NoticeBatch();
  try {
    for (const e of open) {
      const who = e.client?.tradeName ?? "the firm";
      const link = e.taskId ? `/app/tasks/${e.taskId}` : `/app/compliances?tab=tracker&dept=${encodeURIComponent(e.department)}`;
      if (e.internalDueDate) {
        // Rows of the compliance rules (sheet, point 5): remind the maker 2 days before the internal due
        // date; escalate to the final reviewer (HOD) — or the owner / administrators — after the statutory date.
        const toInternal = daysRemaining(e.internalDueDate, today);
        const pastDue = -daysRemaining(e.dueDate, today);
        if (!e.reminderSentAt && toInternal <= 2) {
          const claimed = await prisma.complianceEntry.updateMany({ where: { id: e.id, reminderSentAt: null }, data: { reminderSentAt: new Date() } });
          if (claimed.count === 1 && e.responsibleEmployeeId) {
            const when = toInternal < 0 ? `internal due date passed ${-toInternal} day${toInternal === -1 ? "" : "s"} ago` : toInternal === 0 ? "internal due today" : `internal due in ${toInternal} day${toInternal === 1 ? "" : "s"}`;
            batch.add(e.responsibleEmployeeId, { type: "compliance.reminder", title: `${e.complianceType} for ${who}: ${when}`, body: `Statutory due date ${formatDate(e.dueDate)}`, link });
          }
        }
        if (!e.escalatedAt && pastDue > 0) {
          const claimed = await prisma.complianceEntry.updateMany({ where: { id: e.id, escalatedAt: null }, data: { escalatedAt: new Date() } });
          if (claimed.count === 1) batch.add(e.reviewerEmployeeId ?? null, { type: "compliance.escalated", title: `Escalated: ${e.complianceType} for ${who} is past its statutory due date (${formatDate(e.dueDate)})`, link });
        }
        continue;
      }
      const days = daysRemaining(e.dueDate, today);
      const when = days < 0 ? `overdue by ${-days} ${days === -1 ? "day" : "days"}` : days === 0 ? "due today" : `due in ${days} ${days === 1 ? "day" : "days"}`;
      if (!e.reminderSentAt && days <= e.reminderLeadDays) {
        const claimed = await prisma.complianceEntry.updateMany({ where: { id: e.id, reminderSentAt: null }, data: { reminderSentAt: new Date() } });
        if (claimed.count === 1 && e.responsibleEmployeeId) batch.add(e.responsibleEmployeeId, { type: "compliance.reminder", title: `${e.complianceType} for ${who}: ${when}`, link: `/app/compliances?tab=tracker&dept=${encodeURIComponent(e.department)}` });
      }
      if (!e.escalatedAt && days <= ESCALATION_DAYS && complianceStatus(e, today) !== "COMPLETED") {
        const claimed = await prisma.complianceEntry.updateMany({ where: { id: e.id, escalatedAt: null }, data: { escalatedAt: new Date() } });
        if (claimed.count === 1) batch.add(null, { type: "compliance.escalated", title: `Escalated: ${e.complianceType} for ${who}, ${when}`, link: `/app/compliances?tab=tracker&dept=${encodeURIComponent(e.department)}` });
      }
    }
  } finally {
    await batch.send(organizationId, (type, n) => type === "compliance.reminder"
      ? { title: `${n} compliances coming due: work on them now`, link: "/app/compliances/due" }
      : { title: `Escalated: ${n} compliances past their statutory due date`, link: "/app/compliances/due?status=overdue" });
  }
}
