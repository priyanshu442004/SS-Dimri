import "server-only";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { NO_EMPLOYEE } from "@/lib/ids";
import type { AppContext } from "@/lib/session";
import { leadScopeIds } from "./office-rules";
import { markRequestsToDecide } from "./mark-requests";
import { leaveCancelsToDecide } from "./leave-cancel";
import { advanceRequestsWaiting } from "./claims";
import { firmResignations } from "./resignations";
import { escalationsToDecide, escalationsWaitingCount, myEscalations } from "./task-escalations";

// Notifications → Requests (tracker S.No. 108, reopened 28 Nov 2026): every request in one place —
// late / half-day, leave early, overtime, weekly off, Sunday / holiday work, mark attendance, leave,
// leave cancellation and advance — to approve or reject without visiting each page, and the
// person's own requests with their status. The same rules decide who sees what as on each page:
// Team Leads (and whoever covers for them) for their team, administrators for everyone, advance
// requests for administrators; a task someone can't do for whoever gave it (21 Dec 2026). Conveyance needs no approval since 2 Dec 2026: it goes straight into
// payroll and administrators reject it there if needed (it is still listed under the person's own requests).

/** Everything waiting for this member's decision. */
export async function requestsToDecideAll(ctx: AppContext) {
  const scope = await leadScopeIds(ctx);
  const lead = scope === "ALL" || scope.length > 0;
  const notMe = { not: ctx.employee?.id ?? NO_EMPLOYEE };
  const who = scope === "ALL" ? notMe : { in: scope };
  const [attendance, marks, leaves, cancels, advances, escalations] = await Promise.all([
    lead
      ? prisma.attendanceRequest.findMany({
          where: { organizationId: ctx.organization.id, employeeId: who, kind: { not: "MARK_ATTENDANCE" }, status: "PENDING" },
          orderBy: [{ requestDate: "asc" }, { createdAt: "asc" }],
          take: 200,
          include: { employee: { select: { id: true, firstName: true, lastName: true } } },
        })
      : Promise.resolve([]),
    markRequestsToDecide(ctx),
    lead
      ? prisma.leaveRequest.findMany({
          where: { organizationId: ctx.organization.id, status: "PENDING", employeeId: scope === "ALL" ? notMe : { in: scope } },
          orderBy: { fromDate: "asc" },
          include: { employee: { select: { firstName: true, lastName: true } } },
        })
      : Promise.resolve([]),
    leaveCancelsToDecide(ctx),
    advanceRequestsWaiting(ctx),
    escalationsToDecide(ctx),
  ]);
  // Resignations (tracker S.No. 190): administrators decide them.
  const resignations = await firmResignations(ctx, true);
  const total = attendance.length + marks.length + leaves.length + cancels.length + advances.length + resignations.length + escalations.length;
  return { escalations, attendance, marks, leaves, cancels, advances, resignations, total };
}

/** How many requests wait for this member (badge on the Requests tab). Cheap counts only. */
export async function requestsWaitingCount(ctx: AppContext) {
  const scope = await leadScopeIds(ctx);
  const lead = scope === "ALL" || scope.length > 0;
  const notMe = { not: ctx.employee?.id ?? NO_EMPLOYEE };
  const who = scope === "ALL" ? notMe : { in: scope };
  const payroll = can(ctx, "payroll.manage");
  const [a, m, l, c, ad, rs, es] = await Promise.all([
    lead ? prisma.attendanceRequest.count({ where: { organizationId: ctx.organization.id, employeeId: who, kind: { not: "MARK_ATTENDANCE" }, status: "PENDING" } }) : 0,
    markRequestsToDecide(ctx).then((r) => r.length),
    lead ? prisma.leaveRequest.count({ where: { organizationId: ctx.organization.id, status: "PENDING", employeeId: who } }) : 0,
    lead ? prisma.leaveRequest.count({ where: { organizationId: ctx.organization.id, status: "APPROVED", cancelStatus: "PENDING", employeeId: who } }) : 0,
    payroll ? prisma.advanceRequest.count({ where: { organizationId: ctx.organization.id, status: "PENDING" } }) : 0,
    can(ctx, "employees.manage") ? prisma.resignation.count({ where: { organizationId: ctx.organization.id, status: "PENDING" } }) : 0,
    escalationsWaitingCount(ctx),
  ]);
  return a + m + l + c + ad + rs + es;
}

/** The member's own requests of the last 45 days, newest first, across every kind. */
export async function myRequestsAll(ctx: AppContext) {
  if (!ctx.employee) return null;
  const me = ctx.employee.id;
  const since = new Date(Date.now() - 45 * 86_400_000);
  const [att, leave, conv, adv, resign, tasks] = await Promise.all([
    prisma.attendanceRequest.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 40, include: { decidedBy: { select: { name: true } } } }),
    prisma.leaveRequest.findMany({ where: { employeeId: me, OR: [{ createdAt: { gte: since } }, { cancelRequestedAt: { gte: since } }] }, orderBy: { createdAt: "desc" }, take: 30, include: { decidedBy: { select: { name: true } } } }),
    prisma.conveyanceClaim.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 40, include: { client: { select: { tradeName: true } }, decidedBy: { select: { name: true } } } }),
    prisma.advanceRequest.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 10, include: { decidedBy: { select: { name: true } } } }),
    prisma.resignation.findMany({ where: { employeeId: me, OR: [{ createdAt: { gte: since } }, { status: { in: ["PENDING", "APPROVED"] }, exitedAt: null }] }, orderBy: { createdAt: "desc" }, take: 3, include: { decidedBy: { select: { name: true } } } }),
    myEscalations(me, since),
  ]);
  return { att, leave, conv, adv, resign, tasks };
}
