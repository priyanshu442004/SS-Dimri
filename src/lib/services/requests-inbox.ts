import "server-only";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { todayDateOnly } from "@/lib/dates";
import type { AppContext } from "@/lib/session";
import { mineToDecide, withOtherSeniors } from "./request-routing";
import { markRequestsToDecide } from "./mark-requests";
import { leaveCancelsToDecide } from "./leave-cancel";
import { advanceRequestsWaiting } from "./claims";
import { firmResignations } from "./resignations";
import { escalationsToDecide, escalationsWaitingCount, myEscalations } from "./task-escalations";

// Notifications → Requests (tracker S.No. 108, reopened 28 Nov 2026): every request in one place —
// late / half-day, leave early, overtime, weekly off, Sunday / holiday work, mark attendance, leave,
// leave cancellation and advance — to approve or reject without visiting each page, and the
// person's own requests with their status. Each request waits for ONE senior (25 Dec 2026, S.No. 231, 233) and
// moves up when not acted on; advance requests for administrators and whoever holds that right (S.No. 232); a task someone can't do for whoever gave it (21 Dec 2026). Conveyance needs no approval since 2 Dec 2026: it goes straight into
// payroll and administrators reject it there if needed (it is still listed under the person's own requests).

/** Everything waiting for this member's decision. */
export async function requestsToDecideAll(ctx: AppContext) {
  const mine = mineToDecide(ctx);
  const [attendance, marks, leaves, cancels, advances, escalations, resignations, following] = await Promise.all([
    prisma.attendanceRequest.findMany({
      where: { organizationId: ctx.organization.id, ...mine, kind: { not: "MARK_ATTENDANCE" }, status: "PENDING" },
      orderBy: [{ requestDate: "asc" }, { createdAt: "asc" }],
      take: 200,
      include: { employee: { select: { id: true, firstName: true, lastName: true } }, client: { select: { tradeName: true } } },
    }),
    markRequestsToDecide(ctx),
    prisma.leaveRequest.findMany({
      where: { organizationId: ctx.organization.id, ...mine, status: "PENDING" },
      orderBy: { fromDate: "asc" },
      include: { employee: { select: { firstName: true, lastName: true } } },
    }),
    leaveCancelsToDecide(ctx),
    advanceRequestsWaiting(ctx),
    escalationsToDecide(ctx),
    // Resignations (tracker S.No. 190): administrators decide them.
    firmResignations(ctx, true),
    withOtherSeniors(ctx),
  ]);
  const clientIds = [...new Set(leaves.map((l) => l.clientId).filter((x): x is string => !!x))];
  const clientNames = new Map(clientIds.length ? (await prisma.client.findMany({ where: { id: { in: clientIds } }, select: { id: true, tradeName: true } })).map((c) => [c.id, c.tradeName]) : []);
  const total = attendance.length + marks.length + leaves.length + cancels.length + advances.length + resignations.length + escalations.length;
  return { escalations, attendance, marks, leaves, cancels, advances, resignations, following, clientNames, total };
}

/** How many requests wait for this member (badge on the Requests tab, dashboard). Cheap counts only. */
export async function requestsWaitingCount(ctx: AppContext) {
  const mine = mineToDecide(ctx);
  const org = ctx.organization.id;
  const counts = await Promise.all([
    prisma.attendanceRequest.count({ where: { organizationId: org, status: "PENDING", AND: [mine, { OR: [{ kind: { not: "MARK_ATTENDANCE" } }, { requestDate: todayDateOnly(ctx.organization.timezone) }] }] } }),
    prisma.leaveRequest.count({ where: { organizationId: org, ...mine, status: "PENDING" } }),
    leaveCancelsToDecide(ctx).then((r) => r.length),
    can(ctx, "advances.approve") ? prisma.advanceRequest.count({ where: { organizationId: org, status: "PENDING" } }) : 0,
    can(ctx, "employees.manage") ? prisma.resignation.count({ where: { organizationId: org, status: "PENDING" } }) : 0,
    escalationsWaitingCount(ctx),
  ]);
  return counts.reduce((a, b) => a + b, 0);
}

/** The member's own requests of the last 45 days, newest first, across every kind. */
export async function myRequestsAll(ctx: AppContext) {
  if (!ctx.employee) return null;
  const me = ctx.employee.id;
  const since = new Date(Date.now() - 45 * 86_400_000);
  const [att, leave, conv, adv, resign, tasks] = await Promise.all([
    prisma.attendanceRequest.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 40, include: { decidedBy: { select: { name: true } }, approver: { select: { firstName: true, lastName: true } } } }),
    prisma.leaveRequest.findMany({ where: { employeeId: me, OR: [{ createdAt: { gte: since } }, { cancelRequestedAt: { gte: since } }] }, orderBy: { createdAt: "desc" }, take: 30, include: { decidedBy: { select: { name: true } }, approver: { select: { firstName: true, lastName: true } } } }),
    prisma.conveyanceClaim.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 40, include: { client: { select: { tradeName: true } }, decidedBy: { select: { name: true } } } }),
    prisma.advanceRequest.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 10, include: { decidedBy: { select: { name: true } } } }),
    prisma.resignation.findMany({ where: { employeeId: me, OR: [{ createdAt: { gte: since } }, { status: { in: ["PENDING", "APPROVED"] }, exitedAt: null }] }, orderBy: { createdAt: "desc" }, take: 3, include: { decidedBy: { select: { name: true } } } }),
    myEscalations(me, since),
  ]);
  return { att, leave, conv, adv, resign, tasks };
}
