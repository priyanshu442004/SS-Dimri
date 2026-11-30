import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zCheckbox, zOptionalText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { NO_EMPLOYEE } from "@/lib/ids";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees, notifyRoles } from "./notifications";
import { actsAsLeadFor, holidaySet, isOffDay } from "./office-rules";

// Cancelling leave (tracker S.No. 131, 30 Nov 2026). A leave still waiting is simply withdrawn by the
// person. An approved leave that was not taken (they came to office) needs a cancellation request:
// their Team Lead / an administrator approves it, the leave is cancelled (so the leave count and the
// no-leave bonus come back), and the working days in it count as present — the days they marked in
// already do; days without a mark-in can be marked present by the approver.

const when = (from: Date, to: Date) => (from.getTime() === to.getTime() ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`);

/** Withdraw one's own leave request that is still waiting. */
export async function withdrawLeave(ctx: AppContext, id: string) {
  const r = await prisma.leaveRequest.findFirst({ where: { id, employeeId: ctx.employee?.id ?? NO_EMPLOYEE, status: "PENDING" } });
  if (!r) throw new BusinessRuleError("Only your own leave requests that are still waiting can be withdrawn.");
  await prisma.$transaction(async (tx) => {
    const res = await tx.leaveRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "CANCELLED", cancelReason: "Withdrawn before a decision", cancelRequestedAt: new Date() } });
    if (res.count !== 1) throw new BusinessRuleError("It was decided meanwhile. Refresh the page.");
    await audit(tx, ctx, "leave.withdrawn", "leave_request", id);
  });
}

export const leaveCancelSchema = z.object({ reason: z.string().trim().min(3, "Say why the leave is not needed (e.g. came to office)").max(500) });

/** Ask to cancel one's own approved leave (not taken). */
export async function requestLeaveCancel(ctx: AppContext, id: string, v: z.infer<typeof leaveCancelSchema>) {
  if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const r = await prisma.leaveRequest.findFirst({ where: { id, employeeId: ctx.employee.id } });
  if (!r) throw new BusinessRuleError("Leave request not found.");
  if (r.status !== "APPROVED") throw new BusinessRuleError(r.status === "PENDING" ? "This leave is still waiting: withdraw it instead." : "Only approved leave can be cancelled.");
  if (r.cancelStatus === "PENDING") throw new BusinessRuleError("A cancellation is already waiting for your Team Lead.");
  const today = todayDateOnly(ctx.organization.timezone);
  if (r.toDate < addDays(today, -31)) throw new BusinessRuleError("Leave older than a month cannot be cancelled. Ask an administrator.");
  await prisma.$transaction(async (tx) => {
    await tx.leaveRequest.update({ where: { id }, data: { cancelStatus: "PENDING", cancelReason: v.reason, cancelRequestedAt: new Date(), cancelDecidedById: null, cancelDecidedAt: null, cancelNote: null } });
    await audit(tx, ctx, "leave.cancel_requested", "leave_request", id);
    const managers = await tx.employeeReportingRelationship.findMany({ where: { employeeId: ctx.employee!.id }, select: { managerId: true } });
    const note = { type: "leave.cancel_requested", title: `${ctx.employee!.firstName} asks to cancel leave of ${when(r.fromDate, r.toDate)}`, body: v.reason, link: "/app/notifications?tab=requests" };
    if (managers.length) await notifyEmployees(tx, ctx.organization.id, managers.map((m) => m.managerId), note);
    else await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], note, ctx.user.id);
  });
}

export const leaveCancelDecisionSchema = z.object({ decision: z.enum(["approve", "reject"]), note: zOptionalText(500), markPresent: zCheckbox.optional() });

/**
 * Team Lead / administrator decides a cancellation. Approved: the leave is cancelled; days the person
 * marked in count as worked already, and (ticked) working days without a mark-in are recorded present.
 */
export async function decideLeaveCancel(ctx: AppContext, id: string, v: z.infer<typeof leaveCancelDecisionSchema>) {
  const r = await prisma.leaveRequest.findFirst({ where: { id, organizationId: ctx.organization.id, status: "APPROVED", cancelStatus: "PENDING" } });
  if (!r) throw new BusinessRuleError("Cancellation not found or already decided.");
  if (r.employeeId === ctx.employee?.id && ctx.role !== "OWNER") throw new BusinessRuleError("You cannot decide your own leave.");
  if (!(await actsAsLeadFor(ctx, r.employeeId))) throw new BusinessRuleError("You can only decide for people who report to you.");
  const approve = v.decision === "approve";
  const today = todayDateOnly(ctx.organization.timezone);
  let marked = 0;
  await prisma.$transaction(async (tx) => {
    const res = await tx.leaveRequest.updateMany({
      where: { id, status: "APPROVED", cancelStatus: "PENDING" },
      data: approve
        ? { status: "CANCELLED", cancelStatus: "APPROVED", cancelDecidedById: ctx.user.id, cancelDecidedAt: new Date(), cancelNote: v.note ?? null }
        : { cancelStatus: "REJECTED", cancelDecidedById: ctx.user.id, cancelDecidedAt: new Date(), cancelNote: v.note ?? null },
    });
    if (res.count !== 1) throw new BusinessRuleError("It was decided by someone else meanwhile. Refresh the page.");
    if (approve && v.markPresent) {
      const last = r.toDate < today ? r.toDate : addDays(today, -1); // past days only: today and later are marked in as usual
      if (last >= r.fromDate) {
        const holidays = await holidaySet(ctx.organization.id, r.fromDate, last);
        const existing = await tx.attendanceRecord.findMany({ where: { employeeId: r.employeeId, attendanceDate: { gte: r.fromDate, lte: last } }, select: { id: true, attendanceDate: true, timeIn: true, autoAbsentAt: true } });
        for (let d = r.fromDate; d <= last; d = addDays(d, 1)) {
          if (isOffDay(toIsoDate(d), holidays)) continue;
          const rec = existing.find((x) => x.attendanceDate.getTime() === d.getTime());
          if (rec?.timeIn) continue; // marked in: already counts as worked
          const remark = `Present: leave cancelled (approved by ${ctx.user.name ?? "the Team Lead"})`;
          if (rec) await tx.attendanceRecord.update({ where: { id: rec.id }, data: { status: "PRESENT", autoAbsentAt: null, remarks: remark, recordedById: ctx.user.id } });
          else await tx.attendanceRecord.create({ data: { organizationId: ctx.organization.id, employeeId: r.employeeId, attendanceDate: dateOnly(toIsoDate(d)), status: "PRESENT", remarks: remark, recordedById: ctx.user.id } });
          marked++;
        }
      }
    }
    await audit(tx, ctx, approve ? "leave.cancel_approved" : "leave.cancel_rejected", "leave_request", id, { marked });
    await notifyEmployees(tx, ctx.organization.id, [r.employeeId], {
      type: "leave.cancel_decided",
      title: approve ? `Your leave of ${when(r.fromDate, r.toDate)} is cancelled` : `Your request to cancel leave of ${when(r.fromDate, r.toDate)} was not accepted`,
      body: [approve ? "The leave is given back; the days you worked count as present." : null, v.note].filter(Boolean).join(" ") || undefined,
      link: "/app/attendance?tab=leave",
    });
  });
  return { approve, marked };
}

/** Cancellations waiting for this member (as Team Lead / administrator). */
export async function leaveCancelsToDecide(ctx: AppContext) {
  const admin = can(ctx, "org.manage");
  if (!admin && !ctx.employee) return [];
  return prisma.leaveRequest.findMany({
    where: {
      organizationId: ctx.organization.id, status: "APPROVED", cancelStatus: "PENDING", employeeId: { not: ctx.employee?.id ?? NO_EMPLOYEE },
      ...(admin ? {} : { employee: { reportsTo: { some: { managerId: ctx.employee!.id } } } }),
    },
    orderBy: { cancelRequestedAt: "asc" },
    include: { employee: { select: { firstName: true, lastName: true } } },
  });
}
