import "server-only";
import { prisma } from "@/lib/db";
import { hhmmToMinutes, isoDateInTz, minutesOfDayInTz } from "@/lib/dates";
import { finesForMonth } from "@/lib/services/daily-plans";
import * as C from "./compute";
import { CHART_FNS, KPI_FNS, type Scope } from "./compute";
import { dayMonth, daysBetween, eachDay, isIso, prevWorkingDay, shiftIso, weekday, type Period, type Range } from "./period";
import type { Chart, ChartWidget, Detail, Kpi, Status } from "./types";

// The second Daily Performance Report (/new/dashboard2, client PDF "Daily Performance Report" of 9 Dec 2026,
// two pages, and the sheet "SS Dimri Analytics Framework"): 28 KPI cards with a 7-point sparkline and
// 27 charts in one blue palette, with the dimension filters (Staff, Client, Service, Department, Work
// Type). Most figures are the ones of /new/dashboard (compute.ts) — same rules, same database — drawn in
// the new look; the widgets the new design asks for differently (gauge bands, daily trend lines against
// the previous period, the timesheet calendar, the penalty types with late arrivals in ₹ …) are here.

export const BLUE = { main: "#3b5bf6", mid: "#7d93f9", light: "#c5cefc", pale: "#e2e7fe", rgb: "59,91,246" } as const;
/** Light → dark: an ageing stack (newest lightest, oldest darkest). */
const AGEING = [BLUE.light, BLUE.mid, BLUE.main];
/** A breakdown stack (largest part darkest). */
const PARTS = [BLUE.main, BLUE.mid, BLUE.light, "#dfe3ea"];
const CATEGORICAL = [BLUE.main, "#14b8a6", "#f59e0b", "#ec4899", "#cbd5e1", "#8b5cf6", "#0ea5e9"];

const { hrs, p0, num, inr, pct, round, plural, delta, lo, vs, legend, ageBucket, avgOf, inRange } = C;

/** The figures of /new/dashboard in the blue of the new design. */
function blue(w: ChartWidget): ChartWidget {
  const c = w.chart;
  const lg = w.legend && "color" in w.legend ? { ...w.legend, color: BLUE.main } : w.legend;
  let chart: Chart = c;
  switch (c.type) {
    case "columns": chart = { ...c, series: c.series.map((x) => ({ ...x, color: x.light ? BLUE.light : BLUE.main })) }; break;
    case "hbars": chart = { ...c, color: BLUE.main }; break;
    case "stackedColumns": case "stackedHbars": chart = { ...c, stacks: c.stacks.map((x, i) => ({ ...x, color: AGEING[i] ?? PARTS[i % PARTS.length] })) }; break;
    case "line": chart = { ...c, color: BLUE.main }; break;
    case "heat": chart = { ...c, rgb: BLUE.rgb }; break;
    default: break;
  }
  return { ...w, legend: lg, chart };
}
const prevWord = (s: Scope) => (s.period.prevShort === "Yesterday" ? "Yest" : "Prev");
const tickLegend = (s: Scope) => legend(s, BLUE.main);

// ================================================================ sparklines (the KPI over the last 7 periods)

/** The period just before `p`, with its own comparison (working days for a single day). */
function shiftBack(p: Period, hol: ReadonlySet<string>): Period {
  let cur: Range;
  let prev: Range;
  if (p.singleDay) {
    const d = p.prev.from;
    const pd = prevWorkingDay(d, hol);
    cur = { from: d, to: d };
    prev = { from: pd, to: pd };
  } else if (p.key === "week") {
    cur = p.prev;
    prev = { from: shiftIso(p.prev.from, -7), to: shiftIso(p.prev.to, -7) };
  } else if (p.key === "month") {
    cur = p.prev;
    const start = `${shiftIso(p.prev.from, -1).slice(0, 7)}-01`;
    const end = shiftIso(p.prev.from, -1);
    const same = `${start.slice(0, 8)}${p.prev.to.slice(8)}`;
    prev = { from: start, to: !isIso(same) || same > end ? end : same };
  } else {
    cur = p.prev;
    const len = daysBetween(p.prev.from, p.prev.to) + 1;
    prev = { from: shiftIso(p.prev.from, -len), to: shiftIso(p.prev.from, -1) };
  }
  return { ...p, cur, prev, singleDay: cur.from === cur.to };
}
const sparkScopes = (s: Scope) => C.once(s, "spark", async () => {
  const hol = await C.holidaysOf(s);
  const out: Scope[] = [];
  let p = s.period;
  for (let i = 0; i < 6; i++) {
    p = shiftBack(p, hol);
    out.unshift({ ...s, period: p, rid: `${s.rid}~${i}`, base: s.base ?? s.rid });
  }
  return out;
});
export const kpiNumber = (k: Kpi): number | null => {
  if (k.n !== undefined) return k.n;
  const m = k.value.replace(/,/g, "").match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
};
/** The KPI's figure over the six periods before this one and this one (oldest first). */
export async function sparkOf(s: Scope, id: Kpi2Id): Promise<(number | null)[]> {
  const scopes = await sparkScopes(s);
  return Promise.all([...scopes, s].map((x) => KPIS2[id](x).then(kpiNumber, () => null)));
}

// ================================================================ the trend lines: days of the period vs the previous period

type Buckets = { labels: string[]; cur: string[][]; prev: (string[] | null)[] };
/** Single day: the last 7 working days vs the 7 before; up to a month: each working day vs the same place in the previous period; longer: weeks. */
async function trendBuckets(s: Scope): Promise<Buckets> {
  const hol = await C.holidaysOf(s);
  const p = s.period;
  const label = (d: string) => (d === p.today ? "Today" : dayMonth(d));
  if (p.singleDay) {
    const days: string[] = [p.cur.to];
    while (days.length < 14) days.unshift(prevWorkingDay(days[0], hol));
    const cur = days.slice(7);
    return { labels: cur.map(label), cur: cur.map((d) => [d]), prev: days.slice(0, 7).map((d) => [d]) };
  }
  const work = (r: Range) => eachDay(r).filter((d) => !C.offDay(d, hol));
  const cd = work(p.cur);
  const pd = work(p.prev);
  if (cd.length <= 31) return { labels: cd.map(label), cur: cd.map((d) => [d]), prev: cd.map((_, i) => (pd[i] ? [pd[i]] : null)) };
  const weeks = (days: string[]) => { const m = new Map<string, string[]>(); for (const d of days) { const w = shiftIso(d, -((weekday(d) + 6) % 7)); (m.get(w) ?? m.set(w, []).get(w)!).push(d); } return [...m]; };
  const cw = weeks(cd);
  const pw = weeks(pd);
  return { labels: cw.map(([w]) => `w/c ${dayMonth(w)}`), cur: cw.map(([, d]) => d), prev: cw.map((_, i) => pw[i]?.[1] ?? null) };
}
const span = (b: Buckets): Range => { const all = [...b.cur.flat(), ...b.prev.flatMap((x) => x ?? [])].sort(); return { from: all[0], to: all[all.length - 1] }; };

// ================================================================ timesheets filed (for missing timesheets: people only, whatever the client / work filters)

const filedDays = (s: Scope, r: Range) => C.once(s, `filed:${r.from}:${r.to}`, async () => {
  const rows = await prisma.timesheetEntry.findMany({
    where: { organizationId: s.orgId, workDate: { gte: C.D(r.from), lte: C.D(r.to) }, status: { not: "DRAFT" }, ...(s.f?.staff ? { employeeId: s.f.staff } : {}), ...(s.f?.dept ? { employee: { departmentId: s.f.dept } } : {}) },
    select: { employeeId: true, workDate: true }, distinct: ["employeeId", "workDate"],
  });
  return new Set(rows.map((e) => `${e.employeeId}|${e.workDate.toISOString().slice(0, 10)}`));
});
/** 4.4 — present days (holidays and full-day leave left out) with no timesheet entry. */
const missing2 = (s: Scope, r: Range) => C.once(s, `miss2:${r.from}:${r.to}`, async () => {
  const [present, filed] = await Promise.all([C.presentDays(s, r), filedDays(s, r)]);
  return { present, missing: present.filter((a) => !filed.has(`${a.employeeId}|${a.day}`)) };
});

// ================================================================ penalties (4.7): late arrivals in ₹, EOD, Team Lead, no timesheet, late timesheet

type Fine2 = { employeeId: string; day: string; kind: string; amount: number; note: string };
export const PENALTY_KINDS = ["Late arrival", "Missed EOD", "No timesheet", "Late timesheet", "Team Lead"] as const;
const monthFines = (s: Scope, m: string) => C.onceBase(s, `fm:${m}`, () => finesForMonth(s.orgId, s.tz, m));
const salariesOf = (s: Scope) => C.onceBase(s, "salaries", async () => {
  const rows = await prisma.employeeSalaryRecord.findMany({ where: { employee: { organizationId: s.orgId } }, select: { employeeId: true, effectiveFrom: true, agreedSalary: true, salaryPeriod: true }, orderBy: [{ effectiveFrom: "asc" }, { createdAt: "asc" }] });
  const m = new Map<string, { from: string; monthly: number }[]>();
  for (const r of rows) (m.get(r.employeeId) ?? m.set(r.employeeId, []).get(r.employeeId)!).push({ from: r.effectiveFrom.toISOString().slice(0, 10), monthly: r.salaryPeriod === "ANNUAL" ? Number(r.agreedSalary) / 12 : Number(r.agreedSalary) });
  return m;
});
const daysInMonth = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();

/**
 * Late arrivals as payroll counts them: every Nth late arrival of a month (15 min – 1 h after the start,
 * N = "late arrivals per half day") and every very late arrival (over 1 h) is half a day's pay, on the day
 * it happens. ½ × monthly salary ÷ days in the month; no salary on record = ₹0 (still listed).
 */
const lateHalfDaysIn = (s: Scope, r: Range) => C.once(s, `lateHD:${r.from}:${r.to}`, async () => {
  const months = [...new Set(eachDay(r).map((d) => d.slice(0, 7)))];
  const [policy, holidays, salaries, staff] = await Promise.all([C.policyOf(s), C.holidaysOf(s), salariesOf(s), C.staffMap(s)]);
  const att = await C.attendanceIn(s, { from: `${months[0]}-01`, to: r.to });
  const grace = Math.max(0, hhmmToMinutes(policy.reportingGraceUntil) - hhmmToMinutes(policy.officeStart));
  const per = Math.max(1, policy.lateArrivalsPerHalfDay);
  const out: Fine2[] = [];
  const by = new Map<string, C.Att[]>();
  for (const a of att) if (staff.has(a.employeeId) && a.status === "PRESENT" && a.timeIn && !C.offDay(a.day, holidays)) (by.get(`${a.employeeId}|${a.day.slice(0, 7)}`) ?? by.set(`${a.employeeId}|${a.day.slice(0, 7)}`, []).get(`${a.employeeId}|${a.day.slice(0, 7)}`)!).push(a);
  for (const [key, list] of by) {
    const id = key.split("|")[0];
    let count = 0;
    for (const a of list.sort((x, y) => x.day.localeCompare(y.day))) {
      const late = minutesOfDayInTz(a.timeIn!, s.tz) - hhmmToMinutes(a.scheduledStart ?? policy.officeStart);
      if (late <= grace) continue;
      const very = late > policy.veryLateAfterMinutes;
      if (!very) count++;
      if (!very && count % per !== 0) continue;
      if (!inRange(a.day, r)) continue;
      const sal = [...(salaries.get(id) ?? [])].reverse().find((x) => x.from <= a.day);
      out.push({ employeeId: id, day: a.day, kind: "Late arrival", amount: sal ? Math.round((0.5 * sal.monthly) / daysInMonth(a.day)) : 0, note: `${very ? "very late (over 1 h)" : `late arrival no. ${count} of the month`}${sal ? "" : " · no salary on record"}` });
    }
  }
  return out;
});
const fines2 = (s: Scope, r: Range) => C.once(s, `fines2:${r.from}:${r.to}`, async () => {
  const months = [...new Set([r.from.slice(0, 7), r.to.slice(0, 7)])];
  const [maps, policy, late, miss, ts, ids] = await Promise.all([
    Promise.all(months.map((m) => monthFines(s, m))), C.policyOf(s), lateHalfDaysIn(s, r), missing2(s, r), C.timesheetsIn(s, r), C.filterStaffIds(s),
  ]);
  const out: Fine2[] = [...late];
  for (const m of maps) for (const [id, f] of m) {
    if (ids && !ids.has(id)) continue;
    for (const d of f.eodMissed) if (inRange(d, r)) out.push({ employeeId: id, day: d, kind: "Missed EOD", amount: policy.eodPenaltyRupees, note: "end-of-day report not filed" });
    for (const x of f.leadMissed) if (inRange(x.date, r)) out.push({ employeeId: id, day: x.date, kind: "Team Lead", amount: policy.leadPenaltyRupees, note: `did not escalate ${x.employee}'s missing EOD` });
  }
  if (policy.timesheetPenaltyRupees > 0) {
    for (const a of miss.missing) out.push({ employeeId: a.employeeId, day: a.day, kind: "No timesheet", amount: policy.timesheetPenaltyRupees, note: "present, no timesheet" });
    const lateDays = new Set<string>();
    for (const e of ts) if (e.createdDay !== e.day && e.createdDay > e.day) lateDays.add(`${e.employeeId}|${e.day}`);
    for (const k of lateDays) { const [id, d] = k.split("|"); out.push({ employeeId: id, day: d, kind: "Late timesheet", amount: policy.timesheetPenaltyRupees, note: "timesheet filed after the work day" }); }
  }
  return out;
});
const fineSum = (f: Fine2[]) => f.reduce((a, x) => a + x.amount, 0);

// ================================================================ KPI cards (28, in the order of the design)

const withStatus = (k: Kpi, status: Status): Kpi => ({ ...k, status });
const relabel = (k: Kpi, label: string, sub?: string): Kpi => ({ ...k, label, ...(sub != null ? { sub } : {}) });

async function kUtil(s: Scope): Promise<Kpi> {
  const k = await KPI_FNS.util(s);
  const v = kpiNumber(k);
  // Gauge bands of the sheet: 0-60 red, 60-75 amber, 75-95 green, 95-100 amber; above 100 = overloaded.
  return withStatus(k, v == null ? "TREND" : v < 60 ? "BAD" : v < 75 ? "WATCH" : v <= 95 ? "GOOD" : v <= 110 ? "WATCH" : "BAD");
}
async function kMissingDays(s: Scope): Promise<Kpi> {
  const [c, p, staff] = await Promise.all([missing2(s, s.period.cur), missing2(s, s.period.prev), C.staffMap(s)]);
  return {
    key: "missingdays", label: "Missing Timesheet Days", value: num(c.missing.length), sub: "staff-days", status: "TREND",
    delta: delta(c.missing.length, p.missing.length, "n", "down", `${vs(s)} (${p.missing.length})`),
    detail: { title: "Present days with no timesheet", note: "Days marked present (holidays and full-day leave left out) with no timesheet entry. Today counts as missing until a timesheet is filed.", columns: ["Employee", "Date"], rows: [...c.missing].sort((a, b) => b.day.localeCompare(a.day)).map((a) => [staff.get(a.employeeId)?.full ?? "—", dayMonth(a.day)]) },
  };
}
async function kMissingRate(s: Scope): Promise<Kpi> {
  const [c, p] = await Promise.all([missing2(s, s.period.cur), missing2(s, s.period.prev)]);
  const rate = pct(c.missing.length, c.present.length);
  const prate = pct(p.missing.length, p.present.length);
  const people = new Set(c.missing.map((a) => a.employeeId)).size;
  const all = new Set(c.present.map((a) => a.employeeId)).size;
  return {
    key: "missingrate", label: "Missing Timesheet Rate", value: p0(rate), sub: s.period.singleDay ? `${num(people)} of ${num(all)}` : `${num(c.missing.length)} of ${num(c.present.length)} days`,
    status: c.present.length === 0 ? "TREND" : lo(rate, 5, 10), delta: delta(rate == null ? null : Math.round(rate), prate == null ? null : Math.round(prate), "pts", "down", `${vs(s)} (${p0(prate)})`),
  };
}
async function stageCounts(s: Scope) {
  const tasks = await C.tasksOf(s);
  const live = s.period.cur.to >= s.period.today;
  const c = [0, 0, 0];
  const p = [0, 0, 0];
  for (const t of tasks) {
    if (C.openAt(t, s.period.cur.to)) c[live ? C.stageOf(t) : C.stageAt(t, s.period.cur.to)]++;
    if (C.openAt(t, s.period.prev.to)) p[C.stageAt(t, s.period.prev.to)]++;
  }
  return { c, p, tasks };
}
async function kBottleneck(s: Scope): Promise<Kpi> {
  const { c, p } = await stageCounts(s);
  const total = c.reduce((a, b) => a + b, 0);
  const i = c.indexOf(Math.max(...c));
  const d = total ? delta(c[i], p[i], "n", "down", `${vs(s)} (${plural(p[i], "task")})`) : null;
  return {
    key: "bottleneck", label: "Top Bottleneck Stage", value: total ? C.STAGES[i] : "—", sub: total ? plural(c[i], "task") : "no open task", n: total ? c[i] : null,
    status: "TREND", delta: d && d.dir !== "flat" ? { ...d, text: `${d.text} ${c[i] - p[i] === 1 || p[i] - c[i] === 1 ? "task" : "tasks"}` } : d,
    detail: { title: "Open tasks by workflow stage", columns: ["Stage", "Open tasks", "Share"], rows: C.STAGES.map((st, j) => [st, c[j], p0(pct(c[j], total))]) },
  };
}
async function kLate(s: Scope): Promise<Kpi> {
  const k = await KPI_FNS.late(s);
  return s.period.singleDay ? { ...k, sub: "staff" } : k;
}
async function kPenalty(s: Scope): Promise<Kpi> {
  const [c, p, staff] = await Promise.all([fines2(s, s.period.cur), fines2(s, s.period.prev), C.staffMap(s)]);
  const total = fineSum(c);
  const ptotal = fineSum(p);
  return {
    key: "penalty", label: "Total Estimated Penalty", value: inr(total), sub: c.length ? plural(c.length, "breach", "breaches") : "no breach",
    status: total === 0 ? "GOOD" : "WATCH", delta: delta(total, ptotal, "inr", "down", `${vs(s)} (${inr(ptotal)})`),
    detail: penaltyDetail(c, staff),
  };
}
const penaltyDetail = (c: Fine2[], staff: Map<string, C.Staff>): Detail => ({
  title: "Estimated penalties", note: "An estimate from the rules, not what payroll charged: late arrivals (every Nth late arrival of the month and every very late one = ½ day's pay), EOD and Team Lead fines as payroll applies them, and the firm's timesheet penalty for a present day with no timesheet or a timesheet filed after the day. Confirm with payroll.",
  columns: ["Employee", "Date", "Type", "Amount", "Detail"], rows: [...c].sort((a, b) => b.day.localeCompare(a.day) || b.amount - a.amount).map((x) => [staff.get(x.employeeId)?.full ?? "—", dayMonth(x.day), x.kind, inr(x.amount), x.note]),
});

export const KPIS2 = {
  util: kUtil,
  gap: (s: Scope) => KPI_FNS.gap(s),
  under: async (s: Scope) => { const k = await KPI_FNS.under(s); return relabel(k, k.label, k.sub.replace(/\s*\(.*\)$/, "")); },
  over: async (s: Scope) => { const k = await KPI_FNS.over(s); return relabel(k, k.label, k.sub.replace(/\s*\(.*\)$/, "")); },
  completion: (s: Scope) => KPI_FNS.completion(s),
  ontime: (s: Scope) => KPI_FNS.ontime(s),
  tasktime: async (s: Scope) => relabel(await KPI_FNS.tasktime(s), "Average Time per Task"),
  overdue: (s: Scope) => KPI_FNS.overdue(s),
  overduerate: async (s: Scope) => relabel(await KPI_FNS.overduerate(s), "Overdue Rate", "of open tasks"),
  teamontime: (s: Scope) => KPI_FNS.teamontime(s),
  clienthours: (s: Scope) => KPI_FNS.clienthours(s),
  topclient: (s: Scope) => KPI_FNS.topclient(s),
  topservice: (s: Scope) => KPI_FNS.topservice(s),
  engtime: async (s: Scope) => { const k = await KPI_FNS.engtime(s); return relabel(k, k.label, k.sub.replace(/^vs (\d+) expected$/, "vs $1 exp.")); },
  withinest: async (s: Scope) => { const k = await KPI_FNS.withinest(s); return relabel(k, k.label, k.value === "—" ? k.sub : "of closed"); },
  pending: (s: Scope) => KPI_FNS.pending(s),
  pendingage: (s: Scope) => KPI_FNS.pendingage(s),
  approvals: async (s: Scope) => relabel(await KPI_FNS.approvals(s), "Total Pending Approvals"),
  oldestappr: (s: Scope) => KPI_FNS.oldestappr(s),
  unallocated: (s: Scope) => KPI_FNS.unallocated(s),
  delayed: (s: Scope) => KPI_FNS.delayed(s),
  delayrate: async (s: Scope) => { const k = await KPI_FNS.delayrate(s); return relabel(k, k.label, "of active"); },
  missingdays: kMissingDays,
  missingrate: kMissingRate,
  bottleneck: kBottleneck,
  late: kLate,
  absent: (s: Scope) => KPI_FNS.absent(s),
  penalty: kPenalty,
} as const satisfies Record<string, (s: Scope) => Promise<Kpi>>;
export type Kpi2Id = keyof typeof KPIS2;
export const KPI2_ORDER = Object.keys(KPIS2) as Kpi2Id[];

// ================================================================ charts

async function cGauge(s: Scope): Promise<ChartWidget> {
  const [cur, prev] = await Promise.all([C.utilisationIn(s, s.period.cur), C.utilisationIn(s, s.period.prev)]);
  const c = C.totalsOf(cur);
  const p = C.totalsOf(prev);
  const staff = (test: (u: number) => boolean) => cur.filter((r) => r.util != null && test(r.util)).length;
  const dist = [
    { label: "Under 60%", value: staff((u) => u < 60), color: "#ef9a9a" }, { label: "60–75%", value: staff((u) => u >= 60 && u < 75), color: "#f5c456" },
    { label: "75–95%", value: staff((u) => u >= 75 && u <= 95), color: "#7ccb98" }, { label: "95–100%", value: staff((u) => u > 95 && u <= 100), color: "#f5c456" },
    { label: "Above 100%", value: staff((u) => u > 100), color: "#e5686b" },
  ];
  return {
    title: "Overall Utilisation Rate", legend: { text: `vs ${vs(s)} ${p0(p.util)}` },
    chart: { type: "gauge", value: c.util == null ? null : Math.round(c.util), prev: p.util == null ? null : Math.round(p.util), limits: [60, 100], bands: [{ to: 60, color: "#f3b4b4" }, { to: 75, color: "#f9d78a" }, { to: 95, color: "#b5e3c4" }, { to: 100, color: "#f9d78a" }], caption: `${vs(s)} ${p0(p.util)} (dotted marker)  |  Target 75–95%`, dist },
    detail: C.utilDetail(cur, "Utilisation by employee"),
  };
}
async function cWorkload(s: Scope): Promise<ChartWidget> {
  const [w, days, policy] = await Promise.all([CHART_FNS.workload(s), C.workingDays(s, s.period.cur), C.policyOf(s)]);
  const cap = round(((policy.requiredMinutes || 540) / 60) * Math.max(1, days), 1);
  const b = blue(w);
  return b.chart.type === "columns" ? { ...b, chart: { ...b.chart, refLines: [{ value: cap, label: `${num(cap)} hrs` }] } } : b;
}
/** Employee × day (Mon–Sat of the week; each working day for a longer period). */
async function cWeekHeat(s: Scope): Promise<ChartWidget> {
  const hol = await C.holidaysOf(s);
  const end = s.period.cur.to;
  const long = daysBetween(s.period.cur.from, end) >= 7;
  const mon = shiftIso(end, -((weekday(end) + 6) % 7));
  const days = long ? eachDay(s.period.cur).filter((d) => !C.offDay(d, hol)).slice(-26) : Array.from({ length: 6 }, (_, i) => shiftIso(mon, i));
  const prevDays = long ? eachDay(s.period.prev).filter((d) => !C.offDay(d, hol)) : Array.from({ length: 6 }, (_, i) => shiftIso(mon, i - 7));
  const [ts, pts, staff] = await Promise.all([C.timesheetsIn(s, { from: days[0], to: days[days.length - 1] }), C.timesheetsIn(s, { from: prevDays[0], to: prevDays[prevDays.length - 1] }), C.staffOf(s)]);
  const sum = (rows: C.Ts[]) => { const m = new Map<string, number>(); for (const e of rows) m.set(`${e.employeeId}|${e.day}`, (m.get(`${e.employeeId}|${e.day}`) ?? 0) + e.minutes); return m; };
  const by = sum(ts);
  const pby = sum(pts);
  const rows = staff.filter((e) => days.some((d) => by.has(`${e.id}|${d}`)));
  const cellAvg = (m: Map<string, number>, ds: string[]) => { const v = [...m].filter(([k]) => ds.includes(k.split("|")[1])).map(([, x]) => x / 60); return v.length ? round(v.reduce((a, b) => a + b, 0) / v.length, 1) : null; };
  const a = cellAvg(by, days);
  const pa = cellAvg(pby, prevDays);
  const dow = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  return {
    title: "Weekly Workload Intensity (hrs)", legend: { text: `${long ? "Avg" : "Week avg"} ${a ?? "—"} vs ${long ? "prev" : "last wk"} ${pa ?? "—"}` },
    chart: rows.length ? { type: "heat", mode: "scale", rgb: BLUE.rgb, unit: "hrs", rows: rows.map((e) => e.name), cols: days.map((d) => (long ? d.slice(8) : dow(d))), values: rows.map((e) => days.map((d) => { const m = by.get(`${e.id}|${d}`); return m ? hrs(m) : null; })) } : { type: "empty", text: "No hours booked in these days." },
    detail: { title: "Hours booked per employee and day", columns: ["Employee", ...days.map(dayMonth)], rows: rows.map((e) => [e.full, ...days.map((d) => hrs(by.get(`${e.id}|${d}`) ?? 0))]) },
  };
}
/** With nothing given in the period there is no bar to draw: say so, with the comparison figure. */
async function cTasks(s: Scope): Promise<ChartWidget> {
  const w = { ...blue(await CHART_FNS.tasks(s)), title: "Tasks Assigned vs Tasks Completed" };
  if (w.chart.type !== "columns" || w.chart.series.some((x) => x.values.some((v) => v > 0))) return w;
  const done = (w.chart.ticks ?? []).reduce((a, b) => a + b, 0);
  return { ...w, legend: null, chart: { type: "empty", text: `No task was given in this period. ${vs(s)}: ${num(done)} completed of the tasks given then.` } };
}
async function cOnTimeDonut(s: Scope): Promise<ChartWidget> {
  const w = { ...(await CHART_FNS.ontimedonut(s)), title: "On-time vs Late Task Completion" };
  if (w.chart.type !== "donut") return w;
  return { ...w, chart: { ...w.chart, slices: w.chart.slices.map((x, i) => ({ ...x, color: i === 0 ? BLUE.main : "#fca5b5" })) } };
}
async function cOnTimeTrend(s: Scope): Promise<ChartWidget> {
  const [b, tasks] = await Promise.all([trendBuckets(s), C.tasksOf(s)]);
  const rate = (days: string[] | null) => { if (!days) return null; const f = tasks.filter((t) => t.done && t.due && days.includes(t.done)); return f.length ? Math.round((f.filter(C.onTime).length / f.length) * 100) : null; };
  const points = b.labels.map((label, i) => ({ label, value: rate(b.cur[i]), prev: rate(b.prev[i]) }));
  return {
    title: "On-time Completion Trend (%)", legend: { text: "— Selected period  ┄ Previous period" },
    chart: points.some((x) => x.value != null || x.prev != null) ? { type: "line", points, color: BLUE.main, unit: "%", max: 100, prevColor: "#6b7280" } : { type: "empty", text: "No task with a due date was finished in these days." },
  };
}
async function cHoursPerTask(s: Scope): Promise<ChartWidget> {
  const ts = await C.tsWide(s);
  const g = C.byWorkType(C.taskTime(ts, s.period.cur).rows).slice(0, 6);
  const pg = new Map(C.byWorkType(C.taskTime(ts, s.period.prev).rows).map((x) => [x.name, round(x.minutes / 60 / x.tasks, 1)]));
  return {
    title: "Average Hours per Task by Work Type", legend: tickLegend(s),
    chart: g.length ? { type: "columns", categories: g.map((x) => x.name), series: [{ name: "Avg hrs / task", color: BLUE.main, values: g.map((x) => round(x.minutes / 60 / x.tasks, 1)) }], ticks: g.map((x) => pg.get(x.name) ?? 0), labels: 0, unit: "hrs" } : { type: "empty", text: "No time was booked on tasks in this period." },
    detail: { title: "Hours booked on tasks, by type of work", note: "Only timesheet entries linked to a task are counted.", columns: ["Type of work", "Tasks", "Hours", "Avg hrs / task"], rows: C.byWorkType(C.taskTime(ts, s.period.cur).rows).map((x) => [x.name, x.tasks, round(x.minutes / 60, 1), round(x.minutes / 60 / x.tasks, 1)]) },
  };
}
async function cScorecard(s: Scope): Promise<ChartWidget> {
  const w = await CHART_FNS.scorecard(s);
  return { ...w, legend: { text: "colour = good / watch / bad" }, chart: w.chart.type === "table" ? { ...w.chart, columns: ["Employee", "Done", "On-time", "Overdue", "Hours", "Util."] } : w.chart };
}
async function cClientSplit(s: Scope): Promise<ChartWidget> {
  const [ts, staff] = await Promise.all([C.tsWide(s), C.staffMap(s)]);
  const cur = ts.filter((e) => e.client && inRange(e.day, s.period.cur));
  const pm = C.clientHours(ts, s.period.prev);
  const top = [...C.clientHours(ts, s.period.cur)].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);
  const people = new Map<string, number>();
  for (const e of cur) if (top.includes(e.client!)) people.set(e.employeeId, (people.get(e.employeeId) ?? 0) + e.minutes);
  const tp = [...people].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
  const h = (client: string, test: (id: string) => boolean) => hrs(cur.filter((e) => e.client === client && test(e.employeeId)).reduce((a, e) => a + e.minutes, 0));
  const stacks = [...tp.map((id, i) => ({ name: staff.get(id)?.name ?? "—", color: PARTS[i], values: top.map((c) => h(c, (x) => x === id)) })), { name: "Others", color: PARTS[3], values: top.map((c) => h(c, (x) => !tp.includes(x))) }].filter((x) => x.values.some((v) => v > 0));
  return {
    title: "Client Hours Split by Team Member", legend: tickLegend(s),
    chart: top.length ? { type: "stackedHbars", categories: top, stacks, ticks: top.map((c) => hrs(pm.get(c) ?? 0)) } : { type: "empty", text: "No client hours were booked in this period." },
    detail: { title: "Client hours by team member", columns: ["Client", "Team member", "Hours"], rows: top.flatMap((c) => [...new Set(cur.filter((e) => e.client === c).map((e) => e.employeeId))].map((id) => [c, staff.get(id)?.full ?? "—", h(c, (x) => x === id)])) },
  };
}
async function cServiceDonut(s: Scope): Promise<ChartWidget> {
  const w = await CHART_FNS.service(s);
  return w.chart.type === "donut" ? { ...w, chart: { ...w.chart, slices: w.chart.slices.map((x, i) => ({ ...x, color: x.label === "Others" ? "#cbd5e1" : CATEGORICAL[i % CATEGORICAL.length] })) } } : w;
}
async function cWorkTypes(s: Scope): Promise<ChartWidget> {
  const ts = await C.tsWide(s);
  const cur = ts.filter((e) => inRange(e.day, s.period.cur));
  const byService = (rows: C.Ts[]) => { const m = new Map<string, number>(); for (const e of rows) m.set(e.service, (m.get(e.service) ?? 0) + e.minutes); return m; };
  const sm = byService(cur);
  const pm = byService(ts.filter((e) => inRange(e.day, s.period.prev)));
  const services = [...sm].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k);
  const wt = new Map<string, number>();
  for (const e of cur) if (services.includes(e.service)) wt.set(e.workType, (wt.get(e.workType) ?? 0) + e.minutes);
  const topWt = [...wt].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
  const h = (svc: string, test: (w: string) => boolean) => hrs(cur.filter((e) => e.service === svc && test(e.workType)).reduce((a, e) => a + e.minutes, 0));
  const stacks = [...topWt.map((name, i) => ({ name, color: PARTS[i], values: services.map((sv) => h(sv, (x) => x === name)) })), { name: "Other work", color: PARTS[3], values: services.map((sv) => h(sv, (x) => !topWt.includes(x))) }].filter((x) => x.values.some((v) => v > 0));
  return {
    title: "Time Spent by Type of Work (hrs)", legend: tickLegend(s),
    chart: services.length ? { type: "stackedColumns", categories: services, stacks, ticks: services.map((sv) => hrs(pm.get(sv) ?? 0)) } : { type: "empty", text: "No hours were booked in this period." },
    detail: { title: "Hours by service and type of work", note: "The service is taken from the type of work and the description of each entry (timesheets are not linked to a client service).", columns: ["Service", "Type of work", "Hours"], rows: services.flatMap((sv) => [...new Set(cur.filter((e) => e.service === sv).map((e) => e.workType))].map((w) => [sv, w, h(sv, (x) => x === w)])) },
  };
}
async function cEngagement(s: Scope): Promise<ChartWidget> {
  const e = await C.engagementsOf(s);
  const group = (r: Range) => { const m = new Map<string, { days: number[]; exp: number | null }>(); for (const x of C.closedIn(e, r)) (m.get(x.service) ?? m.set(x.service, { days: [], exp: x.expected }).get(x.service)!).days.push(x.days!); return m; };
  const c = [...group(s.period.cur)];
  const p = group(s.period.prev);
  const closedEver = e.filter((x) => x.done).length;
  return {
    title: "Engagement Completion Time (days)", legend: tickLegend(s),
    chart: c.length ? { type: "columns", categories: c.map(([k]) => k), series: [{ name: "Expected", color: BLUE.light, light: true, values: c.map(([, g]) => g.exp ?? 0) }, { name: "Actual", color: BLUE.main, values: c.map(([, g]) => Math.round(avgOf(g.days)!)) }], ticks: c.map(([k]) => { const g = p.get(k); return g ? Math.round(avgOf(g.days)!) : 0; }), labels: 1, unit: "days" }
      : { type: "empty", text: closedEver ? "No engagement was closed in this period." : "No client service has been closed with a completed date yet." },
    detail: C.engDetail(C.closedIn(e, s.period.cur), "Engagements closed in the period"),
  };
}
async function cPendingAgeing(s: Scope): Promise<ChartWidget> {
  const p = await C.pendingOf(s);
  const cats = ["Client docs", "Awaiting client", "With team"] as const;
  const cat = (x: C.Pend) => (x.with === "Team" ? 2 : x.source === "Task" ? 1 : 0);
  const at = (day: string) => { const m = cats.map(() => [0, 0, 0]); for (const x of C.pendingAt(p, day)) m[cat(x)][ageBucket(daysBetween(x.raised, day), [7, 15])]++; return m; };
  const c = at(s.period.cur.to);
  const pv = at(s.period.prev.to);
  const any = c.flat().some((v) => v > 0) || pv.flat().some((v) => v > 0);
  return {
    title: "Pending Work by Category and Ageing", legend: tickLegend(s),
    chart: any ? { type: "stackedColumns", categories: [...cats], stacks: ["0-7 days", "8-15 days", "15+ days"].map((name, i) => ({ name, color: AGEING[i], values: c.map((x) => x[i]) })), ticks: pv.map((x) => x[0] + x[1] + x[2]) } : { type: "empty", text: "Nothing is pending with clients or the team." },
    detail: C.pendDetail(C.pendingAt(p, s.period.cur.to), s.period.cur.to),
  };
}
async function cDelayed(s: Scope): Promise<ChartWidget> {
  const [e, p] = await Promise.all([C.engagementsOf(s), C.pendingOf(s)]);
  const day = s.period.cur.to;
  const c = C.delayedAt(e, day).sort((a, b) => a.due!.localeCompare(b.due!)).slice(0, 10);
  const prevSet = new Set(C.delayedAt(e, s.period.prev.to).map((x) => `${x.client}|${x.service}|${x.due}`));
  return {
    title: "Delayed Engagements Overview (days late)", legend: tickLegend(s),
    chart: c.length ? { type: "hbars", categories: c.map((x) => `${x.client} - ${x.service}`), values: c.map((x) => daysBetween(x.due!, day)), ticks: c.map((x) => (prevSet.has(`${x.client}|${x.service}|${x.due}`) ? daysBetween(x.due!, s.period.prev.to) : 0)), color: BLUE.main, unit: "days" }
      : { type: "empty", text: e.some((x) => x.due) ? "No engagement is past its due date." : "No client service has a due date entered yet, so none can show as delayed." },
    detail: C.delayDetail(C.delayedAt(e, day), p, day, e.filter((x) => x.due).length),
  };
}
async function cUnallocated(s: Scope): Promise<ChartWidget> {
  const tasks = await C.tasksOf(s);
  const c = C.unallocatedAt(tasks, s.period.cur.to).sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
  const tone = (p: string): Status => (p === "HIGH" ? "BAD" : p === "MEDIUM" ? "WATCH" : "GOOD");
  return {
    title: "Unallocated Tasks Register", legend: { text: `${plural(c.length, "task")} without owner` },
    chart: c.length ? { type: "table", scroll: true, columns: ["Task", "Client", "Due", "Priority"], rows: c.map((t) => ({ cells: [t.title, t.client, t.due ? dayMonth(t.due) : "—", t.priority === "MEDIUM" ? "Med" : t.priority[0] + t.priority.slice(1).toLowerCase()], tones: [null, null, t.due && t.due < s.period.cur.to ? "BAD" : null, tone(t.priority)] })) } : { type: "empty", text: "Every open task has an owner." },
  };
}
/** Filed / missing / leave-or-off per employee and working day (the last 8 working days, or the period). */
async function cMissingCal(s: Scope): Promise<ChartWidget> {
  const hol = await C.holidaysOf(s);
  const long = daysBetween(s.period.cur.from, s.period.cur.to) >= 7;
  let days: string[];
  if (long) days = eachDay(s.period.cur).filter((d) => !C.offDay(d, hol)).slice(-26);
  else { days = [C.offDay(s.period.cur.to, hol) ? prevWorkingDay(s.period.cur.to, hol) : s.period.cur.to]; while (days.length < 8) days.unshift(prevWorkingDay(days[0], hol)); }
  const r = { from: days[0], to: days[days.length - 1] };
  const [{ present, missing }, staff, leave, att] = await Promise.all([missing2(s, r), C.staffOf(s), C.leaveOf(s), C.attendanceIn(s, r)]);
  const pres = new Set(present.map((a) => `${a.employeeId}|${a.day}`));
  const miss = new Set(missing.map((a) => `${a.employeeId}|${a.day}`));
  const away = new Set(att.filter((a) => a.status === "ABSENT" || a.status === "LEAVE").map((a) => `${a.employeeId}|${a.day}`));
  const value = (id: string, d: string, joined: string | null, exit: string | null) => {
    if ((joined && d < joined) || (exit && d > exit)) return null;
    const k = `${id}|${d}`;
    if (miss.has(k)) return 1;
    if (pres.has(k)) return 0;
    if ((leave.get(id)?.get(d) ?? 0) >= 1 || away.has(k)) return 2;
    return d === s.period.today ? 3 : null;
  };
  const rows = staff.filter((e) => days.some((d) => pres.has(`${e.id}|${d}`)));
  return {
    title: "Missing Timesheet Days (calendar)", legend: { text: "Green = filed · Red = missing · Grey = leave / off" },
    chart: rows.length ? { type: "heat", mode: "calendar", rows: rows.map((e) => e.name), cols: days.map((d) => (d === s.period.today && !long ? "Today" : String(Number(d.slice(8))))), values: rows.map((e) => days.map((d) => value(e.id, d, e.joined, e.exit))) } : { type: "empty", text: "Nobody was marked present in these days." },
  };
}
async function cStages(s: Scope): Promise<ChartWidget> {
  const w = await CHART_FNS.stages(s);
  return w.chart.type === "funnel" ? { ...w, chart: { ...w.chart, color: BLUE.main, shades: [BLUE.main, BLUE.mid, "#9fb0fb"], prevLabel: prevWord(s) } } : w;
}
async function cExceptions(s: Scope): Promise<ChartWidget> {
  const w = blue(await CHART_FNS.exceptions(s));
  if (w.chart.type !== "columns") return w;
  const keep = [0, 1, 2, 3, 5]; // Late, Absent, Auto-abs., No mark-out, No EOD (the design has no "No plan" column)
  const ch = w.chart;
  return { ...w, chart: { ...ch, categories: keep.map((i) => ch.categories[i]), series: ch.series.map((x) => ({ ...x, values: keep.map((i) => x.values[i]) })), ticks: ch.ticks ? keep.map((i) => ch.ticks![i]) : undefined } };
}
async function cLateTrend(s: Scope): Promise<ChartWidget> {
  const b = await trendBuckets(s);
  const ex = await C.exceptionsIn(s, span(b));
  const count = (days: string[] | null) => (days ? ex.late.filter((a) => days.includes(a.day)).length : null);
  const points = b.labels.map((label, i) => ({ label, value: count(b.cur[i]), prev: count(b.prev[i]) }));
  return { title: "Late Arrivals Trend", legend: { text: "— Selected period  ┄ Previous period" }, chart: { type: "line", points, color: BLUE.main, prevColor: "#6b7280" } };
}
async function cPenaltyEmp(s: Scope): Promise<ChartWidget> {
  const [c, p, staff] = await Promise.all([fines2(s, s.period.cur), fines2(s, s.period.prev), C.staffMap(s)]);
  const by = (f: Fine2[]) => { const m = new Map<string, number>(); for (const x of f) m.set(x.employeeId, (m.get(x.employeeId) ?? 0) + x.amount); return m; };
  const cm = by(c);
  const pm = by(p);
  const ids = [...new Set([...cm.keys(), ...pm.keys()])].sort((a, b) => (cm.get(b) ?? 0) - (cm.get(a) ?? 0) || (pm.get(b) ?? 0) - (pm.get(a) ?? 0)).slice(0, 14);
  return {
    title: "Estimated Penalty Amount (₹)", legend: tickLegend(s),
    chart: ids.length ? { type: "columns", categories: ids.map((k) => staff.get(k)?.name ?? "—"), series: [{ name: "₹", color: BLUE.main, values: ids.map((k) => cm.get(k) ?? 0) }], ticks: ids.map((k) => pm.get(k) ?? 0), labels: 0, unit: "₹" } : { type: "empty", text: "No penalty in this period or the one before." },
    detail: penaltyDetail(c, staff),
  };
}
async function cPenaltyTypes(s: Scope): Promise<ChartWidget> {
  const [c, p] = await Promise.all([fines2(s, s.period.cur), fines2(s, s.period.prev)]);
  const colors = [BLUE.main, "#f59e0b", "#14b8a6", "#ec4899", "#8b5cf6"];
  const slices = PENALTY_KINDS.map((k, i) => { const v = fineSum(c.filter((x) => x.kind === k)); const pv = fineSum(p.filter((x) => x.kind === k)); return { k, v, d: v - pv, color: colors[i] }; }).filter((x) => x.v > 0);
  const total = fineSum(c);
  return {
    title: "Penalties by Type", legend: { text: `vs ${vs(s)}` },
    chart: total ? { type: "donut", pie: true, center: inr(total), centerSub: "estimated", valueText: slices.map((x) => inr(x.v)), slices: slices.map((x) => ({ label: x.k, value: x.v, color: x.color, deltaPts: null, deltaText: x.d === 0 ? "₹0" : inr(Math.abs(x.d)), up: x.d === 0 ? undefined : x.d > 0 })) } : { type: "empty", text: "No penalty in this period." },
  };
}

export const CHARTS2 = {
  // page 1
  gauge: cGauge,
  hours: async (s: Scope) => blue(await CHART_FNS.hours(s)),
  workload: cWorkload,
  weekheat: cWeekHeat,
  utillimits: async (s: Scope) => blue(await CHART_FNS.utillimits(s)),
  tasks: cTasks,
  ontimedonut: cOnTimeDonut,
  ontimetrend: cOnTimeTrend,
  hourspertask: cHoursPerTask,
  ageing: async (s: Scope) => blue(await CHART_FNS.ageing(s)),
  scorecard: cScorecard,
  top10clients: async (s: Scope) => blue(await CHART_FNS.top10clients(s)),
  // page 2
  clientsplit: cClientSplit,
  service: cServiceDonut,
  worktypes: cWorkTypes,
  engagement: cEngagement,
  pendingageing: cPendingAgeing,
  delayed: cDelayed,
  approvals: async (s: Scope) => ({ ...blue(await CHART_FNS.approvalsbytype(s)), title: "Pending Approvals by Type and Ageing" }),
  unallocated: cUnallocated,
  missingcal: cMissingCal,
  stages: cStages,
  checkers: async (s: Scope) => blue(await CHART_FNS.checkers(s)),
  exceptions: cExceptions,
  latetrend: cLateTrend,
  penaltyemp: cPenaltyEmp,
  penaltytype: cPenaltyTypes,
} as const satisfies Record<string, (s: Scope) => Promise<ChartWidget>>;
export type Chart2Id = keyof typeof CHARTS2;
export const PAGE1_CHARTS: Chart2Id[] = ["gauge", "hours", "workload", "weekheat", "utillimits", "tasks", "ontimedonut", "scorecard", "ontimetrend", "hourspertask", "ageing", "top10clients"];
export const PAGE2_CHARTS: Chart2Id[] = ["clientsplit", "service", "worktypes", "engagement", "pendingageing", "delayed", "approvals", "unallocated", "missingcal", "stages", "checkers", "exceptions", "latetrend", "penaltyemp", "penaltytype"];

/** Today's minute of day in the firm's timezone (used by the page to say whether the evening summary is due). */
export const nowMinute = (tz: string) => minutesOfDayInTz(new Date(), tz);
export const todayIn = (tz: string) => isoDateInTz(new Date(), tz);
