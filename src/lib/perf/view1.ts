// View 1 (/new/dashboard) (client request, 17 Dec 2026, wireframe "SS Dimri Dashboard by Dimension v2"):
// the same 28 KPIs and 27 charts as View 2, grouped by the four dimensions, each in its own colour, with a
// one-line key insight and a status per section, and a "Critical Focus Areas & Action Plan" table worked
// out from the KPI statuses (rules, not AI). Plain code: no database access of its own.

import { BLUE, type Chart2Id, type Kpi2Id } from "./compute2";
import type { ChartWidget, Kpi, Status } from "./types";

export type DimNo = 1 | 2 | 3 | 4;
export type Palette = { main: string; mid: string; light: string; pale: string; band: string; rgb: string };

export const VIEW1_PALETTES: Record<DimNo, Palette> = {
  1: { main: BLUE.main, mid: BLUE.mid, light: BLUE.light, pale: BLUE.pale, band: "#e9edfd", rgb: BLUE.rgb },
  2: { main: "#0e9488", mid: "#4fc0b2", light: "#b6e5dd", pale: "#dff3ef", band: "#e2f4f0", rgb: "14,148,136" },
  3: { main: "#e8820c", mid: "#f2ae5f", light: "#f9d7ad", pale: "#fdeedb", band: "#fdf0e1", rgb: "232,130,12" },
  4: { main: "#7c4ddb", mid: "#a688e8", light: "#d8caf5", pale: "#efe8fb", band: "#f0eafb", rgb: "124,77,219" },
};

export type DimDef = {
  no: DimNo;
  title: string;
  question: string;
  /** KPI cards, in the order of the wireframe. */
  kpis: Kpi2Id[];
  /** Status summary card: "wide" = 4 counts side by side (3 columns), "tall" = a list (1 column), null = none. */
  summary: "wide" | "tall" | null;
  charts: Chart2Id[];
  page: 1 | 2;
};

export const VIEW1_DIMS: DimDef[] = [
  { no: 1, title: "Resource Utilisation", question: "Are we using available employee capacity effectively?", kpis: ["util", "gap", "under", "over"], summary: "wide", charts: ["gauge", "hours", "workload", "weekheat", "utillimits"], page: 1 },
  { no: 2, title: "Employee Productivity", question: "Are employees completing their work effectively?", kpis: ["completion", "ontime", "tasktime", "overdue", "overduerate", "teamontime"], summary: "tall", charts: ["tasks", "ontimedonut", "hourspertask", "scorecard", "ontimetrend", "ageing"], page: 1 },
  { no: 3, title: "Client & Engagement Productivity", question: "Are client engagements being handled efficiently?", kpis: ["clienthours", "topclient", "topservice", "engtime", "withinest", "pending", "pendingage"], summary: null, charts: ["top10clients", "clientsplit", "service", "worktypes", "engagement", "pendingageing"], page: 1 },
  { no: 4, title: "Operational Efficiency", question: "Where is the practice losing time or facing problems?", kpis: ["approvals", "oldestappr", "unallocated", "delayed", "delayrate", "missingdays", "missingrate", "bottleneck", "late", "absent", "penalty"], summary: "wide", charts: ["delayed", "approvals", "unallocated", "missingcal", "stages", "checkers", "exceptions", "latetrend", "penaltyemp", "penaltytype"], page: 2 },
];

/** The shorter chart titles of the wireframe. */
export const VIEW1_TITLES: Partial<Record<Chart2Id, string>> = {
  gauge: "Overall Utilisation Rate",
  hours: "Available vs Recorded Hours",
  workload: "Workload Distribution (hrs)",
  weekheat: "Weekly Workload (hrs)",
  utillimits: "Utilisation vs Limits (%)",
  tasks: "Tasks Assigned vs Done",
  ontimedonut: "On-time vs Late (%)",
  ontimetrend: "On-time Trend (%)",
  hourspertask: "Avg Hours per Task",
  ageing: "Overdue by Ageing",
  scorecard: "Productivity Scorecard",
  top10clients: "Top 10 Clients (hrs)",
  clientsplit: "Client Hours by Team",
  service: "Time by Service",
  worktypes: "Hours by Work Type",
  engagement: "Completion Time (days)",
  pendingageing: "Pending Work by Age",
  delayed: "Delayed Engagements (days)",
  approvals: "Pending Approvals by Age",
  unallocated: "Unallocated Tasks Register",
  missingcal: "Missing Timesheets (calendar)",
  stages: "Open Tasks by Stage",
  checkers: "Pending Reviews per Checker",
  exceptions: "Attendance Exceptions",
  latetrend: "Late Arrivals Trend",
  penaltyemp: "Estimated Penalty (₹)",
  penaltytype: "Penalties by Type",
};

/** A View 2 chart (blue) in the colour of its dimension, with the wireframe's title. */
export function tint(w: ChartWidget, id: Chart2Id, pal: Palette): ChartWidget {
  const title = VIEW1_TITLES[id] ?? w.title;
  if (pal.main === BLUE.main) return { ...w, title };
  const swap: [string, string][] = [[BLUE.main, pal.main], [BLUE.mid, pal.mid], [BLUE.light, pal.light], [BLUE.pale, pal.pale], ["#9fb0fb", pal.mid], [BLUE.rgb, pal.rgb]];
  let text = JSON.stringify({ ...w, title });
  for (const [a, b] of swap) text = text.split(a).join(b);
  return JSON.parse(text) as ChartWidget;
}

export type StatusCounts = Record<Status, number>;
export const countStatuses = (kpis: Kpi[]): StatusCounts => {
  const c: StatusCounts = { GOOD: 0, WATCH: 0, BAD: 0, TREND: 0 };
  for (const k of kpis) c[k.status]++;
  return c;
};

/** A section's status: BAD when bad KPIs outnumber the rest or there are three or more; WATCH when any is watch or bad. */
export function sectionStatus(kpis: Kpi[]): Status {
  const c = countStatuses(kpis);
  const rated = c.GOOD + c.WATCH + c.BAD;
  if (!rated) return "TREND";
  if (c.BAD >= 3 || c.BAD > c.GOOD + c.WATCH) return "BAD";
  if (c.BAD || c.WATCH) return "WATCH";
  return "GOOD";
}

type ById = Partial<Record<Kpi2Id, Kpi>>;
const has = (k: Kpi | undefined) => !!k && k.value !== "—";
/** " (up 3 vs Yesterday)" from a KPI's comparison. */
const change = (k: Kpi | undefined, prevWord: string) => (k?.delta && k.delta.dir !== "flat" && k.delta.text !== "—" ? ` (${k.delta.dir === "up" ? "up" : "down"} ${k.delta.text} vs ${prevWord})` : "");
const lead = (st: Status, good: string, watch: string, bad: string) => (st === "BAD" ? bad : st === "WATCH" ? watch : st === "GOOD" ? good : "");

/** The one-line "Key insight" of a section, from its own figures. */
export function insightOf(no: DimNo, k: ById, st: Status, prevWord: string): string {
  if (no === 1) {
    if (!has(k.util)) return "No working hours to measure in this period.";
    return `${lead(st, "Capacity is well used: ", "Capacity needs a look: ", "Capacity is not used well: ")}staff used ${k.util!.value} of available hours; ${k.under?.value ?? "0"} ${k.under?.sub ?? ""} are under 60% and ${k.over?.value ?? "0"} above 100%.`.replace(/\s+/g, " ");
  }
  if (no === 2) {
    const parts: string[] = [];
    if (has(k.ontime)) parts.push(`on-time completion is ${k.ontime!.value}`);
    if (k.overdue) parts.push(`${k.overdue.value} tasks are overdue${change(k.overdue, prevWord)}`);
    if (!parts.length) return "No task was due or finished in this period.";
    return `${lead(st, "Output is on track: ", "Output is slipping: ", "Output needs attention: ")}${parts.join(" and ")}.`;
  }
  if (no === 3) {
    const parts: string[] = [];
    if (k.clienthours) parts.push(`client work took ${k.clienthours.value}${change(k.clienthours, prevWord)}`);
    if (has(k.engtime)) parts.push(`engagements take ${k.engtime!.value} ${k.engtime!.sub}`.trim());
    if (k.pending) parts.push(`${k.pending.value} items are pending${has(k.pendingage) ? ` (average age ${k.pendingage!.value})` : ""}`);
    return parts.length ? `${parts.join("; ")}.`.replace(/^./, (c) => c.toUpperCase()) : "No client work was recorded in this period.";
  }
  const parts: string[] = [];
  if (k.approvals) parts.push(`${k.approvals.value} approvals waiting${has(k.oldestappr) ? ` (oldest ${k.oldestappr!.value})` : ""}`);
  if (k.unallocated) parts.push(`${k.unallocated.value} tasks with no owner`);
  if (has(k.missingrate)) parts.push(`${k.missingrate!.value} of timesheets missing`);
  return parts.length ? `${lead(st, "Operations are smooth: ", "Some blockers: ", "Main blockers: ")}${parts.join(", ")}.` : "Nothing is waiting.";
}

export type FocusRow = { area: string; detail: string; action: string; owner: string; due: string; status: Status };

/** Names (first names) of the people behind a KPI's list, e.g. the staff under 60%. */
const namesOf = (k: Kpi | undefined, n = 3) => (k?.detail?.rows ?? []).slice(0, n).map((r) => String(r[0]).split(" ")[0]).filter((x) => x && x !== "—");

/** "Critical Focus Areas & Action Plan": the KPIs in BAD or WATCH, most urgent first (BAD before WATCH, then this order), at most 5. */
export function focusAreas(k: ById): FocusRow[] {
  const low = namesOf(k.under);
  const rules: { id: Kpi2Id; also?: Kpi2Id[]; row: () => Omit<FocusRow, "status"> }[] = [
    { id: "oldestappr", also: ["approvals"], row: () => ({ area: "Pending approvals stuck", detail: `${k.approvals?.value ?? "—"} waiting, oldest ${k.oldestappr?.value ?? "—"}`, action: "Clear approvals, oldest first", owner: "You", due: "Today" }) },
    { id: "overdue", also: ["overduerate"], row: () => ({ area: "Overdue tasks", detail: `${k.overdue?.value ?? "—"} (${k.overduerate?.value ?? "—"} of open)`, action: "Review the oldest overdue tasks and set new due dates", owner: "Team Leaders", due: "This week" }) },
    { id: "unallocated", row: () => ({ area: "Unallocated tasks", detail: `${k.unallocated?.value ?? "—"} tasks with no owner`, action: low.length ? `Assign to staff below 60% utilisation (${low.join(", ")})` : "Assign each task an owner", owner: "Team Leaders", due: "Today" }) },
    { id: "missingrate", also: ["missingdays"], row: () => ({ area: "Missing timesheets", detail: `${k.missingrate?.sub ?? ""} (${k.missingrate?.value ?? "—"})`.trim(), action: "Get timesheets filled before end of day", owner: "Employees", due: "Today 6 PM" }) },
    { id: "delayrate", also: ["delayed"], row: () => ({ area: "Delayed engagements", detail: `${k.delayed?.value ?? "—"} delayed (${k.delayrate?.value ?? "—"} of active)`, action: "Agree a new date with the client; chase pending client documents", owner: "Client Handlers", due: "By Friday" }) },
    { id: "util", also: ["under", "gap"], row: () => ({ area: "Low use of capacity", detail: `${k.util?.value ?? "—"} used; ${k.under?.value ?? "0"} staff under 60%`, action: low.length ? `Give more work to ${low.join(", ")}` : "Spread work to staff with free hours", owner: "Team Leaders", due: "This week" }) },
    { id: "over", row: () => ({ area: "Overloaded staff", detail: `${k.over?.value ?? "—"} ${k.over?.sub ?? ""} above 100%`.trim(), action: "Move some of their tasks to staff with free hours", owner: "Team Leaders", due: "Today" }) },
    { id: "ontime", also: ["teamontime", "completion"], row: () => ({ area: "Late completions", detail: `${k.ontime?.value ?? "—"} finished on time`, action: "Check deadlines with each person daily", owner: "Team Leaders", due: "This week" }) },
    { id: "pendingage", row: () => ({ area: "Old pending items", detail: `${k.pending?.value ?? "—"} pending, average age ${k.pendingage?.value ?? "—"}`, action: "Chase clients for documents and replies", owner: "Client Handlers", due: "This week" }) },
    { id: "engtime", also: ["withinest"], row: () => ({ area: "Slow engagements", detail: `${k.engtime?.value ?? "—"} ${k.engtime?.sub ?? ""}`.trim(), action: "Find where closed engagements lost time", owner: "Team Leaders", due: "This week" }) },
    { id: "late", row: () => ({ area: "Late arrivals", detail: `${k.late?.value ?? "—"} ${k.late?.sub ?? ""}`.trim(), action: "Remind staff of office time", owner: "You", due: "Tomorrow" }) },
    { id: "penalty", row: () => ({ area: "Penalties building up", detail: `${k.penalty?.value ?? "—"} estimated`, action: "Tell staff what the fines are for, before payroll", owner: "You", due: "This week" }) },
  ];
  const rank = (s: Status | undefined) => (s === "BAD" ? 2 : s === "WATCH" ? 1 : 0);
  const rows = rules.map((r, i) => {
    const st = [r.id, ...(r.also ?? [])].map((id) => k[id]?.status).reduce<Status>((a, s) => (rank(s) > rank(a) ? s! : a), "GOOD");
    return { i, st, r };
  }).filter((x) => x.st !== "GOOD");
  return rows.sort((a, b) => rank(b.st) - rank(a.st) || a.i - b.i).slice(0, 5).map((x) => ({ ...x.r.row(), status: x.st }));
}
