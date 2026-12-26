import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { addDays, formatDate, hhmmToMinutes, isoDateInTz, minutesOfDayInTz, todayDateOnly } from "@/lib/dates";
import { NO_EMPLOYEE } from "@/lib/ids";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { firstApprover, nextApprover, officeMinutes, seniorChoices, type AllocationLine, type RouteGraph, type RouteRole } from "@/lib/domain/request-routing";
import { getPolicy, holidaySet, isOffDay, leadScopeIds } from "./office-rules";
import { notifyEmployees, notifyRoles } from "./notifications";

// One request, one senior (S.No. 230, 231, 233; client, 25 Dec 2026). The person says which client the work
// is for; the request goes to that client's senior only, shows on that senior's dashboard, and moves one
// level up when not acted on in the set office time (Settings → Leave & timing). Salary advances are not
// routed here: they go straight to the administrators and whoever holds "Decide salary advances" (S.No. 232).

type Db = Prisma.TransactionClient | typeof prisma;

export async function routeGraph(organizationId: string): Promise<RouteGraph> {
  const today = todayDateOnly();
  const [members, rels, allocs] = await Promise.all([
    prisma.organizationMembership.findMany({ where: { organizationId, status: "ACTIVE", viewOnly: false, employeeId: { not: null }, role: { not: "CLIENT" }, employee: { employmentStatus: { not: "EXITED" } } }, select: { employeeId: true, role: true } }),
    prisma.employeeReportingRelationship.findMany({ where: { employee: { organizationId } }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }], select: { employeeId: true, managerId: true } }),
    prisma.teamAllocation.findMany({
      where: { organizationId, status: "ACTIVE", startDate: { lte: addDays(today, 1) }, OR: [{ endDate: null }, { endDate: { gte: today } }] },
      orderBy: { createdAt: "asc" },
      select: { employeeId: true, clientId: true, reportsToEmployeeId: true, teamLeaderEmployeeId: true, client: { select: { tradeName: true } } },
    }),
  ]);
  const managers = new Map<string, string[]>();
  for (const r of rels) managers.set(r.employeeId, [...(managers.get(r.employeeId) ?? []), r.managerId]);
  const allocations = new Map<string, AllocationLine[]>();
  for (const a of allocs) allocations.set(a.employeeId, [...(allocations.get(a.employeeId) ?? []), { clientId: a.clientId, clientName: a.client.tradeName, reportsTo: a.reportsToEmployeeId, teamLeader: a.teamLeaderEmployeeId }]);
  return { roles: new Map(members.map((m) => [m.employeeId!, m.role as RouteRole])), managers, allocations };
}

// ---------------------------------------------------------------- the three fields of every request form

export const routeSchema = z.object({
  workClientId: z.union([z.literal("").transform(() => undefined), z.uuid()]).optional(),
  approverId: z.union([z.literal("").transform(() => undefined), z.uuid()]).optional(),
});
export type RouteInput = z.infer<typeof routeSchema>;

/** The client the person is at now: the open visit, else the client marked in at today. */
export async function sittingAt(ctx: AppContext): Promise<{ clientId: string | null; name: string } | null> {
  if (!ctx.employee) return null;
  const day = todayDateOnly(ctx.organization.timezone);
  const [visit, rec] = await Promise.all([
    prisma.clientVisit.findFirst({ where: { employeeId: ctx.employee.id, visitDate: day, endedAt: null }, orderBy: { startedAt: "desc" }, select: { clientId: true, placeName: true } }),
    prisma.attendanceRecord.findFirst({ where: { employeeId: ctx.employee.id, attendanceDate: day, timeIn: { not: null }, timeOut: null }, select: { workLocation: true, workPlace: true } }),
  ]);
  if (visit) return { clientId: visit.clientId, name: visit.placeName };
  if (rec?.workLocation && rec.workLocation !== "OFFICE" && rec.workPlace) {
    const c = await prisma.client.findFirst({ where: { organizationId: ctx.organization.id, tradeName: { equals: rec.workPlace, mode: "insensitive" } }, select: { id: true } });
    return { clientId: c?.id ?? null, name: rec.workPlace };
  }
  return null;
}

export type RouteForm = {
  sitting: string | null;
  defaultClientId: string;
  clients: { value: string; label: string; senior: string }[];
  seniors: { value: string; label: string }[];
  /** The reporting senior ("" = the administrators), used when no client is chosen. */
  defaultSenior: string;
};

/** What the request forms show: where the person sits, their clients with each one's senior, and their seniors. */
export async function routeForm(ctx: AppContext): Promise<RouteForm | null> {
  if (!ctx.employee) return null;
  const me = ctx.employee.id;
  const [g, at] = await Promise.all([routeGraph(ctx.organization.id), sittingAt(ctx)]);
  const choices = seniorChoices(g, me);
  const names = new Map((await prisma.employee.findMany({ where: { id: { in: choices.map((c) => c.id) } }, select: { id: true, firstName: true, lastName: true } })).map((e) => [e.id, `${e.firstName} ${e.lastName ?? ""}`.trim()]));
  const clients = new Map<string, { value: string; label: string; senior: string }>();
  for (const a of g.allocations.get(me) ?? []) clients.set(a.clientId, { value: a.clientId, label: a.clientName, senior: firstApprover(g, me, a.clientId) ?? "" });
  if (at?.clientId && !clients.has(at.clientId)) clients.set(at.clientId, { value: at.clientId, label: at.name, senior: firstApprover(g, me, null) ?? "" });
  return {
    sitting: at?.name ?? null,
    defaultClientId: at?.clientId ?? "",
    clients: [...clients.values()].sort((a, b) => a.label.localeCompare(b.label)),
    seniors: choices.map((c) => ({ value: c.id, label: `${names.get(c.id) ?? "—"} — ${c.why}` })),
    defaultSenior: firstApprover(g, me, null) ?? "",
  };
}

export type Route = { approverEmployeeId: string | null; approverSince: Date; approverLevel: number; clientId: string | null; sittingAt: string | null };

/** Work out who gets this request; the senior chosen on the form must be one of the person's own seniors. */
export async function resolveRoute(ctx: AppContext, v: RouteInput): Promise<Route> {
  const me = ctx.employee!.id;
  const [g, at] = await Promise.all([routeGraph(ctx.organization.id), sittingAt(ctx)]);
  // "Work for client" sent empty = none; not sent at all (an older form) = where the person sits.
  const clientId = v.workClientId ?? (v.approverId ? null : at?.clientId ?? null);
  if (clientId && clientId !== at?.clientId && !(g.allocations.get(me) ?? []).some((a) => a.clientId === clientId)) throw new BusinessRuleError("Choose one of the clients allocated to you.");
  if (v.approverId && !seniorChoices(g, me).some((c) => c.id === v.approverId)) throw new BusinessRuleError("Choose one of your own seniors to send this to.");
  return { approverEmployeeId: v.approverId ?? firstApprover(g, me, clientId), approverSince: new Date(), approverLevel: 0, clientId, sittingAt: at?.name.slice(0, 160) ?? null };
}

/** Tell the one person who decides (the administrators when nobody else is above). */
export async function notifyApprover(tx: Prisma.TransactionClient, organizationId: string, approverEmployeeId: string | null, note: { type: string; title: string; body?: string; link: string }, exceptUserId?: string) {
  if (approverEmployeeId) await notifyEmployees(tx, organizationId, [approverEmployeeId], note);
  else await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], note, exceptUserId);
}

export async function approverName(approverEmployeeId: string | null, db: Db = prisma): Promise<string> {
  if (!approverEmployeeId) return "the administrators";
  const e = await db.employee.findUnique({ where: { id: approverEmployeeId }, select: { firstName: true, lastName: true } });
  return e ? `${e.firstName} ${e.lastName ?? ""}`.trim() : "your senior";
}

// ---------------------------------------------------------------- who may see and decide

type Routed = { employeeId: string; approverEmployeeId: string | null; approverSince: Date | null };

/** Only the senior it is with now decides; at the top level, the administrators. */
export function isApprover(ctx: AppContext, r: Routed): boolean {
  if (r.employeeId === ctx.employee?.id) return false;
  if (r.approverEmployeeId) return r.approverEmployeeId === ctx.employee?.id;
  return can(ctx, "org.manage");
}

export function assertApprover(ctx: AppContext, r: Routed) {
  if (!isApprover(ctx, r)) throw new BusinessRuleError(r.approverEmployeeId ? "This request is with another senior now. It moves up by itself when they do not act in time." : "This request is with the administrators.");
}

/** Prisma filter: requests waiting for this member right now. */
export function mineToDecide(ctx: AppContext) {
  const me = ctx.employee?.id ?? NO_EMPLOYEE;
  return { employeeId: { not: me }, OR: [{ approverEmployeeId: me }, ...(can(ctx, "org.manage") ? [{ approverEmployeeId: null }] : [])] };
}

/**
 * Requests that are with a senior now: to follow, not to decide. For the administrators only: a senior sees the
 * requests sent to them and nobody else's (client, 26 Dec 2026, S.No. 231).
 */
export async function withOtherSeniors(ctx: AppContext) {
  const scope = await leadScopeIds(ctx);
  if (scope !== "ALL" || !can(ctx, "org.manage")) return [];
  const me = ctx.employee?.id ?? NO_EMPLOYEE;
  const where = { organizationId: ctx.organization.id, employeeId: { not: me }, approverEmployeeId: { not: null }, NOT: { approverEmployeeId: me } };
  const select = { id: true, approverSince: true, approverLevel: true, employee: { select: { firstName: true, lastName: true } }, approver: { select: { firstName: true, lastName: true } } };
  const [att, leave] = await Promise.all([
    prisma.attendanceRequest.findMany({ where: { ...where, status: "PENDING" }, orderBy: { approverSince: "asc" }, take: 50, select: { ...select, kind: true, requestDate: true } }),
    prisma.leaveRequest.findMany({ where: { ...where, AND: [{ OR: [{ status: "PENDING" }, { status: "APPROVED", cancelStatus: "PENDING" }] }] }, orderBy: { approverSince: "asc" }, take: 50, select: { ...select, status: true, fromDate: true } }),
  ]);
  return [
    ...att.map((r) => ({ ...r, what: r.kind as string, date: r.requestDate })),
    ...leave.map((r) => ({ ...r, what: r.status === "PENDING" ? "LEAVE" : "LEAVE_CANCEL", date: r.fromDate })),
  ].sort((a, b) => (a.approverSince?.getTime() ?? 0) - (b.approverSince?.getTime() ?? 0));
}

// ---------------------------------------------------------------- one level up when not acted on

/** Attendance to mark today cannot wait hours: it moves up every half hour (the 12:00 cut-off is near). */
const MARK_MINUTES = 30;

export async function officeClock(organizationId: string, tz: string, daysBack = 30) {
  const today = todayDateOnly(tz);
  const [policy, holidays] = await Promise.all([getPolicy(organizationId), holidaySet(organizationId, addDays(today, -daysBack), today)]);
  const clock = { start: hhmmToMinutes(policy.row.officeStart), end: hhmmToMinutes(policy.row.officeEnd), isOff: (iso: string) => isOffDay(iso, holidays) };
  const at = (d: Date) => ({ iso: isoDateInTz(d, tz), minute: minutesOfDayInTz(d, tz) });
  return { policy, since: (d: Date, now: Date) => officeMinutes(at(d), at(now), clock) };
}

const WHAT: Record<string, string> = { LATE_ARRIVAL: "late arrival", EARLY_LEAVE: "leave early", OVERTIME: "overtime", WEEKLY_OFF: "weekly off", OFF_DAY_WORK: "Sunday / holiday work", MARK_ATTENDANCE: "mark my attendance", CLIENT_HOLIDAY: "client holiday", LEAVE: "leave", LEAVE_CANCEL: "leave cancellation" };

/**
 * Every waiting request not acted on in the set office time moves one level up; the new senior is told, and so is
 * the person. Requests raised before this rule (no senior yet) are given their first senior.
 */
export async function sweepRequestLevels(organizationId: string, tz: string): Promise<{ moved: number }> {
  const today = todayDateOnly(tz);
  const sel = { id: true, employeeId: true, clientId: true, approverEmployeeId: true, approverSince: true, approverLevel: true, employee: { select: { firstName: true, lastName: true } } };
  const open = { organizationId, OR: [{ approverSince: null }, { approverEmployeeId: { not: null } }] };
  const [att, leave] = await Promise.all([
    prisma.attendanceRequest.findMany({ where: { ...open, status: "PENDING", AND: [{ OR: [{ kind: { not: "MARK_ATTENDANCE" } }, { requestDate: today }] }] }, take: 300, select: { ...sel, kind: true, requestDate: true } }),
    prisma.leaveRequest.findMany({ where: { ...open, AND: [{ OR: [{ status: "PENDING" }, { status: "APPROVED", cancelStatus: "PENDING" }] }] }, take: 300, select: { ...sel, status: true, fromDate: true } }),
  ]);
  const rows = [
    ...att.map((r) => ({ ...r, table: "attendance" as const, what: r.kind as string, date: r.requestDate })),
    ...leave.map((r) => ({ ...r, table: "leave" as const, what: r.status === "PENDING" ? "LEAVE" : "LEAVE_CANCEL", date: r.fromDate })),
  ];
  if (!rows.length) return { moved: 0 };
  const now = new Date();
  const [g, clock] = await Promise.all([routeGraph(organizationId), officeClock(organizationId, tz)]);
  let moved = 0;
  for (const r of rows) {
    const assign = !r.approverSince;
    const gone = !!r.approverEmployeeId && !g.roles.has(r.approverEmployeeId); // left the firm / login closed
    const limit = r.what === "MARK_ATTENDANCE" ? Math.min(MARK_MINUTES, clock.policy.row.requestEscalateMinutes) : clock.policy.row.requestEscalateMinutes;
    if (!assign && !gone && clock.since(r.approverSince!, now) < limit) continue;
    const next = assign ? firstApprover(g, r.employeeId, r.clientId) : nextApprover(g, r.employeeId, r.approverEmployeeId!, r.clientId, r.approverLevel);
    const data = { approverEmployeeId: next, approverSince: now, ...(assign ? {} : { approverLevel: r.approverLevel + 1 }) };
    const claim = { id: r.id, approverSince: r.approverSince };
    const res = r.table === "attendance" ? await prisma.attendanceRequest.updateMany({ where: { ...claim, status: "PENDING" }, data }) : await prisma.leaveRequest.updateMany({ where: claim, data });
    if (res.count !== 1) continue;
    moved++;
    const who = `${r.employee.firstName} ${r.employee.lastName ?? ""}`.trim();
    const link = "/app/notifications?tab=requests";
    await prisma.$transaction(async (tx) => {
      const before = assign ? null : await approverName(r.approverEmployeeId, tx);
      await notifyApprover(tx, organizationId, next, {
        type: "request.escalated",
        title: assign ? `Waiting for your decision: ${who}, ${WHAT[r.what] ?? "request"} for ${formatDate(r.date)}` : `Moved up to you: ${who}, ${WHAT[r.what] ?? "request"} for ${formatDate(r.date)}`,
        body: before ? `${before} did not act on it in time.` : undefined, link,
      });
      if (!assign) await notifyEmployees(tx, organizationId, [r.employeeId], { type: "request.escalated", title: `Your ${WHAT[r.what] ?? "request"} request is now with ${await approverName(next, tx)}`, body: `${before} did not act on it in time.`, link });
    });
  }
  return { moved };
}

/**
 * Each person's immediate senior only (S.No. 230): the reminders and flags about someone go to one level, never
 * to every senior above them. Nobody above = an empty list (the administrators).
 */
export async function immediateSeniors(organizationId: string, employeeIds: string[]): Promise<Map<string, string[]>> {
  if (!employeeIds.length) return new Map();
  const g = await routeGraph(organizationId);
  return new Map(employeeIds.map((id) => { const s = firstApprover(g, id); return [id, s ? [s] : []]; }));
}

/**
 * A timesheet / EOD report still missing after it was flagged (S.No. 230): first the immediate senior is told, then —
 * when it is still not filed in the set office time — one level up each time, ending with the administrators.
 */
export async function sweepEodLevels(organizationId: string, tz: string): Promise<{ moved: number }> {
  const today = todayDateOnly(tz);
  const rows = await prisma.dailyPlan.findMany({
    where: { organizationId, planDate: { gte: addDays(today, -7), lt: today }, eodFlaggedAt: { not: null }, eodSubmittedAt: null, OR: [{ eodLevelAt: null }, { eodToldEmployeeId: { not: null } }] },
    take: 300,
    select: { id: true, employeeId: true, planDate: true, eodToldEmployeeId: true, eodLevel: true, eodLevelAt: true, eodFlaggedAt: true, employee: { select: { firstName: true, lastName: true } } },
  });
  if (!rows.length) return { moved: 0 };
  const now = new Date();
  const [g, clock] = await Promise.all([routeGraph(organizationId), officeClock(organizationId, tz)]);
  let moved = 0;
  for (const r of rows) {
    if (!r.eodLevelAt) {
      // Flagged by sweepPlanFlags: the immediate senior was told then. This only records whose turn it is.
      await prisma.dailyPlan.updateMany({ where: { id: r.id, eodLevelAt: null }, data: { eodToldEmployeeId: firstApprover(g, r.employeeId), eodLevel: 0, eodLevelAt: r.eodFlaggedAt } });
      continue;
    }
    if (clock.since(r.eodLevelAt, now) < clock.policy.row.eodEscalateMinutes) continue;
    if (await raiseEodLevel(organizationId, g, r, now)) moved++;
  }
  return { moved };
}

type EodRow = { id: string; employeeId: string; planDate: Date; eodToldEmployeeId: string | null; eodLevel: number; eodLevelAt: Date | null; employee: { firstName: string; lastName: string | null } };

/** Move one missing report to the next senior and tell them. */
export async function raiseEodLevel(organizationId: string, g: RouteGraph, r: EodRow, now: Date, by?: string): Promise<boolean> {
  const next = r.eodToldEmployeeId ? nextApprover(g, r.employeeId, r.eodToldEmployeeId, null, r.eodLevel) : null;
  const res = await prisma.dailyPlan.updateMany({ where: { id: r.id, eodLevelAt: r.eodLevelAt, eodSubmittedAt: null }, data: { eodToldEmployeeId: next, eodLevel: r.eodLevel + 1, eodLevelAt: now } });
  if (res.count !== 1) return false;
  const who = `${r.employee.firstName} ${r.employee.lastName ?? ""}`.trim();
  await prisma.$transaction(async (tx) => notifyApprover(tx, organizationId, next, {
    type: "daily_plan.eod_level_up",
    title: `Timesheet / EOD still not filed: ${who} (${formatDate(r.planDate)})`,
    body: by ? `Escalated by ${by}.` : `${await approverName(r.eodToldEmployeeId, tx)} was told first and it is still missing.`,
    link: `/app/timesheet?tab=team-plans&date=${r.planDate.toISOString().slice(0, 10)}`,
  }));
  return true;
}
