import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zCheckbox, zOptionalText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { NO_EMPLOYEE } from "@/lib/ids";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";
import { holidaySet, isOffDay } from "./office-rules";
import { assertApprover, mineToDecide, notifyApprover, resolveRoute, routeSchema } from "./request-routing";

// Cancelling leave (tracker S.No. 131, 30 Nov 2026). A leave still waiting is simply withdrawn by the
// person. An approved leave that was not taken (they came to office) needs a cancellation request:
// their Team Lead / an administrator approves it, the leave is cancelled (so the leave count and the
// no-leave bonus come back), and the working days in it count as present — the days they marked in
// already do; days without a mark-in can be marked present by the approver.
// Client, 8 Dec 2026: once an approved leave's date has come (it has started or passed), the person can no
// longer change it, and their Team Lead cannot either: only senior management (Owner / Administrator) can.

const when = (from: Date, to: Date) => (from.getTime() === to.getTime() ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`);

/** The leave's date has come: its first day is before today. From then on only senior management may change it. */
export const leaveDatePassed = (fromDate: Date, today: Date) => fromDate < today;
const PASSED_MESSAGE = "The date of this leave has passed, so it can no longer be changed. Any change needs senior management's approval: ask an administrator.";
/** Senior management: the firm's Owner and Administrators. */
export const isSeniorManagement = (ctx: AppContext) => ctx.role === "OWNER" || ctx.role === "ADMIN";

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

export const leaveCancelSchema = z.object({ reason: z.string().trim().min(3, "Say why the leave is not needed (e.g. came to office)").max(500) }).extend(routeSchema.shape);

/** Ask to cancel one's own approved leave (not taken). */
export async function requestLeaveCancel(ctx: AppContext, id: string, v: z.infer<typeof leaveCancelSchema>) {
  if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const r = await prisma.leaveRequest.findFirst({ where: { id, employeeId: ctx.employee.id } });
  if (!r) throw new BusinessRuleError("Leave request not found.");
  if (r.status !== "APPROVED") throw new BusinessRuleError(r.status === "PENDING" ? "This leave is still waiting: withdraw it instead." : "Only approved leave can be cancelled.");
  if (r.cancelStatus === "PENDING") throw new BusinessRuleError("A cancellation is already waiting for your Team Lead.");
  const today = todayDateOnly(ctx.organization.timezone);
  if (leaveDatePassed(r.fromDate, today)) throw new BusinessRuleError(PASSED_MESSAGE);
  const route = await resolveRoute(ctx, v);
  await prisma.$transaction(async (tx) => {
    await tx.leaveRequest.update({ where: { id }, data: { cancelStatus: "PENDING", cancelReason: v.reason, cancelRequestedAt: new Date(), cancelDecidedById: null, cancelDecidedAt: null, cancelNote: null, ...route } });
    await audit(tx, ctx, "leave.cancel_requested", "leave_request", id);
    const note = { type: "leave.cancel_requested", title: `${ctx.employee!.firstName} asks to cancel leave of ${when(r.fromDate, r.toDate)}`, body: v.reason, link: "/app/notifications?tab=requests" };
    await notifyApprover(tx, ctx.organization.id, route.approverEmployeeId, note, ctx.user.id);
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
  // A leave whose date has passed is for senior management, whoever it was sent to (8 Dec 2026).
  if (!(isSeniorManagement(ctx) && leaveDatePassed(r.fromDate, todayDateOnly(ctx.organization.timezone)))) assertApprover(ctx, r);
  const approve = v.decision === "approve";
  const today = todayDateOnly(ctx.organization.timezone);
  if (approve && leaveDatePassed(r.fromDate, today) && !isSeniorManagement(ctx)) throw new BusinessRuleError("This leave's date has passed: only senior management (an administrator) can approve changing it.");
  let marked = 0;
  await prisma.$transaction(async (tx) => {
    const res = await tx.leaveRequest.updateMany({
      where: { id, status: "APPROVED", cancelStatus: "PENDING" },
      data: approve
        ? { status: "CANCELLED", cancelStatus: "APPROVED", cancelDecidedById: ctx.user.id, cancelDecidedAt: new Date(), cancelNote: v.note ?? null }
        : { cancelStatus: "REJECTED", cancelDecidedById: ctx.user.id, cancelDecidedAt: new Date(), cancelNote: v.note ?? null },
    });
    if (res.count !== 1) throw new BusinessRuleError("It was decided by someone else meanwhile. Refresh the page.");
    if (approve && v.markPresent) marked = await markPastDaysPresent(tx, ctx, r, today);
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

type Tx = Prisma.TransactionClient;

/** Past working days of a cancelled leave without a mark-in, recorded present. Returns how many. */
async function markPastDaysPresent(tx: Tx, ctx: AppContext, r: { employeeId: string; fromDate: Date; toDate: Date }, today: Date) {
  let marked = 0;
  const last = r.toDate < today ? r.toDate : addDays(today, -1); // past days only: today and later are marked in as usual
  if (last < r.fromDate) return 0;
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
  return marked;
}

export const seniorLeaveChangeSchema = z.object({ reason: z.string().trim().min(3, "Say why the leave is being changed").max(500), markPresent: zCheckbox.optional() });

/**
 * Senior management (Owner / Administrator) cancels someone's approved leave whose date has passed — the only
 * way such a leave can still be changed (client, 8 Dec 2026). Same effect as an approved cancellation.
 */
export async function seniorCancelLeave(ctx: AppContext, id: string, v: z.infer<typeof seniorLeaveChangeSchema>) {
  if (!isSeniorManagement(ctx)) throw new BusinessRuleError("Only senior management (the Owner or an administrator) can change a leave whose date has passed.");
  const r = await prisma.leaveRequest.findFirst({ where: { id, organizationId: ctx.organization.id, status: "APPROVED" } });
  if (!r) throw new BusinessRuleError("Approved leave not found. Refresh the page.");
  if (r.employeeId === ctx.employee?.id && ctx.role !== "OWNER") throw new BusinessRuleError("You cannot change your own leave.");
  const today = todayDateOnly(ctx.organization.timezone);
  let marked = 0;
  await prisma.$transaction(async (tx) => {
    const res = await tx.leaveRequest.updateMany({
      where: { id, status: "APPROVED" },
      data: { status: "CANCELLED", cancelStatus: "APPROVED", cancelReason: r.cancelReason ?? v.reason, cancelRequestedAt: r.cancelRequestedAt ?? new Date(), cancelDecidedById: ctx.user.id, cancelDecidedAt: new Date(), cancelNote: `By senior management: ${v.reason}` },
    });
    if (res.count !== 1) throw new BusinessRuleError("It was changed by someone else meanwhile. Refresh the page.");
    if (v.markPresent) marked = await markPastDaysPresent(tx, ctx, r, today);
    await audit(tx, ctx, "leave.cancelled_by_senior", "leave_request", id, { marked, reason: v.reason });
    await notifyEmployees(tx, ctx.organization.id, [r.employeeId], {
      type: "leave.cancel_decided",
      title: `Your leave of ${when(r.fromDate, r.toDate)} was cancelled by ${ctx.user.name ?? "senior management"}`,
      body: [v.reason, marked ? `${marked} working day${marked === 1 ? "" : "s"} recorded present.` : null].filter(Boolean).join(" "),
      link: "/app/attendance?tab=leave",
    });
  });
  return { marked };
}

/** Approved leave of the last month whose date has passed (Owner / Administrator: may still change it). */
export async function passedLeavesToChange(ctx: AppContext) {
  if (!isSeniorManagement(ctx)) return [];
  const today = todayDateOnly(ctx.organization.timezone);
  return prisma.leaveRequest.findMany({
    where: { organizationId: ctx.organization.id, status: "APPROVED", fromDate: { lt: today }, toDate: { gte: addDays(today, -31) }, ...(ctx.role === "OWNER" ? {} : { employeeId: { not: ctx.employee?.id ?? NO_EMPLOYEE } }) },
    orderBy: { fromDate: "desc" },
    take: 100,
    include: { employee: { select: { firstName: true, lastName: true } } },
  });
}

/** Cancellations waiting for this member (as Team Lead / administrator). */
export async function leaveCancelsToDecide(ctx: AppContext) {
  if (!can(ctx, "org.manage") && !ctx.employee) return [];
  const today = todayDateOnly(ctx.organization.timezone);
  return prisma.leaveRequest.findMany({
    where: {
      organizationId: ctx.organization.id, status: "APPROVED", cancelStatus: "PENDING", employeeId: { not: ctx.employee?.id ?? NO_EMPLOYEE },
      // The one senior it is with; a leave whose date has passed is for senior management only (8 Dec 2026).
      OR: isSeniorManagement(ctx) ? [mineToDecide(ctx), { fromDate: { lt: today } }] : [{ AND: [mineToDecide(ctx), { fromDate: { gte: today } }] }],
    },
    orderBy: { cancelRequestedAt: "asc" },
    include: { employee: { select: { firstName: true, lastName: true } } },
  });
}
