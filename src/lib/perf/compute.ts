import "server-only";
import { prisma } from "@/lib/db";
import { dateOnly, isoDateInTz, minutesOfDayInTz, hhmmToMinutes } from "@/lib/dates";
import { getPolicy } from "@/lib/services/office-rules";
import { AI_REPORTING_EMAILS } from "@/lib/permissions";
import { finesForMonth } from "@/lib/services/daily-plans";
import { DIM_COLORS, type ChartWidget, type Detail, type Kpi, type Status } from "./types";
import { daysBetween, dayMonth, eachDay, monthYear, shiftIso, weekday, type Period, type Range } from "./period";
import type { Filters } from "./filters";

// Daily Performance Report (/new/dashboard) — every KPI and chart of the client's analysis plan
// ("SS Dimri Analytics Framework", sheet Analysis, rows 1.1 to 4.7), computed from the live ERP database.
// Each widget is its own async function: the page streams them one by one, so a slow one never holds
// up the others. The table loaders behind them are shared within one page load (keyed by `rid`), so
// twenty widgets reading the timesheets cause one query, and a reload always reads afresh.

/**
 * One page load. `f` = the dimension filters of /new/dashboard2 (none on /new/dashboard: every figure
 * is then exactly as before). `base` = the page load a sparkline point belongs to: the loaders that do
 * not depend on the period (tasks, engagements, pending work, policy) are read once for all points.
 */
export type Scope = { orgId: string; tz: string; firm: string; period: Period; rid: string; f?: Filters; base?: string };

// ---------------------------------------------------------------- shared loaders (one query per page load)

const memo = new Map<string, { at: number; p: Promise<unknown> }>();
function once<T>(s: Scope, name: string, fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  if (memo.size > 400) for (const [k, v] of memo) if (now - v.at > 5 * 60_000) memo.delete(k);
  const key = `${s.rid}|${s.orgId}|${name}`;
  const hit = memo.get(key);
  if (hit) return hit.p as Promise<T>;
  const p = fn();
  memo.set(key, { at: now, p });
  p.catch(() => memo.delete(key));
  return p;
}
/** As `once`, shared by every sparkline point of one page load (for loaders that ignore the period). */
const onceBase = <T,>(s: Scope, name: string, fn: () => Promise<T>): Promise<T> => once({ ...s, rid: s.base ?? s.rid }, name, fn);

/** The people the Staff / Department filter keeps (null = everyone). */
const filterStaffIds = (s: Scope) => onceBase(s, "fstaff", async (): Promise<Set<string> | null> => {
  if (!s.f?.staff && !s.f?.dept) return null;
  const rows = await prisma.employee.findMany({ where: { organizationId: s.orgId, ...(s.f.staff ? { id: s.f.staff } : {}), ...(s.f.dept ? { departmentId: s.f.dept } : {}) }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
});
/** The client the Client filter keeps, by name too (tracker lines carry only the name). */
const filterClient = (s: Scope) => onceBase(s, "fclient", async () => {
  if (!s.f?.client) return null;
  const c = await prisma.client.findFirst({ where: { id: s.f.client, organizationId: s.orgId }, select: { id: true, tradeName: true } });
  return c ? { id: c.id, name: c.tradeName.trim().toLowerCase() } : { id: s.f.client, name: "\u0000" };
});

const D = (iso: string) => dateOnly(iso);
const endOf = (iso: string) => new Date(dateOnly(iso).getTime() + 86_400_000 - 1);
const inRange = (iso: string, r: Range) => iso >= r.from && iso <= r.to;
/** The whole window the widgets look at: the comparison period up to the end of the period. */
const wide = (s: Scope): Range => ({ from: s.period.prev.from < s.period.cur.from ? s.period.prev.from : s.period.cur.from, to: s.period.cur.to });

const policyOf = (s: Scope) => onceBase(s, "policy", async () => {
  const [p, org] = await Promise.all([getPolicy(s.orgId), prisma.organization.findUniqueOrThrow({ where: { id: s.orgId }, select: { timesheetPenaltyRupees: true } })]);
  return { ...p.row, timesheetPenaltyRupees: org.timesheetPenaltyRupees };
});

const holidaysOf = (s: Scope) => once(s, "holidays", async () => {
  const from = shiftIso(s.period.cur.to, -220);
  const rows = await prisma.holiday.findMany({ where: { organizationId: s.orgId, holidayDate: { gte: D(from), lte: D(s.period.cur.to) } }, select: { holidayDate: true } });
  return new Set(rows.map((h) => h.holidayDate.toISOString().slice(0, 10)));
});
const offDay = (iso: string, h: ReadonlySet<string>) => weekday(iso) === 0 || h.has(iso);

type Staff = { id: string; name: string; full: string; joined: string | null; exit: string | null; department: string; designation: string };
/** Approved staff (active, on probation, or who left after the window started). */
const staffOf = (s: Scope) => once(s, "staff", async () => {
  const w = wide(s);
  const rows = await prisma.employee.findMany({
    // The demo login's own staff record is a login for showing the system, not a member of staff.
    where: { organizationId: s.orgId, approvalStatus: "APPROVED", NOT: { membership: { user: { email: { in: [...AI_REPORTING_EMAILS] } } } }, OR: [{ employmentStatus: { in: ["ACTIVE", "PROBATION"] } }, { employmentStatus: "EXITED", exitDate: { gte: D(w.from) } }], ...(s.f?.staff ? { id: s.f.staff } : {}), ...(s.f?.dept ? { departmentId: s.f.dept } : {}) },
    select: { id: true, firstName: true, lastName: true, dateOfJoining: true, exitDate: true, department: { select: { name: true } }, designation: { select: { name: true } } },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
  });
  const firstCount = new Map<string, number>();
  for (const r of rows) firstCount.set(r.firstName.trim().toLowerCase(), (firstCount.get(r.firstName.trim().toLowerCase()) ?? 0) + 1);
  return rows.map((r): Staff => {
    const first = r.firstName.trim();
    const dup = (firstCount.get(first.toLowerCase()) ?? 0) > 1 && r.lastName;
    return {
      id: r.id, name: dup ? `${first} ${r.lastName!.trim()[0]}.` : first, full: `${first} ${r.lastName ?? ""}`.trim(),
      joined: r.dateOfJoining?.toISOString().slice(0, 10) ?? null, exit: r.exitDate?.toISOString().slice(0, 10) ?? null,
      department: r.department?.name ?? "—", designation: r.designation?.name ?? "—",
    };
  });
});
const staffMap = async (s: Scope) => new Map((await staffOf(s)).map((e) => [e.id, e]));

/** Approved leave touching the window, by employee: day → 1 (full) or 0.5 (half). */
const leaveOf = (s: Scope) => once(s, "leave", async () => {
  const w = { from: shiftIso(s.period.cur.to, -45) < wide(s).from ? shiftIso(s.period.cur.to, -45) : wide(s).from, to: s.period.cur.to };
  const rows = await prisma.leaveRequest.findMany({
    where: { organizationId: s.orgId, status: "APPROVED", fromDate: { lte: D(w.to) }, toDate: { gte: D(w.from) } },
    select: { employeeId: true, fromDate: true, toDate: true, isHalfDay: true },
  });
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = out.get(r.employeeId) ?? out.set(r.employeeId, new Map()).get(r.employeeId)!;
    for (const d of eachDay({ from: r.fromDate.toISOString().slice(0, 10), to: r.toDate.toISOString().slice(0, 10) })) m.set(d, Math.max(m.get(d) ?? 0, r.isHalfDay ? 0.5 : 1));
  }
  return out;
});

type Ts = { employeeId: string; day: string; minutes: number; clientId: string | null; client: string | null; taskId: string | null; workType: string; service: string; createdDay: string; text: string };
/** Timesheet rows (drafts left out) for a range. */
const timesheetsIn = (s: Scope, r: Range) => once(s, `ts:${r.from}:${r.to}`, async () => {
  const rows = await prisma.timesheetEntry.findMany({
    where: { organizationId: s.orgId, workDate: { gte: D(r.from), lte: D(r.to) }, status: { not: "DRAFT" }, ...(s.f?.staff ? { employeeId: s.f.staff } : {}), ...(s.f?.dept ? { employee: { departmentId: s.f.dept } } : {}), ...(s.f?.client ? { clientId: s.f.client } : {}) },
    select: {
      employeeId: true, workDate: true, approxMinutes: true, clientId: true, clientNameText: true, taskId: true, typeOfWork: true, workDetails: true, createdAt: true,
      client: { select: { tradeName: true } }, workType: { select: { name: true } },
      clientService: { select: { service: { select: { name: true } } } },
      task: { select: { clientService: { select: { service: { select: { name: true } } } } } },
    },
  });
  const out = rows.map((e): Ts => {
    const typed = e.typeOfWork?.trim() ?? "";
    // The to-do timer and task timer write their own label, not a type of work.
    const workType = e.workType?.name?.trim() || (!typed || /^(to-?do timer|task)$/i.test(typed) ? "To-do list (no type given)" : typed);
    const linked = e.clientService?.service.name ?? e.task?.clientService?.service.name ?? null;
    const typedClient = e.clientNameText?.trim() ?? "";
    // "Office / Other", "Internal" and the like typed as a client name are internal work.
    const client = e.client?.tradeName?.trim() || (typedClient && !INTERNAL.test(typedClient) ? typedClient : null);
    return {
      employeeId: e.employeeId, day: e.workDate.toISOString().slice(0, 10), minutes: Math.max(0, e.approxMinutes ?? 0),
      clientId: e.clientId, client, taskId: e.taskId, workType, service: serviceGroup(linked ?? `${workType} ${e.workDetails ?? ""}`),
      createdDay: isoDateInTz(e.createdAt, s.tz), text: e.workDetails ?? "",
    };
  });
  const work = s.f?.work?.toLowerCase();
  return s.f?.service || work ? out.filter((e) => (!s.f!.service || e.service === s.f!.service) && (!work || e.workType.toLowerCase() === work)) : out;
});
const tsWide = (s: Scope) => timesheetsIn(s, wide(s));

const INTERNAL = /^(office|internal|other|others|office\s*[/&,-]\s*others?|self|own|n\.?a\.?|none|nil|-+|admin|general)$/i;

/** Service group of a linked service name, or (when none is linked) of the type of work and its description. */
export function serviceGroup(text: string): string {
  const t = ` ${text.toLowerCase()} `;
  if (/gstr|\bgst\b|\b3b\b|e-?way|cmp-?08/.test(t)) return "GST";
  if (/\btds\b|\btcs\b|24q|26q|27q/.test(t)) return "TDS / TCS";
  if (/income tax|\bitr\b|advance tax|26as|\bais\b|tax consultancy|tax audit/.test(t)) return "Income Tax";
  if (/audit/.test(t)) return "Audit";
  if (/\broc\b|\bmca\b|aoc-?4|mgt-?7|dir-?3/.test(t)) return "ROC / MCA";
  if (/payroll|salary|\besi\b|\bepf\b|\bpf\b/.test(t)) return "Payroll (ESI/EPF)";
  if (/msme|udyam/.test(t)) return "MSME";
  if (/\bdsc\b|digital signature|\bpan\b|\btan\b/.test(t)) return "DSC / PAN / TAN";
  if (/posting|reconcil|\breco\b|ledger|entry|entries|books|accounts?\b|accounting|bank|purchase|sale|expense|journal|tally|voucher|invoice|\bpnl\b|p&l|balance|stock|depreciation|debtor|creditor|bookkeeping|cheque|\bchq\b|loan|capital|opening/.test(t)) return "Accounts";
  return "Others";
}

type Att = { employeeId: string; day: string; status: string; timeIn: Date | null; timeOut: Date | null; auto: boolean; scheduledStart: string | null };
const attendanceIn = (s: Scope, r: Range) => once(s, `att:${r.from}:${r.to}`, async () => {
  const rows = await prisma.attendanceRecord.findMany({
    where: { organizationId: s.orgId, attendanceDate: { gte: D(r.from), lte: D(r.to) } },
    select: { employeeId: true, attendanceDate: true, status: true, timeIn: true, timeOut: true, autoAbsentAt: true, scheduledStart: true },
  });
  return rows.map((a): Att => ({ employeeId: a.employeeId, day: a.attendanceDate.toISOString().slice(0, 10), status: a.status, timeIn: a.timeIn, timeOut: a.timeOut, auto: !!a.autoAbsentAt, scheduledStart: a.scheduledStart }));
});

type Plan = { employeeId: string; day: string; planned: boolean; eod: boolean };
const plansIn = (s: Scope, r: Range) => once(s, `plans:${r.from}:${r.to}`, async () => {
  const rows = await prisma.dailyPlan.findMany({ where: { organizationId: s.orgId, planDate: { gte: D(r.from), lte: D(r.to) } }, select: { employeeId: true, planDate: true, planSubmittedAt: true, eodSubmittedAt: true } });
  return rows.map((p): Plan => ({ employeeId: p.employeeId, day: p.planDate.toISOString().slice(0, 10), planned: !!p.planSubmittedAt, eod: !!p.eodSubmittedAt }));
});

type TaskRow = {
  id: string; title: string; client: string; status: string; created: string; createdAt: Date; due: string | null; done: string | null; doneAt: Date | null;
  maker: string | null; checker: string | null; owners: { id: string; given: string }[]; makerStatus: string; checkerStatus: string; observation: string; updatedAt: Date; priority: string;
};
/** Every task of the firm (a few hundred) with its people. Cancelled tasks are left out of every figure. */
const tasksOf = (s: Scope) => onceBase(s, "tasks", async () => {
  const [ids, rows] = await Promise.all([filterStaffIds(s), prisma.task.findMany({
    where: { organizationId: s.orgId, status: { not: "CANCELLED" } },
    select: {
      id: true, title: true, status: true, createdAt: true, dueAt: true, completedAt: true, makerEmployeeId: true, checkerEmployeeId: true, reviewerEmployeeId: true,
      makerStatus: true, checkerStatus: true, clientObservationStatus: true, updatedAt: true, client: { select: { tradeName: true } },
      assignments: { where: { removedAt: null }, select: { employeeId: true, assignedAt: true } },
      clientId: true, priority: true, clientService: { select: { service: { select: { name: true } } } },
    },
  })]);
  // Filters: a task belongs to its maker, assignees and checker; to its client; to the service group of its linked service (else of its title).
  const kept = rows.filter((t) => (!ids || [t.makerEmployeeId, t.checkerEmployeeId, t.reviewerEmployeeId, ...t.assignments.map((a) => a.employeeId)].some((x) => x && ids.has(x)))
    && (!s.f?.client || t.clientId === s.f.client)
    && (!s.f?.service || serviceGroup(t.clientService?.service.name ?? t.title) === s.f.service));
  return kept.map((t): TaskRow => {
    const created = isoDateInTz(t.createdAt, s.tz);
    const owners = new Map<string, string>();
    if (t.makerEmployeeId) owners.set(t.makerEmployeeId, created);
    for (const a of t.assignments) if (!owners.has(a.employeeId)) owners.set(a.employeeId, isoDateInTz(a.assignedAt, s.tz));
    const done = t.status === "COMPLETED" ? (t.completedAt ?? t.updatedAt) : null;
    return {
      id: t.id, title: t.title, client: t.client?.tradeName ?? "Internal", status: t.status, created, createdAt: t.createdAt,
      due: t.dueAt ? isoDateInTz(t.dueAt, s.tz) : null, done: done ? isoDateInTz(done, s.tz) : null, doneAt: done,
      maker: t.makerEmployeeId, checker: t.checkerEmployeeId ?? t.reviewerEmployeeId, owners: [...owners].map(([id, given]) => ({ id, given })),
      makerStatus: t.makerStatus, checkerStatus: t.checkerStatus, observation: t.clientObservationStatus, updatedAt: t.updatedAt, priority: t.priority,
    };
  });
});
/** Open at the end of `day`: given by then and not completed by then. */
const openAt = (t: TaskRow, day: string) => t.created <= day && (!t.done || t.done > day);
const overdueAt = (t: TaskRow, day: string) => openAt(t, day) && !!t.due && t.due < day;

// ---------------------------------------------------------------- formatting and status

const round = (n: number, d = 0) => { const f = 10 ** d; return Math.round(n * f) / f; };
const hrs = (minutes: number) => (minutes / 60 >= 10 ? round(minutes / 60) : round(minutes / 60, 1));
const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);
const p0 = (n: number | null) => (n == null ? "—" : `${Math.round(n)}%`);
const num = (n: number) => n.toLocaleString("en-IN");
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

type Unit = "pts" | "n" | "hrs" | "days" | "inr";
function delta(cur: number | null, prev: number | null, unit: Unit, better: "up" | "down" | "none", prevText: string): Kpi["delta"] {
  if (cur == null || prev == null) return prev == null ? null : { text: "—", dir: "flat", good: null, prev: prevText };
  const raw = unit === "hrs" ? round(cur - prev, 1) : unit === "pts" || unit === "days" ? Math.round(cur - prev) : Math.round(cur - prev);
  const abs = Math.abs(raw);
  if (abs === 0) return { text: "No change", dir: "flat", good: null, prev: prevText };
  const text = unit === "pts" ? `${abs} ${abs === 1 ? "pt" : "pts"}` : unit === "hrs" ? `${abs} hrs` : unit === "days" ? `${abs} ${abs === 1 ? "day" : "days"}` : unit === "inr" ? inr(abs) : num(abs);
  const dir = raw > 0 ? "up" : "down";
  return { text, dir, good: better === "none" ? null : (better === "up") === (dir === "up"), prev: prevText };
}
/** Higher is better: GOOD at or above `good`, WATCH at or above `watch`. */
const hi = (v: number | null, good: number, watch: number): Status => (v == null ? "TREND" : v >= good ? "GOOD" : v >= watch ? "WATCH" : "BAD");
/** Lower is better: GOOD at or below `good`, WATCH at or below `watch`. */
const lo = (v: number | null, good: number, watch: number): Status => (v == null ? "TREND" : v <= good ? "GOOD" : v <= watch ? "WATCH" : "BAD");
/** A dimension's status: the average of its KPI statuses (TREND ignored). */
export function dimensionStatus(statuses: Status[]): Status {
  const sc = statuses.filter((x) => x !== "TREND").map((x) => (x === "GOOD" ? 0 : x === "WATCH" ? 1 : 2));
  if (!sc.length) return "TREND";
  const avg = sc.reduce<number>((a, b) => a + b, 0) / sc.length;
  return avg >= 1.5 ? "BAD" : avg >= 0.5 ? "WATCH" : "GOOD";
}
const vs = (s: Scope) => s.period.prevShort;
const legend = (s: Scope, color: string) => ({ cur: s.period.label === "Custom" ? "Period" : s.period.label, prev: vs(s), color });
const ageBucket = (days: number, edges: [number, number]) => (days <= edges[0] ? 0 : days <= edges[1] ? 1 : 2);

// ================================================================ 1. Resource Utilisation

type Util = { id: string; name: string; full: string; available: number; recorded: number; util: number | null };
/** 1.1 / 1.3 — available minutes (working days × 9 h, holidays and approved leave removed) and recorded minutes per person. */
const utilisationIn = (s: Scope, r: Range) => once(s, `util:${r.from}:${r.to}`, async () => {
  const [staff, holidays, leave, ts, policy] = await Promise.all([staffOf(s), holidaysOf(s), leaveOf(s), tsWide(s), policyOf(s)]);
  const dayMin = policy.requiredMinutes || 540;
  const rec = new Map<string, number>();
  for (const e of ts) if (inRange(e.day, r)) rec.set(e.employeeId, (rec.get(e.employeeId) ?? 0) + e.minutes);
  const days = eachDay(r).filter((d) => !offDay(d, holidays));
  return staff.map((e): Util => {
    let available = 0;
    for (const d of days) {
      if ((e.joined && d < e.joined) || (e.exit && d > e.exit)) continue;
      available += dayMin * (1 - (leave.get(e.id)?.get(d) ?? 0));
    }
    const recorded = rec.get(e.id) ?? 0;
    return { id: e.id, name: e.name, full: e.full, available, recorded, util: available > 0 ? (recorded / available) * 100 : null };
  });
});
const totalsOf = (rows: Util[]) => {
  const available = rows.reduce((a, r) => a + r.available, 0);
  const recorded = rows.reduce((a, r) => a + r.recorded, 0);
  return { available, recorded, util: pct(recorded, available) };
};
const workingDays = async (s: Scope, r: Range) => { const h = await holidaysOf(s); return eachDay(r).filter((d) => !offDay(d, h)).length; };
const utilDetail = (rows: Util[], title: string): Detail => ({
  title, note: "Available = working days × 9 hours, less holidays and approved leave. Recorded = hours booked in timesheets.",
  columns: ["Employee", "Available hrs", "Recorded hrs", "Utilisation"],
  rows: [...rows].sort((a, b) => (a.util ?? -1) - (b.util ?? -1)).map((r) => [r.full, hrs(r.available), hrs(r.recorded), p0(r.util)]),
});

export async function kpiUtilisation(s: Scope): Promise<Kpi> {
  const [cur, prev] = await Promise.all([utilisationIn(s, s.period.cur), utilisationIn(s, s.period.prev)]);
  const c = totalsOf(cur);
  const p = totalsOf(prev);
  const v = c.util == null ? null : Math.round(c.util);
  return {
    key: "util", label: "Overall Utilisation Rate", value: p0(c.util), sub: c.available ? `${num(hrs(c.recorded))} of ${num(hrs(c.available))} hrs` : "no working day",
    status: c.util == null ? "TREND" : c.util > 110 ? "BAD" : c.util > 100 ? "WATCH" : hi(c.util, 80, 60),
    delta: delta(v, p.util == null ? null : Math.round(p.util), "pts", "up", `${vs(s)} (${p0(p.util)})`),
    detail: utilDetail(cur, "Utilisation by employee"),
  };
}

const gapOf = (rows: Util[]) => {
  const pool = rows.filter((r) => r.available > 0);
  if (pool.length < 2) return null;
  const sorted = [...pool].sort((a, b) => b.recorded - a.recorded);
  return { gap: hrs(sorted[0].recorded - sorted[sorted.length - 1].recorded), busiest: sorted[0], least: sorted[sorted.length - 1] };
};
export async function kpiWorkloadGap(s: Scope): Promise<Kpi> {
  const [cur, prev, days] = await Promise.all([utilisationIn(s, s.period.cur), utilisationIn(s, s.period.prev), workingDays(s, s.period.cur)]);
  const c = gapOf(cur);
  const p = gapOf(prev);
  const perDay = c && days ? c.gap / days : null;
  return {
    key: "gap", label: "Workload Gap", value: c ? `${num(c.gap)} hrs` : "—", sub: c ? `${c.busiest.name} vs ${c.least.name}` : "busiest vs least",
    status: lo(perDay, 2, 4),
    delta: delta(c?.gap ?? null, p?.gap ?? null, "hrs", "down", `${vs(s)} (${p ? `${num(p.gap)} hrs` : "—"})`),
    detail: { title: "Hours booked per employee", note: "Workload gap = hours of the busiest employee − hours of the least busy (staff with available hours).", columns: ["Employee", "Hours booked", "Available hrs"], rows: [...cur].filter((r) => r.available > 0).sort((a, b) => b.recorded - a.recorded).map((r) => [r.full, hrs(r.recorded), hrs(r.available)]) },
  };
}

const band = (rows: Util[], test: (u: number) => boolean) => rows.filter((r) => r.util != null && test(r.util));
export async function kpiUnder(s: Scope): Promise<Kpi> {
  const [cur, prev] = await Promise.all([utilisationIn(s, s.period.cur), utilisationIn(s, s.period.prev)]);
  const pool = cur.filter((r) => r.util != null).length;
  const c = band(cur, (u) => u < 60);
  const p = band(prev, (u) => u < 60);
  const share = pct(c.length, pool);
  return {
    key: "under", label: "Underutilised Resources", value: num(c.length), sub: `of ${num(pool)} staff (${p0(share)})`,
    status: c.length === 0 ? "GOOD" : lo(share, 0, 20), delta: delta(c.length, p.length, "n", "down", `${vs(s)} (${p.length})`),
    detail: utilDetail(c, "Employees below 60% utilisation"),
  };
}
export async function kpiOver(s: Scope): Promise<Kpi> {
  const [cur, prev] = await Promise.all([utilisationIn(s, s.period.cur), utilisationIn(s, s.period.prev)]);
  const pool = cur.filter((r) => r.util != null).length;
  const c = band(cur, (u) => u > 100);
  const p = band(prev, (u) => u > 100);
  const share = pct(c.length, pool);
  return {
    key: "over", label: "Overloaded Resources", value: num(c.length), sub: `of ${num(pool)} staff (${p0(share)})`,
    status: c.length === 0 ? "GOOD" : lo(share, 0, 10), delta: delta(c.length, p.length, "n", "down", `${vs(s)} (${p.length})`),
    detail: utilDetail(c, "Employees above 100% utilisation (more than 9 hours a day)"),
  };
}

export async function chartHours(s: Scope): Promise<ChartWidget> {
  const [cur, prev] = await Promise.all([utilisationIn(s, s.period.cur), utilisationIn(s, s.period.prev)]);
  const rows = cur.filter((r) => r.available > 0 || r.recorded > 0);
  const pm = new Map(prev.map((r) => [r.id, r]));
  const c = DIM_COLORS["1"];
  return {
    title: "Available vs Recorded Hours", legend: legend(s, c.main),
    chart: rows.length ? { type: "columns", categories: rows.map((r) => r.name), series: [{ name: "Available", color: c.light, light: true, values: rows.map((r) => hrs(r.available)) }, { name: "Recorded", color: c.main, values: rows.map((r) => hrs(r.recorded)) }], ticks: rows.map((r) => hrs(pm.get(r.id)?.recorded ?? 0)), labels: 1, unit: "hrs" } : { type: "empty", text: "No working day in this period." },
    detail: utilDetail(cur, "Available vs recorded hours"),
  };
}
export async function chartUtilLimits(s: Scope): Promise<ChartWidget> {
  const [cur, prev] = await Promise.all([utilisationIn(s, s.period.cur), utilisationIn(s, s.period.prev)]);
  const rows = cur.filter((r) => r.util != null);
  const pm = new Map(prev.map((r) => [r.id, r]));
  const c = DIM_COLORS["1"];
  return {
    title: "Utilisation Rate vs Capacity Limits (%)", legend: legend(s, c.main),
    chart: rows.length ? { type: "columns", categories: rows.map((r) => r.name), series: [{ name: "Utilisation", color: c.main, values: rows.map((r) => Math.round(r.util!)) }], ticks: rows.map((r) => Math.round(pm.get(r.id)?.util ?? 0)), labels: 0, refLines: [{ value: 100, label: "100% max" }, { value: 60, label: "60% min" }], unit: "%" } : { type: "empty", text: "No working day in this period." },
    detail: utilDetail(cur, "Utilisation rate by employee"),
  };
}
export async function chartGauge(s: Scope): Promise<ChartWidget> {
  const cur = totalsOf(await utilisationIn(s, s.period.cur));
  return { title: "Overall Utilisation Rate", legend: { text: "60% min · 100% max" }, chart: { type: "gauge", value: cur.util == null ? null : Math.round(cur.util), limits: [60, 100] } };
}
export async function chartWorkload(s: Scope): Promise<ChartWidget> {
  const [cur, prev] = await Promise.all([utilisationIn(s, s.period.cur), utilisationIn(s, s.period.prev)]);
  const rows = [...cur].filter((r) => r.available > 0 || r.recorded > 0).sort((a, b) => b.recorded - a.recorded);
  const pm = new Map(prev.map((r) => [r.id, r]));
  const c = DIM_COLORS["1"];
  return {
    title: "Workload Distribution – Hours Booked", legend: legend(s, c.main),
    chart: rows.length ? { type: "columns", categories: rows.map((r) => r.name), series: [{ name: "Hours", color: c.main, values: rows.map((r) => hrs(r.recorded)) }], ticks: rows.map((r) => hrs(pm.get(r.id)?.recorded ?? 0)), labels: 0, unit: "hrs" } : { type: "empty", text: "No hours booked." },
  };
}
/** Employee × week (Monday to Sunday), the six weeks ending with the period. */
export async function chartWeeklyHeat(s: Scope): Promise<ChartWidget> {
  const end = s.period.cur.to;
  const mon = shiftIso(end, -((weekday(end) + 6) % 7));
  const weeks = Array.from({ length: 6 }, (_, i) => shiftIso(mon, (i - 5) * 7));
  const [ts, staff] = await Promise.all([timesheetsIn(s, { from: weeks[0], to: end }), staffOf(s)]);
  const by = new Map<string, number>();
  for (const e of ts) { const w = shiftIso(e.day, -((weekday(e.day) + 6) % 7)); by.set(`${e.employeeId}|${w}`, (by.get(`${e.employeeId}|${w}`) ?? 0) + e.minutes); }
  const rows = staff.filter((e) => weeks.some((w) => by.has(`${e.id}|${w}`)));
  return {
    title: "Weekly Workload Intensity (hours)", legend: { text: "Last 6 weeks" },
    chart: rows.length ? { type: "heat", rows: rows.map((e) => e.name), cols: weeks.map((w) => `w/c ${dayMonth(w)}`), values: rows.map((e) => weeks.map((w) => hrs(by.get(`${e.id}|${w}`) ?? 0))), unit: "hrs", mode: "scale" } : { type: "empty", text: "No hours booked in the last six weeks." },
  };
}

// ================================================================ 2. Employee Productivity

/** 2.1 — tasks given in a range (to each owner: the maker and the active assignees) and, of those, completed by its end. */
const givenIn = (tasks: TaskRow[], r: Range) => tasks.filter((t) => inRange(t.created, r));
const completedBy = (t: TaskRow, day: string) => !!t.done && t.done <= day;
export async function kpiCompletion(s: Scope): Promise<Kpi> {
  const tasks = await tasksOf(s);
  const c = givenIn(tasks, s.period.cur);
  const p = givenIn(tasks, s.period.prev);
  const cd = c.filter((t) => completedBy(t, s.period.cur.to)).length;
  const pd = p.filter((t) => completedBy(t, s.period.prev.to)).length;
  const rate = pct(cd, c.length);
  const prate = pct(pd, p.length);
  return {
    key: "completion", label: "Task Completion Rate", value: p0(rate), sub: c.length ? `${num(cd)} of ${num(c.length)} completed` : "no task given",
    status: hi(rate, 85, 60), delta: delta(rate == null ? null : Math.round(rate), prate == null ? null : Math.round(prate), "pts", "up", `${vs(s)} (${p0(prate)})`),
    detail: taskDetail(c, "Tasks given in the period", await staffMap(s)),
  };
}
function taskDetail(tasks: TaskRow[], title: string, staff: Map<string, Staff>, note?: string): Detail {
  return {
    title, note, columns: ["Task", "Client", "Maker", "Given", "Due", "Status", "Completed"],
    rows: tasks.slice(0, 300).map((t) => [t.title, t.client, t.maker ? staff.get(t.maker)?.full ?? "—" : "—", dayMonth(t.created), t.due ? dayMonth(t.due) : "—", t.status.replaceAll("_", " ").toLowerCase(), t.done ? dayMonth(t.done) : "—"]),
  };
}

const finishedIn = (tasks: TaskRow[], r: Range) => tasks.filter((t) => t.done && inRange(t.done, r) && t.due);
const onTime = (t: TaskRow) => !!t.done && !!t.due && t.done <= t.due;
export async function kpiOnTime(s: Scope): Promise<Kpi> {
  const tasks = await tasksOf(s);
  const c = finishedIn(tasks, s.period.cur);
  const p = finishedIn(tasks, s.period.prev);
  const rate = pct(c.filter(onTime).length, c.length);
  const prate = pct(p.filter(onTime).length, p.length);
  return {
    key: "ontime", label: "On-time Completion Rate", value: p0(rate), sub: c.length ? `of ${plural(c.length, "finished task")}` : "no task with a due date finished",
    status: hi(rate, 85, 60), delta: delta(rate == null ? null : Math.round(rate), prate == null ? null : Math.round(prate), "pts", "up", `${vs(s)} (${p0(prate)})`),
    detail: taskDetail(c, "Tasks finished in the period (with a due date)", await staffMap(s), "On time = completed on or before the due date. Tasks without a due date are left out."),
  };
}

/** 2.3 — hours booked on tasks ÷ number of tasks. */
const taskTime = (ts: Ts[], r: Range) => {
  const rows = ts.filter((e) => e.taskId && inRange(e.day, r));
  const tasks = new Set(rows.map((e) => e.taskId!));
  const minutes = rows.reduce((a, e) => a + e.minutes, 0);
  return { rows, tasks: tasks.size, minutes, avg: tasks.size ? minutes / 60 / tasks.size : null };
};
export async function kpiTaskTime(s: Scope): Promise<Kpi> {
  const ts = await tsWide(s);
  const c = taskTime(ts, s.period.cur);
  const p = taskTime(ts, s.period.prev);
  const a = c.avg == null ? null : round(c.avg, 1);
  const pa = p.avg == null ? null : round(p.avg, 1);
  return {
    key: "tasktime", label: "Avg Time per Task", value: a == null ? "—" : `${a} hrs`, sub: c.tasks ? `${plural(c.tasks, "task")} timed` : "no time booked on tasks",
    status: "TREND", delta: delta(a, pa, "hrs", "down", `${vs(s)} (${pa == null ? "—" : `${pa} hrs`})`),
    detail: { title: "Hours booked on tasks, by type of work", note: "Only timesheet entries linked to a task are counted.", columns: ["Type of work", "Tasks", "Hours", "Avg hrs / task"], rows: byWorkType(c.rows).map((g) => [g.name, g.tasks, round(g.minutes / 60, 1), round(g.minutes / 60 / g.tasks, 1)]) },
  };
}
const byWorkType = (rows: Ts[]) => {
  const g = new Map<string, { minutes: number; tasks: Set<string> }>();
  for (const e of rows) { const x = g.get(e.workType) ?? g.set(e.workType, { minutes: 0, tasks: new Set() }).get(e.workType)!; x.minutes += e.minutes; if (e.taskId) x.tasks.add(e.taskId); }
  return [...g].map(([name, x]) => ({ name, minutes: x.minutes, tasks: Math.max(1, x.tasks.size) })).sort((a, b) => b.minutes - a.minutes);
};

export async function kpiOverdue(s: Scope): Promise<Kpi> {
  const tasks = await tasksOf(s);
  const day = s.period.cur.to;
  const open = tasks.filter((t) => openAt(t, day));
  const over = open.filter((t) => overdueAt(t, day));
  const pOver = tasks.filter((t) => overdueAt(t, s.period.prev.to)).length;
  const rate = pct(over.length, open.length);
  return {
    key: "overdue", label: "Overdue Tasks", value: num(over.length), sub: `${p0(rate)} of open tasks`,
    status: over.length === 0 ? "GOOD" : lo(rate, 10, 25), delta: delta(over.length, pOver, "n", "down", `${vs(s)} (${pOver})`),
    detail: overdueDetail(over, day, await staffMap(s)),
  };
}
const overdueDetail = (over: TaskRow[], day: string, staff: Map<string, Staff>): Detail => ({
  title: "Open tasks past their due date", columns: ["Task", "Client", "Maker", "Due", "Days late", "Status"],
  rows: [...over].sort((a, b) => a.due!.localeCompare(b.due!)).map((t) => [t.title, t.client, t.maker ? staff.get(t.maker)?.full ?? "—" : "—", dayMonth(t.due!), daysBetween(t.due!, day), t.status.replaceAll("_", " ").toLowerCase()]),
});
export async function kpiOverdueRate(s: Scope): Promise<Kpi> {
  const tasks = await tasksOf(s);
  const rateAt = (day: string) => { const open = tasks.filter((t) => openAt(t, day)); return pct(open.filter((t) => overdueAt(t, day)).length, open.length); };
  const c = rateAt(s.period.cur.to);
  const p = rateAt(s.period.prev.to);
  return { key: "overduerate", label: "Overdue Rate", value: p0(c), sub: "overdue ÷ open tasks", status: lo(c, 10, 25), delta: delta(c == null ? null : Math.round(c), p == null ? null : Math.round(p), "pts", "down", `${vs(s)} (${p0(p)})`) };
}

type Card = { id: string; name: string; full: string; assigned: number; completed: number; done: number; onTime: number; finished: number; overdue: number; minutes: number; util: number | null };
/** 2.1 / 2.5 — per employee: tasks given and completed, on-time %, overdue, hours and utilisation. */
const scorecardIn = (s: Scope, r: Range) => once(s, `score:${r.from}:${r.to}`, async () => {
  const [tasks, util] = await Promise.all([tasksOf(s), utilisationIn(s, r)]);
  const out = new Map<string, Card>(util.map((u) => [u.id, { id: u.id, name: u.name, full: u.full, assigned: 0, completed: 0, done: 0, onTime: 0, finished: 0, overdue: 0, minutes: u.recorded, util: u.util }]));
  for (const t of tasks) for (const o of t.owners) {
    const c = out.get(o.id);
    if (!c) continue;
    if (inRange(o.given, r)) { c.assigned++; if (completedBy(t, r.to)) c.completed++; }
    if (t.done && inRange(t.done, r)) { c.done++; if (t.due) { c.finished++; if (onTime(t)) c.onTime++; } }
    if (overdueAt(t, r.to)) c.overdue++;
  }
  return [...out.values()];
});
export async function chartTasksAssigned(s: Scope): Promise<ChartWidget> {
  const [cur, prev] = await Promise.all([scorecardIn(s, s.period.cur), scorecardIn(s, s.period.prev)]);
  const pm = new Map(prev.map((c) => [c.id, c]));
  const rows = cur.filter((c) => c.assigned > 0 || (pm.get(c.id)?.assigned ?? 0) > 0);
  const c = DIM_COLORS["2"];
  return {
    title: "Tasks Assigned vs Completed", legend: legend(s, c.main),
    chart: rows.length ? { type: "columns", categories: rows.map((r) => r.name), series: [{ name: "Assigned", color: c.light, light: true, values: rows.map((r) => r.assigned) }, { name: "Completed", color: c.main, values: rows.map((r) => r.completed) }], ticks: rows.map((r) => pm.get(r.id)?.completed ?? 0), labels: 1 } : { type: "empty", text: "No task was given in this period." },
    detail: { title: "Tasks given and completed, by employee", note: "A task counts for its maker and for every person it is assigned to.", columns: ["Employee", "Assigned", "Completed", "Completion %"], rows: rows.map((r) => [r.full, r.assigned, r.completed, p0(pct(r.completed, r.assigned))]) },
  };
}
export async function chartOnTimeDonut(s: Scope): Promise<ChartWidget> {
  const tasks = await tasksOf(s);
  const c = finishedIn(tasks, s.period.cur);
  const p = finishedIn(tasks, s.period.prev);
  const on = c.filter(onTime).length;
  const rate = pct(on, c.length);
  const prate = pct(p.filter(onTime).length, p.length);
  const d = rate != null && prate != null ? Math.round(rate) - Math.round(prate) : null;
  const col = DIM_COLORS["2"];
  return {
    title: "On-time vs Late Completion", legend: { text: prate == null ? `${vs(s)}: none finished` : `vs ${vs(s)} ${p0(prate)}` },
    chart: c.length ? { type: "donut", percentCenter: true, center: p0(rate), centerSub: "on-time", slices: [{ label: "On-time", value: on, color: col.main, deltaPts: d }, { label: "Late", value: c.length - on, color: "#e3a09a", deltaPts: d == null ? null : -d }] } : { type: "empty", text: "No task with a due date was finished in this period." },
    detail: taskDetail(c, "Finished tasks: on time or late", await staffMap(s)),
  };
}
export async function chartOverdueAgeing(s: Scope): Promise<ChartWidget> {
  const tasks = await tasksOf(s);
  const buckets = (day: string) => { const b = [0, 0, 0]; for (const t of tasks) if (overdueAt(t, day)) b[ageBucket(daysBetween(t.due!, day), [7, 15])]++; return b; };
  const c = buckets(s.period.cur.to);
  const p = buckets(s.period.prev.to);
  const col = DIM_COLORS["2"];
  const over = tasks.filter((t) => overdueAt(t, s.period.cur.to));
  return {
    title: "Overdue Tasks by Ageing", legend: legend(s, col.main),
    chart: { type: "columns", categories: ["0-7 days", "8-15 days", "15+ days"], series: [{ name: "Overdue", color: col.main, values: c }], ticks: p, labels: 0 },
    detail: overdueDetail(over, s.period.cur.to, await staffMap(s)),
  };
}
export async function chartOnTimeTrend(s: Scope): Promise<ChartWidget> {
  const tasks = await tasksOf(s);
  const months = Array.from({ length: 6 }, (_, i) => { const d = new Date(`${s.period.cur.to.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - (5 - i)); return d.toISOString().slice(0, 7); });
  const points = months.map((m) => { const f = tasks.filter((t) => t.done?.startsWith(m) && t.due); return { label: monthYear(`${m}-01`), value: f.length ? Math.round((f.filter(onTime).length / f.length) * 100) : null }; });
  return { title: "On-time Completion Trend (%)", legend: { text: "Month-wise" }, chart: { type: "line", points, color: DIM_COLORS["2"].main, unit: "%", max: 100 } };
}
export async function chartHoursPerTask(s: Scope): Promise<ChartWidget> {
  const ts = await tsWide(s);
  const g = byWorkType(taskTime(ts, s.period.cur).rows).slice(0, 10);
  return {
    title: "Average Hours per Task by Work Type", legend: null,
    chart: g.length ? { type: "hbars", categories: g.map((x) => x.name), values: g.map((x) => round(x.minutes / 60 / x.tasks, 1)), color: DIM_COLORS["2"].main, unit: "hrs" } : { type: "empty", text: "No time booked on tasks in this period." },
  };
}
export async function chartScorecard(s: Scope): Promise<ChartWidget> {
  const cur = await scorecardIn(s, s.period.cur);
  const rows = cur.filter((c) => c.minutes > 0 || c.done > 0 || c.overdue > 0 || c.assigned > 0).sort((a, b) => a.full.localeCompare(b.full));
  return {
    title: "Productivity Scorecard", legend: { text: "Green = good · Amber = watch · Red = act" },
    chart: rows.length ? {
      type: "table", columns: ["Employee", "Tasks completed", "On-time %", "Overdue", "Hours booked", "Utilisation"],
      rows: rows.map((c) => {
        const ot = pct(c.onTime, c.finished);
        return { cells: [c.full, c.done, p0(ot), c.overdue, hrs(c.minutes), p0(c.util)], tones: [null, null, ot == null ? null : hi(ot, 85, 60), c.overdue === 0 ? "GOOD" : c.overdue <= 2 ? "WATCH" : "BAD", null, c.util == null ? null : c.util > 100 ? "WATCH" : hi(c.util, 80, 60)] };
      }),
    } : { type: "empty", text: "No activity in this period." },
  };
}
export async function kpiTeamOnTime(s: Scope): Promise<Kpi> {
  const [cur, prev] = await Promise.all([scorecardIn(s, s.period.cur), scorecardIn(s, s.period.prev)]);
  const avg = (rows: Card[]) => { const v = rows.filter((c) => c.finished > 0).map((c) => (c.onTime / c.finished) * 100); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const c = avg(cur);
  const p = avg(prev);
  return { key: "teamontime", label: "Team Avg On-time Rate", value: p0(c), sub: "average of employees", status: hi(c, 85, 60), delta: delta(c == null ? null : Math.round(c), p == null ? null : Math.round(p), "pts", "up", `${vs(s)} (${p0(p)})`) };
}

// ================================================================ 3. Client & Engagement Productivity

const clientHours = (ts: Ts[], r: Range) => {
  const m = new Map<string, number>();
  for (const e of ts) if (e.client && inRange(e.day, r)) m.set(e.client, (m.get(e.client) ?? 0) + e.minutes);
  return m;
};
const sumMap = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
export async function kpiClientHours(s: Scope): Promise<Kpi> {
  const ts = await tsWide(s);
  const c = clientHours(ts, s.period.cur);
  const p = clientHours(ts, s.period.prev);
  const all = ts.filter((e) => inRange(e.day, s.period.cur)).reduce((a, e) => a + e.minutes, 0);
  return {
    key: "clienthours", label: "Total Client Hours", value: `${num(hrs(sumMap(c)))} hrs`, sub: `${p0(pct(sumMap(c), all))} of all hours`,
    status: "TREND", delta: delta(hrs(sumMap(c)), hrs(sumMap(p)), "hrs", "up", `${vs(s)} (${num(hrs(sumMap(p)))} hrs)`),
    detail: { title: "Hours by client", note: "Entries with no client are internal work and are not counted here.", columns: ["Client", "Hours"], rows: [...c].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, hrs(v)]) },
  };
}
export async function kpiTopClient(s: Scope): Promise<Kpi> {
  const ts = await tsWide(s);
  const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1])[0] ?? null;
  const c = top(clientHours(ts, s.period.cur));
  const p = top(clientHours(ts, s.period.prev));
  return { key: "topclient", label: "Top Client Hours", value: c ? `${num(hrs(c[1]))} hrs` : "—", sub: c ? c[0] : "no client hours", status: "TREND", delta: delta(c ? hrs(c[1]) : null, p ? hrs(p[1]) : null, "hrs", "none", `${vs(s)} (${p ? `${num(hrs(p[1]))} hrs` : "—"})`) };
}

type Eng = { client: string; service: string; start: string | null; done: string | null; due: string | null; status: string; expected: number | null; days: number | null };
const engagementsOf = (s: Scope) => onceBase(s, "engagements", async () => {
  const rows = await prisma.clientService.findMany({
    where: { organizationId: s.orgId, status: { not: "CANCELLED" }, ...(s.f?.client ? { clientId: s.f.client } : {}) },
    select: { startDate: true, dueDate: true, completedAt: true, status: true, client: { select: { tradeName: true } }, service: { select: { name: true, estimatedDurationDays: true } } },
  });
  return rows.filter((r) => !s.f?.service || serviceGroup(r.service.name) === s.f.service).map((r): Eng => {
    const start = r.startDate?.toISOString().slice(0, 10) ?? null;
    const done = r.completedAt ? isoDateInTz(r.completedAt, s.tz) : null;
    return { client: r.client.tradeName, service: r.service.name, start, done, due: r.dueDate?.toISOString().slice(0, 10) ?? null, status: r.status, expected: r.service.estimatedDurationDays, days: start && done ? Math.max(0, daysBetween(start, done)) : null };
  });
});
const closedIn = (e: Eng[], r: Range) => e.filter((x) => x.done && inRange(x.done, r) && x.days != null);
const avgOf = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
export async function kpiCompletionTime(s: Scope): Promise<Kpi> {
  const e = await engagementsOf(s);
  const c = closedIn(e, s.period.cur);
  const p = closedIn(e, s.period.prev);
  const a = avgOf(c.map((x) => x.days!));
  const pa = avgOf(p.map((x) => x.days!));
  const exp = avgOf(c.filter((x) => x.expected != null).map((x) => x.expected!));
  return {
    key: "engtime", label: "Avg Completion Time", value: a == null ? "—" : `${Math.round(a)} days`, sub: a == null ? "no engagement closed" : exp != null ? `vs ${Math.round(exp)} expected` : "no estimate set",
    status: a == null || exp == null ? "TREND" : a <= exp ? "GOOD" : a <= exp * 1.25 ? "WATCH" : "BAD",
    delta: delta(a == null ? null : Math.round(a), pa == null ? null : Math.round(pa), "days", "down", `${vs(s)} (${pa == null ? "—" : `${Math.round(pa)} days`})`),
    detail: engDetail(c, "Engagements closed in the period"),
  };
}
const engDetail = (rows: Eng[], title: string): Detail => ({
  title, note: "Days taken = completed date − start date; expected = the service's estimated duration.", columns: ["Client", "Service", "Started", "Completed", "Days taken", "Expected days"],
  rows: rows.map((x) => [x.client, x.service, x.start ? dayMonth(x.start) : "—", x.done ? dayMonth(x.done) : "—", x.days ?? "—", x.expected ?? "—"]),
});
export async function kpiWithinEstimate(s: Scope): Promise<Kpi> {
  const e = await engagementsOf(s);
  const rate = (r: Range) => { const c = closedIn(e, r).filter((x) => x.expected != null); return pct(c.filter((x) => x.days! <= x.expected!).length, c.length); };
  const c = rate(s.period.cur);
  const p = rate(s.period.prev);
  return { key: "withinest", label: "Within-estimate Rate", value: p0(c), sub: c == null ? "no estimate to compare" : "finished within expected days", status: hi(c, 80, 60), delta: delta(c == null ? null : Math.round(c), p == null ? null : Math.round(p), "pts", "up", `${vs(s)} (${p0(p)})`) };
}

type Pend = { with: "Client" | "Team"; source: string; client: string; item: string; raised: string; closed: string | null; people: string[] };
/**
 * 3.4 — work waiting on someone: the pending items register, the open client / team items of the
 * Accounting Workflow Tracker, and tasks set to "awaiting client" / "awaiting team member".
 */
const pendingOf = (s: Scope) => onceBase(s, "pending", async () => {
  const [ids, client] = await Promise.all([filterStaffIds(s), filterClient(s)]);
  const out = await pendingAll(s);
  // Filters: the client by name; Staff / Department keep the register's items of those people and the tasks they make or check.
  return out.filter((x) => (!client || x.client.trim().toLowerCase() === client.name) && (!ids || (x.people.length > 0 && x.people.some((p) => ids.has(p)))));
});
const pendingAll = (s: Scope) => onceBase(s, "pendingAll", async () => {
  const [items, lines, tasks] = await Promise.all([
    prisma.pendingItem.findMany({ where: { organizationId: s.orgId }, select: { pendingWith: true, category: true, status: true, requestedOn: true, closedAt: true, requestDescription: true, pendingWithEmployeeId: true, raisedByEmployeeId: true, client: { select: { tradeName: true } } } }),
    prisma.trackerLine.findMany({
      where: { organizationId: s.orgId, OR: [{ clientPendingItem: { not: null } }, { teamPendingItem: { not: null } }] },
      select: { clientName: true, clientPendingItem: true, clientRaisedOn: true, clientPendingStatus: true, dateReceived: true, teamPendingItem: true, teamRaisedOn: true, teamPendingStatus: true, createdAt: true, updatedAt: true },
    }),
    prisma.task.findMany({ where: { organizationId: s.orgId, status: { in: ["AWAITING_CLIENT", "AWAITING_TEAM_MEMBER"] } }, select: { title: true, status: true, stageUpdatedAt: true, updatedAt: true, makerEmployeeId: true, checkerEmployeeId: true, client: { select: { tradeName: true } } } }),
  ]);
  const out: Pend[] = [];
  for (const i of items) out.push({ with: i.pendingWith === "CLIENT" ? "Client" : "Team", source: i.category === "COMMUNICATION" ? "Communication" : "Daily", client: i.client?.tradeName ?? "—", item: i.requestDescription, raised: i.requestedOn.toISOString().slice(0, 10), closed: i.status === "CLOSED" ? (i.closedAt ? isoDateInTz(i.closedAt, s.tz) : i.requestedOn.toISOString().slice(0, 10)) : null, people: [i.pendingWithEmployeeId, i.raisedByEmployeeId].filter((x): x is string => !!x) });
  const cleared = (v: string | null) => !!v && /clear|closed|done|received|resolved/i.test(v);
  for (const l of lines) {
    if (l.clientPendingItem?.trim()) out.push({ with: "Client", source: "Tracker", client: l.clientName, item: l.clientPendingItem, raised: (l.clientRaisedOn ?? l.createdAt).toISOString().slice(0, 10), closed: cleared(l.clientPendingStatus) ? (l.dateReceived ? l.dateReceived.toISOString().slice(0, 10) : isoDateInTz(l.updatedAt, s.tz)) : null, people: [] });
    if (l.teamPendingItem?.trim()) out.push({ with: "Team", source: "Tracker", client: l.clientName, item: l.teamPendingItem, raised: (l.teamRaisedOn ?? l.createdAt).toISOString().slice(0, 10), closed: cleared(l.teamPendingStatus) ? isoDateInTz(l.updatedAt, s.tz) : null, people: [] });
  }
  for (const t of tasks) out.push({ with: t.status === "AWAITING_CLIENT" ? "Client" : "Team", source: "Task", client: t.client?.tradeName ?? "Internal", item: t.title, raised: isoDateInTz(t.stageUpdatedAt ?? t.updatedAt, s.tz), closed: null, people: [t.makerEmployeeId, t.checkerEmployeeId].filter((x): x is string => !!x) });
  return out;
});
const pendingAt = (p: Pend[], day: string) => p.filter((x) => x.raised <= day && (!x.closed || x.closed > day));
const pendDetail = (rows: Pend[], day: string): Detail => ({
  title: "Open pending items", note: "From the pending items register, the Accounting Workflow Tracker (client / team pending items) and tasks awaiting the client or a team member.",
  columns: ["Pending with", "Client", "Item", "Source", "Raised", "Age (days)"],
  rows: [...rows].sort((a, b) => a.raised.localeCompare(b.raised)).map((x) => [x.with, x.client, x.item, x.source, dayMonth(x.raised), daysBetween(x.raised, day)]),
});
export async function kpiPending(s: Scope): Promise<Kpi> {
  const p = await pendingOf(s);
  const c = pendingAt(p, s.period.cur.to);
  const pv = pendingAt(p, s.period.prev.to);
  const client = c.filter((x) => x.with === "Client").length;
  return { key: "pending", label: "Open Pending Items", value: num(c.length), sub: c.length ? `${num(client)} with client · ${num(c.length - client)} with team` : "nothing waiting", status: "TREND", delta: delta(c.length, pv.length, "n", "down", `${vs(s)} (${pv.length})`), detail: pendDetail(c, s.period.cur.to) };
}
export async function kpiPendingAge(s: Scope): Promise<Kpi> {
  const p = await pendingOf(s);
  const age = (day: string) => avgOf(pendingAt(p, day).map((x) => daysBetween(x.raised, day)));
  const c = age(s.period.cur.to);
  const pv = age(s.period.prev.to);
  return { key: "pendingage", label: "Avg Pending Age", value: c == null ? "—" : `${Math.round(c)} ${Math.round(c) === 1 ? "day" : "days"}`, sub: c == null ? "nothing waiting" : "today − date requested", status: lo(c, 7, 15), delta: delta(c == null ? null : Math.round(c), pv == null ? null : Math.round(pv), "days", "down", `${vs(s)} (${pv == null ? "—" : `${Math.round(pv)} days`})`) };
}

export async function chartTopClients(s: Scope, n = 5): Promise<ChartWidget> {
  const ts = await tsWide(s);
  const c = [...clientHours(ts, s.period.cur)].sort((a, b) => b[1] - a[1]).slice(0, n);
  const p = clientHours(ts, s.period.prev);
  const col = DIM_COLORS["3"];
  return {
    title: `Top ${n} Clients by Hours Spent`, legend: legend(s, col.main),
    chart: c.length ? { type: "hbars", categories: c.map(([k]) => k), values: c.map(([, v]) => hrs(v)), ticks: c.map(([k]) => hrs(p.get(k) ?? 0)), color: col.main, unit: "hrs" } : { type: "empty", text: "No client hours booked in this period." },
  };
}
const SERVICE_COLORS = ["#d9740f", "#e89a4f", "#f2bd86", "#f7d7b3", "#c45c06", "#b8875a", "#fbe6cf"];
export async function chartServiceDonut(s: Scope): Promise<ChartWidget> {
  const ts = await tsWide(s);
  const group = (r: Range) => { const m = new Map<string, number>(); for (const e of ts) if (inRange(e.day, r)) m.set(e.service, (m.get(e.service) ?? 0) + e.minutes); return m; };
  const c = group(s.period.cur);
  const p = group(s.period.prev);
  const total = sumMap(c);
  const ptotal = sumMap(p);
  const ranked = [...c].filter(([k]) => k !== "Others").sort((a, b) => b[1] - a[1]);
  const top = ranked.slice(0, 4);
  const others = total - top.reduce((a, [, v]) => a + v, 0);
  const share = (v: number, t: number) => (t ? (v / t) * 100 : 0);
  const pOthers = ptotal - top.reduce((a, [k]) => a + (p.get(k) ?? 0), 0);
  const slices = [...top.map(([k, v]) => ({ label: k, value: v, prevValue: p.get(k) ?? 0 })), ...(others > 0 ? [{ label: "Others", value: others, prevValue: pOthers }] : [])];
  return {
    title: "Time Spent by Service Type", legend: { text: `vs ${vs(s)}` },
    chart: total ? { type: "donut", center: `${num(hrs(total))} hrs`, centerSub: "total", slices: slices.map((x, i) => ({ label: x.label, value: x.value, color: SERVICE_COLORS[i], deltaPts: ptotal ? Math.round(share(x.value, total)) - Math.round(share(x.prevValue, ptotal)) : null })) } : { type: "empty", text: "No hours booked in this period." },
    detail: { title: "Hours by service", note: "The service is taken from the client service the entry is linked to; where none is linked, from its type of work and description.", columns: ["Service", "Hours", "Share"], rows: [...c].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, hrs(v), p0(share(v, total))]) },
  };
}
export async function kpiTopService(s: Scope): Promise<Kpi> {
  const ts = await tsWide(s);
  const top = (r: Range) => { const m = new Map<string, number>(); let t = 0; for (const e of ts) if (inRange(e.day, r)) { t += e.minutes; if (e.service !== "Others") m.set(e.service, (m.get(e.service) ?? 0) + e.minutes); } const best = [...m].sort((a, b) => b[1] - a[1])[0]; return best && t ? { name: best[0], share: (best[1] / t) * 100 } : null; };
  const c = top(s.period.cur);
  const p = top(s.period.prev);
  return { key: "topservice", label: "Top Service Time Share", value: p0(c?.share ?? null), sub: c?.name ?? "no hours", status: "TREND", delta: delta(c ? Math.round(c.share) : null, p ? Math.round(p.share) : null, "pts", "none", `${vs(s)} (${p0(p?.share ?? null)})`) };
}
export async function chartPendingAgeing(s: Scope): Promise<ChartWidget> {
  const p = await pendingOf(s);
  const cats = ["Client docs", "Team member"] as const;
  const stackAt = (day: string) => {
    const m = cats.map(() => [0, 0, 0]);
    for (const x of pendingAt(p, day)) m[x.with === "Client" ? 0 : 1][ageBucket(daysBetween(x.raised, day), [7, 15])]++;
    return m;
  };
  const c = stackAt(s.period.cur.to);
  const pv = stackAt(s.period.prev.to);
  const col = DIM_COLORS["3"];
  const total = c.flat().reduce((a, b) => a + b, 0) + pv.flat().reduce((a, b) => a + b, 0);
  return {
    title: "Pending Work by Category & Ageing", legend: legend(s, col.main),
    chart: total ? { type: "stackedColumns", categories: [...cats], stacks: [{ name: "0-7 days", color: "#f7d7b3", values: c.map((x) => x[0]) }, { name: "8-15 days", color: "#eba462", values: c.map((x) => x[1]) }, { name: "15+ days", color: "#c45c06", values: c.map((x) => x[2]) }], ticks: pv.map((x) => x[0] + x[1] + x[2]) } : { type: "empty", text: "Nothing is pending with clients or the team." },
    detail: pendDetail(pendingAt(p, s.period.cur.to), s.period.cur.to),
  };
}
export async function chartClientSplit(s: Scope): Promise<ChartWidget> {
  const [ts, staff] = await Promise.all([tsWide(s), staffMap(s)]);
  const rows = ts.filter((e) => e.client && inRange(e.day, s.period.cur));
  const top = [...clientHours(ts, s.period.cur)].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k);
  const people = new Map<string, number>();
  for (const e of rows) if (top.includes(e.client!)) people.set(e.employeeId, (people.get(e.employeeId) ?? 0) + e.minutes);
  const topPeople = [...people].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k);
  const palette = ["#d9740f", "#2c4f8f", "#0f7f74", "#6b4a9b", "#c0392b", "#8a6d3b", "#b9bec7"];
  const stacks = [...topPeople.map((id, i) => ({ name: staff.get(id)?.name ?? "—", color: palette[i], values: top.map((c) => hrs(rows.filter((e) => e.client === c && e.employeeId === id).reduce((a, e) => a + e.minutes, 0))) })), { name: "Others", color: palette[6], values: top.map((c) => hrs(rows.filter((e) => e.client === c && !topPeople.includes(e.employeeId)).reduce((a, e) => a + e.minutes, 0))) }];
  return {
    title: "Client Hours Split by Team Member", legend: null,
    chart: top.length ? { type: "stackedHbars", categories: top, stacks: stacks.filter((x) => x.values.some((v) => v > 0)) } : { type: "empty", text: "No client hours booked in this period." },
    detail: { title: "Client hours by team member", columns: ["Client", "Team member", "Hours"], rows: top.flatMap((c) => [...new Set(rows.filter((e) => e.client === c).map((e) => e.employeeId))].map((id) => [c, staff.get(id)?.full ?? "—", hrs(rows.filter((e) => e.client === c && e.employeeId === id).reduce((a, e) => a + e.minutes, 0))])) },
  };
}
export async function chartWorkTypes(s: Scope): Promise<ChartWidget> {
  const ts = await tsWide(s);
  const g = (r: Range) => { const m = new Map<string, number>(); for (const e of ts) if (inRange(e.day, r)) m.set(e.workType, (m.get(e.workType) ?? 0) + e.minutes); return m; };
  const c = [...g(s.period.cur)].sort((a, b) => b[1] - a[1]);
  const p = g(s.period.prev);
  const total = c.reduce((a, [, v]) => a + v, 0);
  const top = c.slice(0, 10);
  return {
    title: "Time Spent by Type of Work", legend: legend(s, DIM_COLORS["3"].main),
    chart: top.length ? { type: "hbars", categories: top.map(([k]) => k), values: top.map(([, v]) => hrs(v)), ticks: top.map(([k]) => hrs(p.get(k) ?? 0)), color: DIM_COLORS["3"].main, unit: "hrs" } : { type: "empty", text: "No hours booked in this period." },
    detail: { title: "Hours by type of work", columns: ["Type of work", "Hours", "Share"], rows: c.map(([k, v]) => [k, hrs(v), p0(pct(v, total))]) },
  };
}
export async function chartEngagementTime(s: Scope): Promise<ChartWidget> {
  const e = await engagementsOf(s);
  const c = closedIn(e, s.period.cur);
  const by = new Map<string, { days: number[]; exp: number | null }>();
  for (const x of c) { const g = by.get(x.service) ?? by.set(x.service, { days: [], exp: x.expected }).get(x.service)!; g.days.push(x.days!); }
  const rows = [...by];
  const col = DIM_COLORS["3"];
  return {
    title: "Engagement Completion Time – Actual vs Expected Days", legend: { text: "Actual · Expected" },
    chart: rows.length ? { type: "columns", categories: rows.map(([k]) => k), series: [{ name: "Actual", color: col.main, values: rows.map(([, g]) => Math.round(avgOf(g.days)!)) }, { name: "Expected", color: col.light, light: true, values: rows.map(([, g]) => g.exp ?? 0) }], labels: 0, unit: "days" } : { type: "empty", text: "No engagement was closed in this period." },
    detail: engDetail(c, "Engagements closed in the period"),
  };
}

// ================================================================ 4. Operational Efficiency

type Appr = { type: string; who: string; since: Date; decided: Date | null };
const APPROVAL_TYPES = ["Timesheets", "Daily plans", "Leave", "Attendance", "Advance/Claim", "Clients", "Staff"] as const;
/**
 * 4.1 — requests waiting for a decision. Timesheets (one per person per day) and morning plans count
 * for the last 7 days; leave, attendance, advance and travel requests, client and staff approvals in full.
 */
const approvalsOf = (s: Scope) => once(s, "approvals", async () => {
  const end = endOf(s.period.cur.to);
  const after = endOf(s.period.prev.to) < endOf(shiftIso(s.period.cur.to, -1)) ? endOf(s.period.prev.to) : endOf(shiftIso(s.period.cur.to, -1));
  const recent = D(shiftIso(s.period.prev.to < s.period.cur.to ? s.period.prev.to : s.period.cur.to, -7));
  const [ts, plans, leave, att, adv, conv, clients, emps, staff] = await Promise.all([
    prisma.timesheetEntry.findMany({ where: { organizationId: s.orgId, workDate: { gte: recent }, createdAt: { lte: end }, OR: [{ status: "SUBMITTED" }, { reviewedAt: { gt: after } }] }, select: { employeeId: true, workDate: true, createdAt: true, reviewedAt: true, status: true } }),
    prisma.dailyPlan.findMany({ where: { organizationId: s.orgId, planDate: { gte: recent }, planSubmittedAt: { not: null, lte: end }, OR: [{ approvedAt: null }, { approvedAt: { gt: after } }] }, select: { employeeId: true, planSubmittedAt: true, approvedAt: true } }),
    prisma.leaveRequest.findMany({ where: { organizationId: s.orgId, createdAt: { lte: end }, OR: [{ status: "PENDING" }, { decidedAt: { gt: after } }] }, select: { employeeId: true, createdAt: true, decidedAt: true, status: true } }),
    prisma.attendanceRequest.findMany({ where: { organizationId: s.orgId, createdAt: { lte: end }, OR: [{ status: "PENDING" }, { decidedAt: { gt: after } }] }, select: { employeeId: true, createdAt: true, decidedAt: true, status: true } }),
    prisma.advanceRequest.findMany({ where: { organizationId: s.orgId, createdAt: { lte: end }, OR: [{ status: "PENDING" }, { decidedAt: { gt: after } }] }, select: { employeeId: true, createdAt: true, decidedAt: true, status: true } }),
    prisma.conveyanceClaim.findMany({ where: { organizationId: s.orgId, createdAt: { lte: end }, OR: [{ status: "PENDING" }, { decidedAt: { gt: after } }] }, select: { employeeId: true, createdAt: true, decidedAt: true, status: true } }),
    prisma.client.findMany({ where: { organizationId: s.orgId, createdAt: { lte: end }, OR: [{ status: "PENDING_APPROVAL" }, { approvedAt: { gt: after } }, { rejectedAt: { gt: after } }] }, select: { tradeName: true, submittedAt: true, createdAt: true, approvedAt: true, rejectedAt: true, status: true } }),
    prisma.employee.findMany({ where: { organizationId: s.orgId, createdAt: { lte: end }, OR: [{ approvalStatus: { in: ["PENDING", "UNDER_REVIEW"] } }, { approvedAt: { gt: after } }, { rejectedAt: { gt: after } }] }, select: { firstName: true, lastName: true, createdAt: true, approvedAt: true, rejectedAt: true, approvalStatus: true } }),
    staffMap(s),
  ]);
  const nm = (id: string) => staff.get(id)?.full ?? "—";
  const out: Appr[] = [];
  const days = new Map<string, Appr>();
  // Staff / Department filter: only those people's own requests (client and staff approvals are left out).
  const ids = await filterStaffIds(s);
  const mine = <T extends { employeeId: string }>(rows: T[]) => (ids ? rows.filter((r) => ids.has(r.employeeId)) : rows);
  for (const e of mine(ts)) {
    const k = `${e.employeeId}|${e.workDate.toISOString().slice(0, 10)}`;
    const decided = e.status === "SUBMITTED" ? null : e.reviewedAt;
    const cur = days.get(k);
    if (!cur) days.set(k, { type: "Timesheets", who: `${nm(e.employeeId)} · ${dayMonth(e.workDate.toISOString().slice(0, 10))}`, since: e.createdAt, decided });
    else { if (e.createdAt < cur.since) cur.since = e.createdAt; if (!decided) cur.decided = null; else if (cur.decided && decided > cur.decided) cur.decided = decided; }
  }
  out.push(...days.values());
  for (const p of mine(plans)) out.push({ type: "Daily plans", who: nm(p.employeeId), since: p.planSubmittedAt!, decided: p.approvedAt });
  for (const r of mine(leave)) out.push({ type: "Leave", who: nm(r.employeeId), since: r.createdAt, decided: r.status === "PENDING" ? null : r.decidedAt });
  for (const r of mine(att)) out.push({ type: "Attendance", who: nm(r.employeeId), since: r.createdAt, decided: r.status === "PENDING" ? null : r.decidedAt });
  for (const r of mine(adv)) out.push({ type: "Advance/Claim", who: `${nm(r.employeeId)} (advance)`, since: r.createdAt, decided: r.status === "PENDING" ? null : r.decidedAt });
  for (const r of mine(conv)) out.push({ type: "Advance/Claim", who: `${nm(r.employeeId)} (travel claim)`, since: r.createdAt, decided: r.status === "PENDING" ? null : r.decidedAt });
  for (const c of ids ? [] : clients) out.push({ type: "Clients", who: c.tradeName, since: c.submittedAt ?? c.createdAt, decided: c.status === "PENDING_APPROVAL" ? null : (c.approvedAt ?? c.rejectedAt) });
  for (const e of ids ? [] : emps) out.push({ type: "Staff", who: `${e.firstName} ${e.lastName ?? ""}`.trim(), since: e.createdAt, decided: e.approvalStatus === "PENDING" || e.approvalStatus === "UNDER_REVIEW" ? null : (e.approvedAt ?? e.rejectedAt) });
  return out;
});
/** Waiting at the end of `day` (the 7-day window for timesheets and plans counted back from that day). */
const waitingAt = (a: Appr[], day: string) => {
  const end = endOf(day);
  const recent = shiftIso(day, -7);
  return a.filter((x) => x.since <= end && (!x.decided || x.decided > end) && ((x.type !== "Timesheets" && x.type !== "Daily plans") || isoOf(x.since) >= recent));
};
const isoOf = (d: Date) => d.toISOString().slice(0, 10);
const ageDays = (since: Date, day: string) => Math.max(0, Math.floor((endOf(day).getTime() - since.getTime()) / 86_400_000));
export async function kpiApprovals(s: Scope): Promise<Kpi> {
  const a = await approvalsOf(s);
  const c = waitingAt(a, s.period.cur.to);
  const p = waitingAt(a, s.period.prev.to);
  const oldest = c.length ? Math.max(...c.map((x) => ageDays(x.since, s.period.cur.to))) : 0;
  return {
    key: "approvals", label: "Pending Approvals", value: num(c.length), sub: c.length ? `oldest ${plural(oldest, "day")}` : "nothing waiting",
    status: c.length === 0 ? "GOOD" : lo(oldest, 1, 3), delta: delta(c.length, p.length, "n", "down", `${vs(s)} (${p.length})`),
    detail: approvalDetail(c, s.period.cur.to),
  };
}
const approvalDetail = (rows: Appr[], day: string): Detail => ({
  title: "Requests waiting for a decision (oldest first)", note: "Timesheets (one per person per day) and morning plans are counted for the last 7 days.",
  columns: ["Type", "Request", "Submitted", "Waiting (days)"],
  rows: [...rows].sort((a, b) => a.since.getTime() - b.since.getTime()).slice(0, 400).map((x) => [x.type, x.who, dayMonth(isoOf(x.since)), ageDays(x.since, day)]),
});
export async function kpiOldestApproval(s: Scope): Promise<Kpi> {
  const a = await approvalsOf(s);
  const old = (day: string) => { const w = waitingAt(a, day); return w.length ? Math.max(...w.map((x) => ageDays(x.since, day))) : null; };
  const c = old(s.period.cur.to);
  const p = old(s.period.prev.to);
  return { key: "oldestappr", label: "Oldest Pending Approval", value: c == null ? "—" : plural(c, "day"), sub: "longest waiting time", status: c == null ? "GOOD" : lo(c, 1, 3), delta: delta(c, p, "days", "down", `${vs(s)} (${p == null ? "—" : plural(p, "day")})`) };
}
export async function chartApprovals(s: Scope): Promise<ChartWidget> {
  const a = await approvalsOf(s);
  const c = waitingAt(a, s.period.cur.to);
  const p = waitingAt(a, s.period.prev.to);
  const types = APPROVAL_TYPES.filter((t) => c.some((x) => x.type === t) || p.some((x) => x.type === t));
  const stack = (lo2: number, hi2: number) => types.map((t) => c.filter((x) => x.type === t && ageDays(x.since, s.period.cur.to) >= lo2 && ageDays(x.since, s.period.cur.to) <= hi2).length);
  return {
    title: "Pending Approvals by Type & Ageing", legend: legend(s, DIM_COLORS["4"].main),
    chart: types.length ? { type: "stackedHbars", categories: [...types], stacks: [{ name: "0-2 days", color: "#d5c8e8", values: stack(0, 2) }, { name: "3-5 days", color: "#a487cc", values: stack(3, 5) }, { name: "5+ days", color: "#6b4a9b", values: stack(6, 100_000) }], ticks: types.map((t) => p.filter((x) => x.type === t).length) } : { type: "empty", text: "No request is waiting for a decision." },
    detail: approvalDetail(c, s.period.cur.to),
  };
}

/** 4.2 — open tasks with no maker and no active assignee. */
const unallocatedAt = (tasks: TaskRow[], day: string) => tasks.filter((t) => openAt(t, day) && t.owners.length === 0);
export async function kpiUnallocated(s: Scope): Promise<Kpi> {
  const tasks = await tasksOf(s);
  const c = unallocatedAt(tasks, s.period.cur.to);
  const p = unallocatedAt(tasks, s.period.prev.to).length;
  const open = tasks.filter((t) => openAt(t, s.period.cur.to)).length;
  const share = pct(c.length, open);
  return {
    key: "unallocated", label: "Unallocated Tasks", value: num(c.length), sub: `${share == null ? "—" : `${round(share, 1)}%`} of open`,
    status: c.length === 0 ? "GOOD" : lo(share, 0, 5), delta: delta(c.length, p, "n", "down", `${vs(s)} (${p})`),
    detail: taskDetail(c, "Open tasks with no maker and no assignee", await staffMap(s)),
  };
}
export async function chartUnallocated(s: Scope): Promise<ChartWidget> {
  const tasks = await tasksOf(s);
  const c = unallocatedAt(tasks, s.period.cur.to);
  return {
    title: "Unallocated Tasks Register", legend: { text: `${plural(c.length, "task")}` },
    chart: c.length ? { type: "table", columns: ["Task", "Client", "Created", "Due", "Status"], rows: c.map((t) => ({ cells: [t.title, t.client, dayMonth(t.created), t.due ? dayMonth(t.due) : "—", t.status.replaceAll("_", " ").toLowerCase()], tones: [null, null, null, t.due && t.due < s.period.cur.to ? "BAD" : null, null] })) } : { type: "empty", text: "Every open task has an owner." },
  };
}

/** 4.3 — client services past their due date and not finished. */
const delayedAt = (e: Eng[], day: string) => e.filter((x) => x.due && x.due < day && (!x.done || x.done > day) && x.status !== "COMPLETED");
export async function kpiDelayed(s: Scope): Promise<Kpi> {
  const [e, p] = await Promise.all([engagementsOf(s), pendingOf(s)]);
  const c = delayedAt(e, s.period.cur.to);
  const pv = delayedAt(e, s.period.prev.to).length;
  const active = e.filter((x) => x.status === "ACTIVE").length;
  const withDue = e.filter((x) => x.due).length;
  const rate = pct(c.length, active);
  return {
    key: "delayed", label: "Delayed Engagements", value: num(c.length), sub: `${p0(rate)} of ${num(active)} active`,
    status: c.length === 0 ? "GOOD" : lo(rate, 0, 15), delta: delta(c.length, pv, "n", "down", `${vs(s)} (${pv})`),
    detail: delayDetail(c, p, s.period.cur.to, withDue),
  };
}
const delayDetail = (rows: Eng[], p: Pend[], day: string, withDue: number): Detail => {
  const open = pendingAt(p, day);
  return {
    title: "Engagements past their due date", note: withDue ? "Waiting on = the open pending items of that client." : "No client service has a due date entered yet, so no engagement can show as delayed.",
    columns: ["Client", "Service", "Due", "Days late", "Waiting on"],
    rows: rows.map((x) => { const w = open.filter((q) => q.client === x.client); const cl = w.filter((q) => q.with === "Client").length; return [x.client, x.service, dayMonth(x.due!), daysBetween(x.due!, day), w.length ? `${cl ? `client (${cl})` : ""}${cl && w.length - cl ? ", " : ""}${w.length - cl ? `team (${w.length - cl})` : ""}` : "—"]; }),
  };
};
export async function kpiDelayRate(s: Scope): Promise<Kpi> {
  const e = await engagementsOf(s);
  const active = e.filter((x) => x.status === "ACTIVE").length;
  const c = pct(delayedAt(e, s.period.cur.to).length, active);
  const p = pct(delayedAt(e, s.period.prev.to).length, active);
  return { key: "delayrate", label: "Delay Rate", value: c == null ? "—" : `${round(c, 1)}%`, sub: "delayed ÷ active engagements", status: lo(c, 0, 15), delta: delta(c == null ? null : Math.round(c), p == null ? null : Math.round(p), "pts", "down", `${vs(s)} (${p0(p)})`) };
}
export async function chartDelayed(s: Scope): Promise<ChartWidget> {
  const [e, p] = await Promise.all([engagementsOf(s), pendingOf(s)]);
  const c = delayedAt(e, s.period.cur.to).sort((a, b) => a.due!.localeCompare(b.due!)).slice(0, 12);
  return {
    title: "Delayed Engagements Overview (days late)", legend: null,
    chart: c.length ? { type: "hbars", categories: c.map((x) => `${x.client} · ${x.service}`), values: c.map((x) => daysBetween(x.due!, s.period.cur.to)), color: DIM_COLORS["4"].main, unit: "days" } : { type: "empty", text: e.some((x) => x.due) ? "No engagement is past its due date." : "No client service has a due date entered yet." },
    detail: delayDetail(delayedAt(e, s.period.cur.to), p, s.period.cur.to, e.filter((x) => x.due).length),
  };
}

/** Present (or half) days on working days, not on full leave — the base of 4.4 and 4.6. */
const union = (a: Range, b: Range): Range => ({ from: a.from < b.from ? a.from : b.from, to: a.to > b.to ? a.to : b.to });
const presentDays = async (s: Scope, r: Range) => {
  const [att, holidays, leave, staff] = await Promise.all([attendanceIn(s, union(r, wide(s))), holidaysOf(s), leaveOf(s), staffMap(s)]);
  return att.filter((a) => inRange(a.day, r) && staff.has(a.employeeId) && (a.status === "PRESENT" || a.status === "HALF_DAY") && !offDay(a.day, holidays) && (leave.get(a.employeeId)?.get(a.day) ?? 0) < 1);
};
/** 4.4 — present days with no timesheet entry. */
const missingIn = (s: Scope, r: Range) => once(s, `missing:${r.from}:${r.to}`, async () => {
  const [present, ts] = await Promise.all([presentDays(s, r), timesheetsIn(s, union(r, wide(s)))]);
  const filled = new Set(ts.map((e) => `${e.employeeId}|${e.day}`));
  const missing = present.filter((a) => !filled.has(`${a.employeeId}|${a.day}`));
  return { present, missing };
});
export async function kpiMissing(s: Scope): Promise<Kpi> {
  const [c, p, staff] = await Promise.all([missingIn(s, s.period.cur), missingIn(s, s.period.prev), staffMap(s)]);
  const rate = pct(c.missing.length, c.present.length);
  const prate = pct(p.missing.length, p.present.length);
  const people = new Set(c.missing.map((a) => a.employeeId)).size;
  const presentPeople = new Set(c.present.map((a) => a.employeeId)).size;
  return {
    key: "missing", label: "Missing Timesheets", value: p0(rate), sub: `${num(people)} of ${num(presentPeople)} staff`,
    status: c.present.length === 0 ? "TREND" : lo(rate, 5, 10), delta: delta(rate == null ? null : Math.round(rate), prate == null ? null : Math.round(prate), "pts", "down", `${vs(s)} (${p0(prate)})`),
    detail: { title: "Present days with no timesheet", note: "Days marked present (holidays and approved leave left out) with no timesheet entry.", columns: ["Employee", "Date"], rows: [...c.missing].sort((a, b) => b.day.localeCompare(a.day)).map((a) => [staff.get(a.employeeId)?.full ?? "—", dayMonth(a.day)]) },
  };
}
export async function chartMissingHeat(s: Scope): Promise<ChartWidget> {
  const r = daysBetween(s.period.cur.from, s.period.cur.to) >= 13 ? s.period.cur : { from: shiftIso(s.period.cur.to, -13), to: s.period.cur.to };
  const [{ present, missing }, staff, holidays] = await Promise.all([missingIn(s, r), staffOf(s), holidaysOf(s)]);
  const days = eachDay(r).filter((d) => !offDay(d, holidays)).slice(-31);
  const miss = new Set(missing.map((a) => `${a.employeeId}|${a.day}`));
  const pres = new Set(present.map((a) => `${a.employeeId}|${a.day}`));
  const rows = staff.filter((e) => days.some((d) => pres.has(`${e.id}|${d}`)));
  return {
    title: "Missing Timesheet Days", legend: { text: r === s.period.cur ? "Red = present, no timesheet" : "Last 14 days · red = present, no timesheet" },
    chart: rows.length ? { type: "heat", mode: "missing", rows: rows.map((e) => e.name), cols: days.map((d) => d.slice(8)), values: rows.map((e) => days.map((d) => (miss.has(`${e.id}|${d}`) ? 1 : pres.has(`${e.id}|${d}`) ? 0 : null))) } : { type: "empty", text: "Nobody was marked present in these days." },
  };
}

/** 4.5 — the workflow stage of an open task. */
const stageOf = (t: TaskRow): 0 | 1 | 2 => (t.status === "AWAITING_CLIENT" || t.observation === "PENDING_CLIENT_REVIEW" || t.observation === "OBSERVATIONS_RAISED" ? 2 : t.status === "PENDING_REVIEW" || t.makerStatus === "SUBMITTED" || t.checkerStatus === "IN_REVIEW" ? 1 : 0);
/** Stage at the end of an earlier day: today's stage if it was already set then; a task finished since was with the checker; otherwise with the maker. */
const stageAt = (t: TaskRow, day: string): 0 | 1 | 2 => (t.done && t.done > day ? 1 : isoDateInTz(t.updatedAt, "UTC") <= day ? stageOf(t) : 0);
const STAGES = ["With Maker", "With Checker", "With Client"];
export async function chartStages(s: Scope): Promise<ChartWidget> {
  const [tasks, staff] = await Promise.all([tasksOf(s), staffMap(s)]);
  const c = [0, 0, 0];
  const p = [0, 0, 0];
  const open = tasks.filter((t) => openAt(t, s.period.cur.to));
  for (const t of open) c[s.period.cur.to >= s.period.today ? stageOf(t) : stageAt(t, s.period.cur.to)]++;
  for (const t of tasks) if (openAt(t, s.period.prev.to)) p[stageAt(t, s.period.prev.to)]++;
  return {
    title: "Open Tasks by Workflow Stage", legend: { text: `vs ${vs(s)}` },
    chart: { type: "funnel", color: DIM_COLORS["4"].main, stages: STAGES.map((label, i) => ({ label, value: c[i], prev: p[i] })) },
    detail: { title: "Open tasks by stage", columns: ["Stage", "Task", "Client", "Maker", "Checker"], rows: open.map((t) => [STAGES[stageOf(t)], t.title, t.client, t.maker ? staff.get(t.maker)?.full ?? "—" : "—", t.checker ? staff.get(t.checker)?.full ?? "—" : "—"]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))) },
  };
}
export async function kpiBottleneck(s: Scope): Promise<Kpi> {
  const tasks = await tasksOf(s);
  const c = [0, 0, 0];
  for (const t of tasks) if (openAt(t, s.period.cur.to)) c[stageOf(t)]++;
  const i = c.indexOf(Math.max(...c));
  const total = c.reduce((a, b) => a + b, 0);
  return { key: "bottleneck", label: "Top Bottleneck Stage", value: total ? num(c[i]) : "—", sub: total ? `${STAGES[i]} (${p0(pct(c[i], total))} of open)` : "no open task", status: "TREND", delta: null };
}
export async function chartCheckers(s: Scope): Promise<ChartWidget> {
  const [tasks, staff] = await Promise.all([tasksOf(s), staffMap(s)]);
  const count = (day: string, live: boolean) => { const m = new Map<string, number>(); for (const t of tasks) if (openAt(t, day) && (live ? stageOf(t) : stageAt(t, day)) === 1) { const k = t.checker ?? "none"; m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const c = count(s.period.cur.to, s.period.cur.to >= s.period.today);
  const p = count(s.period.prev.to, false);
  const rows = [...c].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const name = (k: string) => (k === "none" ? "No checker" : staff.get(k)?.name ?? "—");
  return {
    title: "Pending Reviews per Checker", legend: legend(s, DIM_COLORS["4"].main),
    chart: rows.length ? { type: "columns", categories: rows.map(([k]) => name(k)), series: [{ name: "Reviews", color: DIM_COLORS["4"].main, values: rows.map(([, v]) => v) }], ticks: rows.map(([k]) => p.get(k) ?? 0), labels: 0 } : { type: "empty", text: "No task is waiting for review." },
  };
}

type Exc = { late: Att[]; absent: Att[]; auto: Att[]; noOut: Att[]; noPlan: Att[]; noEod: Att[]; present: Att[] };
/** 4.6 — late arrivals (after office start + grace), absences, missed mark-outs, missed morning plans and EOD reports. */
const exceptionsIn = (s: Scope, r: Range) => once(s, `exc:${r.from}:${r.to}`, async () => {
  const [att, policy, plans, present, staff] = await Promise.all([attendanceIn(s, union(r, wide(s))), policyOf(s), plansIn(s, union(r, wide(s))), presentDays(s, r), staffMap(s)]);
  const grace = Math.max(0, hhmmToMinutes(policy.reportingGraceUntil) - hhmmToMinutes(policy.officeStart));
  const closeMin = hhmmToMinutes(policy.leavingGraceUntil);
  const nowDay = isoDateInTz(new Date(), s.tz);
  const nowMin = minutesOfDayInTz(new Date(), s.tz);
  const dayOver = (d: string) => d < nowDay || (d === nowDay && nowMin > closeMin);
  const planBy = new Map(plans.map((p) => [`${p.employeeId}|${p.day}`, p]));
  const rows = att.filter((a) => inRange(a.day, r) && staff.has(a.employeeId));
  const late = present.filter((a) => a.timeIn && minutesOfDayInTz(a.timeIn, s.tz) > hhmmToMinutes(a.scheduledStart ?? policy.officeStart) + grace);
  return {
    late, present,
    absent: rows.filter((a) => a.status === "ABSENT" && !a.auto),
    auto: rows.filter((a) => a.status === "ABSENT" && a.auto),
    noOut: present.filter((a) => a.timeIn && !a.timeOut && dayOver(a.day)),
    noPlan: present.filter((a) => !planBy.get(`${a.employeeId}|${a.day}`)?.planned),
    noEod: present.filter((a) => dayOver(a.day) && !planBy.get(`${a.employeeId}|${a.day}`)?.eod),
  } satisfies Exc;
});
const excDetail = async (s: Scope, e: Exc): Promise<Detail> => {
  const staff = await staffMap(s);
  const policy = await policyOf(s);
  const rows: (string | number)[][] = [];
  const add = (list: Att[], kind: string, extra?: (a: Att) => string) => { for (const a of list) rows.push([staff.get(a.employeeId)?.full ?? "—", dayMonth(a.day), kind, extra?.(a) ?? ""]); };
  add(e.late, "Late", (a) => `in ${new Date(a.timeIn!).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: s.tz })} (start ${a.scheduledStart ?? policy.officeStart})`);
  add(e.absent, "Absent"); add(e.auto, "Auto-absent"); add(e.noOut, "No mark-out"); add(e.noPlan, "No morning plan"); add(e.noEod, "No EOD report");
  return { title: "Attendance exceptions", note: `Late = marked in after the start time plus ${hhmmToMinutes(policy.reportingGraceUntil) - hhmmToMinutes(policy.officeStart)} minutes' grace (the person's own schedule for onsite staff).`, columns: ["Employee", "Date", "Exception", "Detail"], rows: rows.sort((a, b) => String(b[1]).localeCompare(String(a[1]))) };
};
export async function kpiLate(s: Scope): Promise<Kpi> {
  const [c, p] = await Promise.all([exceptionsIn(s, s.period.cur), exceptionsIn(s, s.period.prev)]);
  const share = pct(c.late.length, c.present.length);
  const people = new Set(c.late.map((a) => a.employeeId)).size;
  return {
    key: "late", label: "Late Arrivals", value: num(c.late.length), sub: s.period.singleDay ? `staff ${s.period.key === "today" ? "today" : "that day"}` : `late days · ${plural(people, "person", "people")}`,
    status: c.present.length === 0 ? "TREND" : c.late.length === 0 ? "GOOD" : lo(share, 5, 15), delta: delta(c.late.length, p.late.length, "n", "down", `${vs(s)} (${p.late.length})`),
    detail: { ...(await excDetail(s, { ...c, absent: [], auto: [], noOut: [], noPlan: [], noEod: [] })), title: "Late arrivals" },
  };
}
export async function kpiAbsent(s: Scope): Promise<Kpi> {
  const [c, p] = await Promise.all([exceptionsIn(s, s.period.cur), exceptionsIn(s, s.period.prev)]);
  const n = c.absent.length + c.auto.length;
  const pn = p.absent.length + p.auto.length;
  return { key: "absent", label: "Absent Days", value: num(n), sub: `${num(c.auto.length)} auto-absent`, status: n === 0 ? "GOOD" : lo(pct(n, n + c.present.length), 5, 10), delta: delta(n, pn, "n", "down", `${vs(s)} (${pn})`) };
}
export async function chartExceptions(s: Scope): Promise<ChartWidget> {
  const [c, p] = await Promise.all([exceptionsIn(s, s.period.cur), exceptionsIn(s, s.period.prev)]);
  const v = (e: Exc) => [e.late.length, e.absent.length, e.auto.length, e.noOut.length, e.noPlan.length, e.noEod.length];
  return {
    title: "Attendance Exceptions Summary", legend: legend(s, DIM_COLORS["4"].main),
    chart: { type: "columns", categories: ["Late", "Absent", "Auto-abs.", "No mark-out", "No plan", "No EOD"], series: [{ name: "Count", color: DIM_COLORS["4"].main, values: v(c) }], ticks: v(p), labels: 0 },
    detail: await excDetail(s, c),
  };
}
export async function chartLateTrend(s: Scope): Promise<ChartWidget> {
  const months = Array.from({ length: 6 }, (_, i) => { const d = new Date(`${s.period.cur.to.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - (5 - i)); return d.toISOString().slice(0, 7); });
  const r = { from: `${months[0]}-01`, to: s.period.cur.to };
  const [att, policy, staff] = await Promise.all([attendanceIn(s, r), policyOf(s), staffMap(s)]);
  const grace = Math.max(0, hhmmToMinutes(policy.reportingGraceUntil) - hhmmToMinutes(policy.officeStart));
  const late = att.filter((a) => staff.has(a.employeeId) && (a.status === "PRESENT" || a.status === "HALF_DAY") && a.timeIn && minutesOfDayInTz(a.timeIn, s.tz) > hhmmToMinutes(a.scheduledStart ?? policy.officeStart) + grace);
  return { title: "Late Arrivals Trend", legend: { text: "Month-wise" }, chart: { type: "line", color: DIM_COLORS["4"].main, points: months.map((m) => ({ label: monthYear(`${m}-01`), value: late.filter((a) => a.day.startsWith(m)).length })) } };
}

type Fine = { employeeId: string; day: string; kind: "EOD not filed" | "Team Lead not escalating" | "Late timesheet"; amount: number };
/** 4.7 — estimated penalties: EOD and Team Lead fines as payroll applies them, and late timesheets at the firm's timesheet penalty. */
const finesIn = (s: Scope, r: Range) => once(s, `fines:${r.from}:${r.to}`, async () => {
  const months = [...new Set([r.from.slice(0, 7), r.to.slice(0, 7)])];
  const [maps, policy, ts, ids] = await Promise.all([Promise.all(months.map((m) => finesForMonth(s.orgId, s.tz, m))), policyOf(s), timesheetsIn(s, union(r, wide(s))), filterStaffIds(s)]);
  const out: Fine[] = [];
  for (const m of maps) for (const [id, f] of m) {
    if (ids && !ids.has(id)) continue;
    for (const d of f.eodMissed) if (inRange(d, r)) out.push({ employeeId: id, day: d, kind: "EOD not filed", amount: policy.eodPenaltyRupees });
    for (const x of f.leadMissed) if (inRange(x.date, r)) out.push({ employeeId: id, day: x.date, kind: "Team Lead not escalating", amount: policy.leadPenaltyRupees });
  }
  if (policy.timesheetPenaltyRupees > 0) for (const e of ts) if (inRange(e.day, r) && e.createdDay !== e.day) out.push({ employeeId: e.employeeId, day: e.day, kind: "Late timesheet", amount: policy.timesheetPenaltyRupees });
  return out;
});
const fineSum = (f: Fine[]) => f.reduce((a, x) => a + x.amount, 0);
export async function kpiPenalty(s: Scope): Promise<Kpi> {
  const [c, p, staff] = await Promise.all([finesIn(s, s.period.cur), finesIn(s, s.period.prev), staffMap(s)]);
  const total = fineSum(c);
  const ptotal = fineSum(p);
  return {
    key: "penalty", label: "Est. Penalty", value: inr(total), sub: c.length ? `${plural(c.length, "breach", "breaches")}` : "no breach",
    status: total === 0 ? "GOOD" : "WATCH", delta: delta(total, ptotal, "inr", "down", `${vs(s)} (${inr(ptotal)})`),
    detail: { title: "Estimated penalties", note: "EOD and Team Lead fines follow the payroll rules; late timesheets (filed after the work day) use the firm's timesheet penalty. An estimate: confirm with payroll. Late-arrival half-day deductions are not in ₹ and are not included.", columns: ["Employee", "Date", "Type", "Amount"], rows: [...c].sort((a, b) => b.day.localeCompare(a.day)).map((x) => [staff.get(x.employeeId)?.full ?? "—", dayMonth(x.day), x.kind, inr(x.amount)]) },
  };
}
export async function chartPenaltyByEmployee(s: Scope): Promise<ChartWidget> {
  const [c, p, staff] = await Promise.all([finesIn(s, s.period.cur), finesIn(s, s.period.prev), staffMap(s)]);
  const by = (f: Fine[]) => { const m = new Map<string, number>(); for (const x of f) m.set(x.employeeId, (m.get(x.employeeId) ?? 0) + x.amount); return m; };
  const cm = by(c);
  const pm = by(p);
  const rows = [...cm].sort((a, b) => b[1] - a[1]).slice(0, 14);
  return {
    title: "Estimated Penalty Amount (₹)", legend: legend(s, DIM_COLORS["4"].main),
    chart: rows.length ? { type: "columns", categories: rows.map(([k]) => staff.get(k)?.name ?? "—"), series: [{ name: "₹", color: DIM_COLORS["4"].main, values: rows.map(([, v]) => v) }], ticks: rows.map(([k]) => pm.get(k) ?? 0), labels: 0, unit: "₹" } : { type: "empty", text: "No penalty in this period." },
  };
}
export async function chartPenaltyTypes(s: Scope): Promise<ChartWidget> {
  const c = await finesIn(s, s.period.cur);
  const kinds = ["EOD not filed", "Team Lead not escalating", "Late timesheet"] as const;
  const colors = ["#6b4a9b", "#a487cc", "#d5c8e8"];
  const total = fineSum(c);
  return {
    title: "Penalties by Type", legend: null,
    chart: total ? { type: "donut", center: inr(total), centerSub: "estimated", slices: kinds.map((k, i) => ({ label: k, value: fineSum(c.filter((x) => x.kind === k)), color: colors[i], deltaPts: null })).filter((x) => x.value > 0) } : { type: "empty", text: "No penalty in this period." },
  };
}

// ================================================================ registry

export const KPI_FNS = {
  util: kpiUtilisation, gap: kpiWorkloadGap, under: kpiUnder, over: kpiOver,
  completion: kpiCompletion, ontime: kpiOnTime, tasktime: kpiTaskTime, overdue: kpiOverdue, overduerate: kpiOverdueRate, teamontime: kpiTeamOnTime,
  clienthours: kpiClientHours, engtime: kpiCompletionTime, pending: kpiPending, pendingage: kpiPendingAge, topclient: kpiTopClient, topservice: kpiTopService, withinest: kpiWithinEstimate,
  approvals: kpiApprovals, unallocated: kpiUnallocated, delayed: kpiDelayed, missing: kpiMissing, late: kpiLate, penalty: kpiPenalty, oldestappr: kpiOldestApproval, absent: kpiAbsent, delayrate: kpiDelayRate, bottleneck: kpiBottleneck,
} as const;
export type KpiId = keyof typeof KPI_FNS;

export const CHART_FNS = {
  hours: chartHours, utillimits: chartUtilLimits, gauge: chartGauge, workload: chartWorkload, weeklyheat: chartWeeklyHeat,
  tasks: chartTasksAssigned, ontimedonut: chartOnTimeDonut, ageing: chartOverdueAgeing, ontimetrend: chartOnTimeTrend, hourspertask: chartHoursPerTask, scorecard: chartScorecard,
  topclients: (s: Scope) => chartTopClients(s, 5), top10clients: (s: Scope) => chartTopClients(s, 10), service: chartServiceDonut, pendingageing: chartPendingAgeing, clientsplit: chartClientSplit, worktypes: chartWorkTypes, engagement: chartEngagementTime,
  approvalsbytype: chartApprovals, stages: chartStages, exceptions: chartExceptions, unallocatedlist: chartUnallocated, delayedlist: chartDelayed, missingheat: chartMissingHeat, checkers: chartCheckers, latetrend: chartLateTrend, penaltyemp: chartPenaltyByEmployee, penaltytype: chartPenaltyTypes,
} as const;
export type ChartId = keyof typeof CHART_FNS;

/** What each dimension shows: the KPI cards and charts of the "All" view, plus the extra ones of its own full view. */
export const LAYOUT: Record<"1" | "2" | "3" | "4", { kpis: KpiId[]; extraKpis: KpiId[]; charts: ChartId[]; extraCharts: ChartId[] }> = {
  "1": { kpis: ["util", "gap", "under", "over"], extraKpis: [], charts: ["hours", "utillimits"], extraCharts: ["gauge", "workload", "weeklyheat"] },
  "2": { kpis: ["completion", "ontime", "tasktime", "overdue"], extraKpis: ["overduerate", "teamontime"], charts: ["tasks", "ontimedonut", "ageing"], extraCharts: ["ontimetrend", "hourspertask", "scorecard"] },
  "3": { kpis: ["clienthours", "engtime", "pending", "pendingage"], extraKpis: ["topclient", "topservice", "withinest"], charts: ["topclients", "service", "pendingageing"], extraCharts: ["clientsplit", "worktypes", "engagement"] },
  "4": { kpis: ["approvals", "unallocated", "delayed", "missing", "late", "penalty"], extraKpis: ["oldestappr", "bottleneck", "absent", "delayrate"], charts: ["approvalsbytype", "stages", "exceptions"], extraCharts: ["unallocatedlist", "delayedlist", "missingheat", "checkers", "latetrend", "penaltyemp", "penaltytype"] },
};

/** A dimension's status from its main KPI cards. */
export async function dimStatus(s: Scope, dim: "1" | "2" | "3" | "4"): Promise<Status> {
  const kpis = await Promise.all(LAYOUT[dim].kpis.map((k) => KPI_FNS[k](s)));
  return dimensionStatus(kpis.map((k) => k.status));
}

// ================================================================ shared with the second report (/new/dashboard2, compute2.ts)

export {
  once, onceBase, filterStaffIds, filterClient, D, endOf, inRange, wide, union, isoOf, ageDays, avgOf, sumMap,
  policyOf, holidaysOf, offDay, staffOf, staffMap, leaveOf, timesheetsIn, tsWide, attendanceIn, plansIn, tasksOf, openAt, overdueAt,
  round, hrs, pct, p0, num, inr, plural, delta, hi, lo, vs, legend, ageBucket,
  utilisationIn, totalsOf, workingDays, utilDetail, givenIn, completedBy, finishedIn, onTime, taskTime, byWorkType, taskDetail, overdueDetail, scorecardIn,
  clientHours, engagementsOf, closedIn, engDetail, pendingOf, pendingAt, pendDetail, approvalsOf, waitingAt, approvalDetail, APPROVAL_TYPES,
  unallocatedAt, delayedAt, delayDetail, presentDays, missingIn, stageOf, stageAt, STAGES, exceptionsIn, excDetail, finesIn, fineSum,
};
export type { Staff, Ts, Att, Plan, TaskRow, Util, Card, Eng, Pend, Appr, Exc, Fine };
