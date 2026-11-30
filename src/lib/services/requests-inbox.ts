import "server-only";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { NO_EMPLOYEE } from "@/lib/ids";
import type { AppContext } from "@/lib/session";
import { leadScopeIds } from "./office-rules";
import { markRequestsToDecide } from "./mark-requests";
import { leaveCancelsToDecide } from "./leave-cancel";
import { advanceRequestsWaiting } from "./claims";

// Notifications → Requests (tracker S.No. 108, reopened 28 Nov 2026): every request in one place —
// late / half-day, leave early, overtime, weekly off, Sunday / holiday work, mark attendance, leave,
// leave cancellation, conveyance and advance — to approve or reject without visiting each page, and the
// person's own requests with their status. The same rules decide who sees what as on each page:
// Team Leads (and whoever covers for them) for their team, administrators for everyone, payroll
// requests (conveyance, advance) for administrators.

/** Everything waiting for this member's decision. */
export async function requestsToDecideAll(ctx: AppContext) {
  const scope = await leadScopeIds(ctx);
  const lead = scope === "ALL" || scope.length > 0;
  const notMe = { not: ctx.employee?.id ?? NO_EMPLOYEE };
  const who = scope === "ALL" ? notMe : { in: scope };
  const payroll = can(ctx, "payroll.manage");
  const [attendance, marks, leaves, cancels, conveyance, advances] = await Promise.all([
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
    payroll
      ? prisma.conveyanceClaim.findMany({
          where: { organizationId: ctx.organization.id, status: "PENDING", ...(ctx.role === "OWNER" ? {} : { employeeId: notMe }) },
          orderBy: [{ claimDate: "asc" }],
          take: 200,
          include: { client: { select: { tradeName: true } }, employee: { select: { firstName: true, lastName: true } } },
        })
      : Promise.resolve([]),
    advanceRequestsWaiting(ctx),
  ]);
  const total = attendance.length + marks.length + leaves.length + cancels.length + conveyance.length + advances.length;
  return { attendance, marks, leaves, cancels, conveyance, advances, total };
}

/** How many requests wait for this member (badge on the Requests tab). Cheap counts only. */
export async function requestsWaitingCount(ctx: AppContext) {
  const scope = await leadScopeIds(ctx);
  const lead = scope === "ALL" || scope.length > 0;
  const notMe = { not: ctx.employee?.id ?? NO_EMPLOYEE };
  const who = scope === "ALL" ? notMe : { in: scope };
  const payroll = can(ctx, "payroll.manage");
  const [a, m, l, c, cv, ad] = await Promise.all([
    lead ? prisma.attendanceRequest.count({ where: { organizationId: ctx.organization.id, employeeId: who, kind: { not: "MARK_ATTENDANCE" }, status: "PENDING" } }) : 0,
    markRequestsToDecide(ctx).then((r) => r.length),
    lead ? prisma.leaveRequest.count({ where: { organizationId: ctx.organization.id, status: "PENDING", employeeId: who } }) : 0,
    lead ? prisma.leaveRequest.count({ where: { organizationId: ctx.organization.id, status: "APPROVED", cancelStatus: "PENDING", employeeId: who } }) : 0,
    payroll ? prisma.conveyanceClaim.count({ where: { organizationId: ctx.organization.id, status: "PENDING", ...(ctx.role === "OWNER" ? {} : { employeeId: notMe }) } }) : 0,
    payroll ? prisma.advanceRequest.count({ where: { organizationId: ctx.organization.id, status: "PENDING" } }) : 0,
  ]);
  return a + m + l + c + cv + ad;
}

/** The member's own requests of the last 45 days, newest first, across every kind. */
export async function myRequestsAll(ctx: AppContext) {
  if (!ctx.employee) return null;
  const me = ctx.employee.id;
  const since = new Date(Date.now() - 45 * 86_400_000);
  const [att, leave, conv, adv] = await Promise.all([
    prisma.attendanceRequest.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 40, include: { decidedBy: { select: { name: true } } } }),
    prisma.leaveRequest.findMany({ where: { employeeId: me, OR: [{ createdAt: { gte: since } }, { cancelRequestedAt: { gte: since } }] }, orderBy: { createdAt: "desc" }, take: 30, include: { decidedBy: { select: { name: true } } } }),
    prisma.conveyanceClaim.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 40, include: { client: { select: { tradeName: true } }, decidedBy: { select: { name: true } } } }),
    prisma.advanceRequest.findMany({ where: { employeeId: me, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 10, include: { decidedBy: { select: { name: true } } } }),
  ]);
  return { att, leave, conv, adv };
}
