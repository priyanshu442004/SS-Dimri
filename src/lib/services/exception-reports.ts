import "server-only";
import { prisma } from "@/lib/db";
import { addDays, dateOnly, hhmmToMinutes, toIsoDate, todayDateOnly } from "@/lib/dates";
import { eodDeadlines, eodRuleApplies, eodState, leadFined, nextWorkingDay, personFined, type EodState } from "@/lib/domain/daily-plan";
import { lineIds, seesFirm } from "@/lib/hierarchy";
import type { AppContext } from "@/lib/session";
import { missedChecks } from "./plan-checks";
import { getPolicy, holidaySet, leadsOf, ruleSubjects, scheduleOf } from "./office-rules";

// Exception reports (client tracker S.No. 174–175, 8 Dec 2026): who did not file the EOD report or filed it
// late, and morning plans sent but not approved by the Team Lead. A Team Lead sees their own line; the
// owner / administrators everyone.

/** The reports need only the firm: the daily digest runs them without a signed-in person. */
export type Viewer = Pick<AppContext, "organization">;

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

/** Whose rows the viewer may see: "ALL", the ids of their line (themselves left out), or null = not a Team Lead. */
export async function exceptionScope(ctx: AppContext): Promise<"ALL" | string[] | null> {
  // The owner / administrators, and anyone given "See the team's timesheets" by name, see the whole firm.
  if (seesFirm(ctx, "timesheet.view_all")) return "ALL";
  if (!ctx.employee) return null;
  const ids = (await lineIds(ctx)).filter((id) => id !== ctx.employee!.id);
  return ids.length ? ids : null;
}

export type ExceptionFilters = { from: string; to: string; departments: string[]; employees: string[]; approvers: string[] };

async function people(ctx: Viewer, scope: "ALL" | string[], f: ExceptionFilters) {
  const subjects = await ruleSubjects(ctx.organization.id);
  const ids = [...subjects.values()].filter((s) => s.plans && (scope === "ALL" || scope.includes(s.employeeId))).map((s) => s.employeeId)
    .filter((id) => !f.employees.length || f.employees.includes(id));
  const rows = await prisma.employee.findMany({
    where: { id: { in: ids }, ...(f.departments.length ? { departmentId: { in: f.departments } } : {}) },
    select: { id: true, firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true, department: { select: { name: true } } },
  });
  const leads = await leadsOf(rows.map((r) => r.id));
  const leadIds = [...new Set([...leads.values()].flat())];
  const leadNames = new Map((await prisma.employee.findMany({ where: { id: { in: leadIds } }, select: { id: true, firstName: true, lastName: true } })).map((e) => [e.id, nameOf(e)]));
  return { rows, leads, leadNames };
}

export const EOD_EXCEPTION_LABEL = {
  MISSED: "Not filed",
  FILED_LATE: "Filed late (after the window)",
  AFTER_CHECKOUT: "Filed after check-out (within the window)",
  DUE: "Not filed yet (window still open)",
} as const;
export type EodException = keyof typeof EOD_EXCEPTION_LABEL;

export type EodExceptionRow = {
  date: string; employeeId: string; employee: string; department: string | null; teamLeader: string | null;
  kind: EodException; markOut: Date | null; filedAt: Date | null; fileBy: Date; escalatedAt: Date | null;
  personPenalty: number; leadPenalty: number; penaltyStatus: string;
};

/**
 * Days worked in the period whose EOD was not filed, filed after the window (fined), or filed only after
 * marking out / the next morning inside the 1-hour window (not fined, but listed).
 */
export async function eodExceptions(ctx: Viewer, scope: "ALL" | string[], f: ExceptionFilters): Promise<EodExceptionRow[]> {
  const org = ctx.organization.id;
  const tz = ctx.organization.timezone;
  const from = dateOnly(f.from);
  const to = dateOnly(f.to);
  const { rows: emps, leads, leadNames } = await people(ctx, scope, f);
  const filteredEmps = f.approvers.length ? emps.filter((e) => (leads.get(e.id) ?? []).some((l) => f.approvers.includes(l))) : emps;
  if (!filteredEmps.length) return [];
  const ids = filteredEmps.map((e) => e.id);
  const [policy, records, plans, holidays, nextIns] = await Promise.all([
    getPolicy(org),
    prisma.attendanceRecord.findMany({ where: { employeeId: { in: ids }, attendanceDate: { gte: from, lte: to }, status: { in: ["PRESENT", "HALF_DAY"] } }, select: { employeeId: true, attendanceDate: true, timeOut: true, scheduledStart: true, scheduledEnd: true } }),
    prisma.dailyPlan.findMany({ where: { employeeId: { in: ids }, planDate: { gte: from, lte: to } }, select: { employeeId: true, planDate: true, eodSubmittedAt: true, escalatedAt: true } }),
    holidaySet(org, from, addDays(to, 14)),
    prisma.attendanceRecord.findMany({ where: { employeeId: { in: ids }, attendanceDate: { gt: from, lte: addDays(to, 14) }, timeIn: { not: null } }, select: { employeeId: true, attendanceDate: true, timeIn: true } }),
  ]);
  const inBy = new Map(nextIns.map((r) => [`${r.employeeId}|${toIsoDate(r.attendanceDate)}`, r.timeIn!]));
  const planBy = new Map(plans.map((p) => [`${p.employeeId}|${toIsoDate(p.planDate)}`, p]));
  const empBy = new Map(filteredEmps.map((e) => [e.id, e]));
  const now = new Date();
  const out: EodExceptionRow[] = [];
  for (const r of records) {
    const e = empBy.get(r.employeeId)!;
    const iso = toIsoDate(r.attendanceDate);
    if (!eodRuleApplies(iso)) continue;
    const plan = planBy.get(`${r.employeeId}|${iso}`);
    const d = eodDeadlines(iso, holidays, scheduleOf(policy, e, r).start, hhmmToMinutes(policy.row.officeEnd), tz, inBy.get(`${r.employeeId}|${nextWorkingDay(iso, holidays)}`) ?? null);
    const state: EodState = eodState({ day: iso, worked: true, submittedAt: plan?.eodSubmittedAt ?? null, fileBy: d.fileBy, openUntil: d.openUntil, now });
    let kind: EodException | null = null;
    if (state === "MISSED") kind = "MISSED";
    else if (state === "FILED_LATE") kind = "FILED_LATE";
    else if (state === "DUE") kind = "DUE";
    else if (state === "FILED" && plan?.eodSubmittedAt && r.timeOut && plan.eodSubmittedAt > r.timeOut) kind = "AFTER_CHECKOUT";
    if (!kind) continue;
    const fined = personFined(state);
    const leadOk = leadFined({ state, submittedAt: plan?.eodSubmittedAt ?? null, escalatedAt: plan?.escalatedAt ?? null, escalateBy: d.escalateBy, now });
    const firstLead = leads.get(e.id)?.[0];
    out.push({
      date: iso, employeeId: e.id, employee: nameOf(e), department: e.department?.name ?? null,
      teamLeader: (leads.get(e.id) ?? []).map((l) => leadNames.get(l)).filter(Boolean).join(", ") || null,
      kind, markOut: r.timeOut, filedAt: plan?.eodSubmittedAt ?? null, fileBy: d.fileBy, escalatedAt: plan?.escalatedAt ?? null,
      personPenalty: fined ? policy.row.eodPenaltyRupees : 0,
      leadPenalty: leadOk && firstLead ? policy.row.leadPenaltyRupees : 0,
      penaltyStatus: fined
        ? `₹${policy.row.eodPenaltyRupees} fine${leadOk && firstLead ? ` + ₹${policy.row.leadPenaltyRupees} to the Team Lead (not escalated)` : plan?.escalatedAt ? " · escalated by the Team Lead" : ""}`
        : kind === "DUE" ? "No fine yet" : "No fine",
    });
  }
  out.sort((a, b) => b.date.localeCompare(a.date) || a.employee.localeCompare(b.employee));
  return out;
}

export type PlanApprovalRow = {
  date: string; planId: string; employeeId: string; employee: string; department: string | null; approvers: string; approverIds: string[];
  submittedAt: Date; pendingMinutes: number; lines: number; remindedAt: Date | null;
};

/** Morning plans sent by the person but not approved by their Senior / Team Lead yet. */
export async function pendingPlanApprovals(ctx: Viewer, scope: "ALL" | string[], f: ExceptionFilters): Promise<PlanApprovalRow[]> {
  const { rows: emps, leads, leadNames } = await people(ctx, scope, f);
  if (!emps.length) return [];
  const empBy = new Map(emps.map((e) => [e.id, e]));
  const plans = await prisma.dailyPlan.findMany({
    where: { employeeId: { in: emps.map((e) => e.id) }, planDate: { gte: dateOnly(f.from), lte: dateOnly(f.to) }, planSubmittedAt: { not: null }, approvedAt: null },
    select: { id: true, employeeId: true, planDate: true, planSubmittedAt: true, approvalRemindedAt: true, _count: { select: { items: true } } },
  });
  const now = Date.now();
  return plans
    .map((p) => {
      const e = empBy.get(p.employeeId)!;
      const approverIds = leads.get(e.id) ?? [];
      return {
        date: toIsoDate(p.planDate), planId: p.id, employeeId: e.id, employee: nameOf(e), department: e.department?.name ?? null,
        approvers: approverIds.map((l) => leadNames.get(l)).filter(Boolean).join(", ") || "Owner / Admin (no Reports to)",
        approverIds, submittedAt: p.planSubmittedAt!, pendingMinutes: Math.max(0, Math.round((now - p.planSubmittedAt!.getTime()) / 60_000)),
        lines: p._count.items, remindedAt: p.approvalRemindedAt,
      };
    })
    .filter((r) => !f.approvers.length || r.approverIds.some((a) => f.approvers.includes(a)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.pendingMinutes - a.pendingMinutes);
}

/** "2 d 3 h" / "3 h 20 min" / "45 min". */
export function pendingFor(minutes: number): string {
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  return `${m} min`;
}

/** Filter choices for the page: teams, people and approvers in the viewer's scope. */
export async function exceptionFilterOptions(ctx: AppContext, scope: "ALL" | string[]) {
  const subjects = await ruleSubjects(ctx.organization.id);
  const ids = [...subjects.values()].filter((s) => s.plans && (scope === "ALL" || scope.includes(s.employeeId))).map((s) => s.employeeId);
  const [emps, departments] = await Promise.all([
    prisma.employee.findMany({ where: { id: { in: ids } }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }], select: { id: true, firstName: true, lastName: true } }),
    prisma.department.findMany({ where: { organizationId: ctx.organization.id, forStaff: true }, orderBy: [{ code: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
  ]);
  const leads = await leadsOf(ids);
  const leadIds = [...new Set([...leads.values()].flat())];
  const approvers = await prisma.employee.findMany({ where: { id: { in: leadIds } }, orderBy: { firstName: "asc" }, select: { id: true, firstName: true, lastName: true } });
  return {
    employees: emps.map((e) => ({ value: e.id, label: nameOf(e) })),
    departments: departments.map((d) => ({ value: d.id, label: d.name })),
    approvers: approvers.map((e) => ({ value: e.id, label: nameOf(e) })),
  };
}

/** Default period: the last 7 days up to today. */
export function defaultPeriod(tz: string) {
  const today = todayDateOnly(tz);
  return { from: toIsoDate(addDays(today, -7)), to: toIsoDate(today) };
}

const teamOf = (id: string, p: Awaited<ReturnType<typeof people>>) => (p.leads.get(id) ?? []).map((l) => p.leadNames.get(l)).filter(Boolean).join(", ") || null;
const withLead = (p: Awaited<ReturnType<typeof people>>, f: ExceptionFilters) => (f.approvers.length ? p.rows.filter((e) => (p.leads.get(e.id) ?? []).some((l) => f.approvers.includes(l))) : p.rows);

/** Morning plan (10:00) and 2 pm progress update sent late or not at all, by people at work that day (tracker S.No. 208). */
export async function planCheckExceptions(ctx: Viewer, scope: "ALL" | string[], f: ExceptionFilters) {
  const p = await people(ctx, scope, f);
  const by = new Map(withLead(p, f).map((e) => [e.id, e]));
  if (!by.size) return [];
  const rows = await missedChecks(ctx.organization.id, ctx.organization.timezone, [...by.keys()], f.from, f.to);
  return rows.map((r) => ({ ...r, department: by.get(r.employeeId)?.department?.name ?? null, teamLeader: teamOf(r.employeeId, p) }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

export type PendingReasonRow = {
  key: string; date: string; employeeId: string; employee: string; teamLeader: string | null; department: string | null;
  task: string; reason: string; status: "PENDING" | "CARRIED_FORWARD"; pendingWith: string | null; clients: string[]; taskId: string | null; notDue: boolean;
};

/**
 * Work left pending or carried forward in filed EOD reports, with the reason given (tracker S.No. 209). The same work
 * for many clients with the same reason is one row that names the clients.
 */
export async function pendingReasons(ctx: Viewer, scope: "ALL" | string[], f: ExceptionFilters): Promise<PendingReasonRow[]> {
  const p = await people(ctx, scope, f);
  const by = new Map(withLead(p, f).map((e) => [e.id, e]));
  if (!by.size) return [];
  const items = await prisma.dailyPlanItem.findMany({
    where: { status: { in: ["PENDING", "CARRIED_FORWARD"] }, plan: { employeeId: { in: [...by.keys()] }, planDate: { gte: dateOnly(f.from), lte: dateOnly(f.to) }, eodSubmittedAt: { not: null } } },
    orderBy: [{ plan: { planDate: "desc" } }, { sortOrder: "asc" }], take: 50_000,
    select: { task: true, reason: true, status: true, pendingWith: true, clientName: true, taskId: true, plan: { select: { planDate: true, employeeId: true } } },
  });
  const out = new Map<string, PendingReasonRow>();
  for (const i of items) {
    const e = by.get(i.plan.employeeId)!;
    const date = toIsoDate(i.plan.planDate);
    const reason = i.reason?.trim() ?? "";
    const key = [date, e.id, i.task, reason, i.status, i.pendingWith].join("|");
    const row = out.get(key);
    if (row) {
      if (i.clientName && !row.clients.includes(i.clientName)) row.clients.push(i.clientName);
      row.taskId = null;
    } else {
      out.set(key, { key, date, employeeId: e.id, employee: nameOf(e), teamLeader: teamOf(e.id, p), department: e.department?.name ?? null, task: i.task, reason, status: i.status as PendingReasonRow["status"], pendingWith: i.pendingWith, clients: i.clientName ? [i.clientName] : [], taskId: i.taskId, notDue: reason.startsWith("Not due yet") });
    }
  }
  return [...out.values()].sort((a, b) => b.date.localeCompare(a.date) || a.employee.localeCompare(b.employee));
}

export type LocationExceptionRow = {
  date: string; employeeId: string; employee: string; department: string | null; what: string; place: string | null; at: Date | null;
  distanceM: number | null; latitude: number | null; longitude: number | null;
};

/**
 * Attendance marked outside the range of the place chosen (geofence, tracker S.No. 176): mark-in / mark-out
 * and client check-in / check-out flagged OUT. Only possible when the firm lets it through (Settings:
 * "Flag only"), or for marks made before the range was set to block.
 */
export async function locationExceptions(ctx: Viewer, scope: "ALL" | string[], f: ExceptionFilters): Promise<LocationExceptionRow[]> {
  const org = ctx.organization.id;
  const range = { gte: dateOnly(f.from), lte: dateOnly(f.to) };
  const empWhere = {
    organizationId: org,
    ...(scope === "ALL" ? {} : { id: { in: scope } }),
    ...(f.employees.length ? { AND: [{ id: { in: f.employees } }] } : {}),
    ...(f.departments.length ? { departmentId: { in: f.departments } } : {}),
  };
  const [records, visits] = await Promise.all([
    prisma.attendanceRecord.findMany({
      where: { organizationId: org, attendanceDate: range, OR: [{ timeInFence: { in: ["OUT", "PASS"] } }, { timeOutFence: { in: ["OUT", "PASS"] } }], employee: empWhere },
      select: { attendanceDate: true, timeIn: true, timeOut: true, timeInFence: true, timeOutFence: true, timeInDistanceM: true, timeOutDistanceM: true, timeInPlaceName: true, timeOutPlaceName: true, timeInLatitude: true, timeInLongitude: true, timeOutLatitude: true, timeOutLongitude: true, employee: { select: { id: true, firstName: true, lastName: true, department: { select: { name: true } } } } },
    }),
    prisma.clientVisit.findMany({
      where: { organizationId: org, visitDate: range, OR: [{ startFence: { in: ["OUT", "PASS"] } }, { endFence: { in: ["OUT", "PASS"] } }], employee: empWhere },
      select: { visitDate: true, placeName: true, startedAt: true, endedAt: true, startFence: true, endFence: true, startDistanceM: true, endDistanceM: true, startLatitude: true, startLongitude: true, endLatitude: true, endLongitude: true, employee: { select: { id: true, firstName: true, lastName: true, department: { select: { name: true } } } } },
    }),
  ]);
  const num = (d: { toString(): string } | null) => (d == null ? null : Number(d.toString()));
  const out: LocationExceptionRow[] = [];
  for (const r of records) {
    const base = { date: toIsoDate(r.attendanceDate), employeeId: r.employee.id, employee: nameOf(r.employee), department: r.employee.department?.name ?? null };
    if (r.timeInFence === "OUT" || r.timeInFence === "PASS") out.push({ ...base, what: r.timeInFence === "PASS" ? "Mark in (allowed once by admin)" : "Mark in", place: r.timeInPlaceName, at: r.timeIn, distanceM: r.timeInDistanceM, latitude: num(r.timeInLatitude), longitude: num(r.timeInLongitude) });
    if (r.timeOutFence === "OUT" || r.timeOutFence === "PASS") out.push({ ...base, what: r.timeOutFence === "PASS" ? "Mark out (allowed once by admin)" : "Mark out", place: r.timeOutPlaceName, at: r.timeOut, distanceM: r.timeOutDistanceM, latitude: num(r.timeOutLatitude), longitude: num(r.timeOutLongitude) });
  }
  for (const v of visits) {
    const base = { date: toIsoDate(v.visitDate), employeeId: v.employee.id, employee: nameOf(v.employee), department: v.employee.department?.name ?? null, place: v.placeName };
    if (v.startFence === "OUT" || v.startFence === "PASS") out.push({ ...base, what: v.startFence === "PASS" ? "Client check-in (allowed once by admin)" : "Client check-in", at: v.startedAt, distanceM: v.startDistanceM, latitude: num(v.startLatitude), longitude: num(v.startLongitude) });
    if (v.endFence === "OUT" || v.endFence === "PASS") out.push({ ...base, what: v.endFence === "PASS" ? "Client check-out (allowed once by admin)" : "Client check-out", at: v.endedAt, distanceM: v.endDistanceM, latitude: num(v.endLatitude), longitude: num(v.endLongitude) });
  }
  out.sort((a, b) => b.date.localeCompare(a.date) || a.employee.localeCompare(b.employee));
  return out;
}

export function parseExceptionFilters(sp: Record<string, string | string[] | undefined>, tz: string, isUuid: (s: string) => boolean, listParam: (v: string | string[] | undefined, valid: (s: string) => boolean) => string[]): ExceptionFilters {
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const d = defaultPeriod(tz);
  const from = typeof sp.from === "string" && ISO.test(sp.from) ? sp.from : d.from;
  const to = typeof sp.to === "string" && ISO.test(sp.to) ? sp.to : d.to;
  return {
    from: from <= to ? from : to, to: from <= to ? to : from,
    departments: listParam(sp.team, isUuid), employees: listParam(sp.employee, isUuid), approvers: listParam(sp.approver, isUuid),
  };
}
