// Daily Performance Report (/new/dashboard): the period filter and its comparison period.
// Pure code, used by the page, the widgets, the PDF print page and the 6 PM report.
//   Today      → today            vs the previous working day ("Yesterday" when it is yesterday)
//   Yesterday  → yesterday        vs the working day before it
//   This Week  → Monday … today   vs the same days of last week
//   This Month → 1st … today      vs the same days of last month
//   Custom     → from … to        vs the same number of days just before it

export type PeriodKey = "today" | "yesterday" | "week" | "month" | "custom";
export type DimKey = "all" | "1" | "2" | "3" | "4";
export type Range = { from: string; to: string };

export type Period = {
  key: PeriodKey;
  cur: Range;
  prev: Range;
  /** "Today", "Yesterday", "This Week", "This Month", "Custom". */
  label: string;
  /** Short name of the comparison period for the KPI cards: "Yesterday", "Last week", "Fri 05 Dec". */
  prevShort: string;
  /** Comparison box: "Today (09 Dec)" and "Yesterday (08 Dec)". */
  curText: string;
  prevText: string;
  /** True when the period is a single day. */
  singleDay: boolean;
  /** Today's date in the firm's timezone. */
  today: string;
};

export const PERIOD_KEYS: readonly PeriodKey[] = ["today", "yesterday", "week", "month", "custom"];
export const PERIOD_LABELS: Record<PeriodKey, string> = { today: "Today", yesterday: "Yesterday", week: "This Week", month: "This Month", custom: "Custom" };
export const DIMENSIONS = [
  { key: "1", name: "Resource Utilisation", full: "Resource Utilisation", question: "Are we using available employee capacity effectively?" },
  { key: "2", name: "Employee Productivity", full: "Employee Productivity", question: "Are employees completing their work effectively?" },
  { key: "3", name: "Client & Engagement", full: "Client & Engagement Productivity", question: "Are client engagements being handled efficiently?" },
  { key: "4", name: "Operational Efficiency", full: "Operational Efficiency", question: "Where is the practice losing time or facing problems?" },
] as const;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;
export const isIso = (v: unknown): v is string => typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
export const shiftIso = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
export const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
/** Every date from `from` to `to`, inclusive. */
export function eachDay(r: Range): string[] {
  const out: string[] = [];
  for (let d = r.from; d <= r.to && out.length < 400; d = shiftIso(d, 1)) out.push(d);
  return out;
}
const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { ...o, timeZone: "UTC" });
/** "09 Dec" */
export const dayMonth = (iso: string) => fmt(iso, { day: "2-digit", month: "short" });
/** "Fri 05 Dec" */
export const dowDayMonth = (iso: string) => fmt(iso, { weekday: "short", day: "2-digit", month: "short" }).replace(",", "");
/** "Wednesday, 09 December 2026" */
export const longDay = (iso: string) => fmt(iso, { weekday: "long", day: "2-digit", month: "long", year: "numeric" });
/** "Dec 2026" */
export const monthYear = (iso: string) => fmt(iso, { month: "short", year: "numeric" });
const rangeText = (r: Range) => (r.from === r.to ? dayMonth(r.from) : `${dayMonth(r.from)} – ${dayMonth(r.to)}`);

/** The working day before `iso` (Sundays and holidays skipped). */
export function prevWorkingDay(iso: string, holidays: ReadonlySet<string>): string {
  let d = shiftIso(iso, -1);
  for (let i = 0; i < 14 && (weekday(d) === 0 || holidays.has(d)); i++) d = shiftIso(d, -1);
  return d;
}

export function parsePeriodKey(v: unknown): PeriodKey {
  return typeof v === "string" && (PERIOD_KEYS as readonly string[]).includes(v) ? (v as PeriodKey) : "today";
}
export function parseDim(v: unknown): DimKey {
  return v === "1" || v === "2" || v === "3" || v === "4" ? v : "all";
}

/** Works out the period and its comparison. `holidays` must cover the month before today. */
export function resolvePeriod(input: { period?: unknown; from?: unknown; to?: unknown }, today: string, holidays: ReadonlySet<string>): Period {
  let key = parsePeriodKey(input.period);
  let cur: Range;
  let prev: Range;
  let prevShort: string;
  switch (key) {
    case "yesterday": {
      const y = shiftIso(today, -1);
      const p = prevWorkingDay(y, holidays);
      cur = { from: y, to: y };
      prev = { from: p, to: p };
      prevShort = dowDayMonth(p);
      break;
    }
    case "week": {
      const dow = (weekday(today) + 6) % 7; // Monday = 0
      const mon = shiftIso(today, -dow);
      cur = { from: mon, to: today };
      prev = { from: shiftIso(mon, -7), to: shiftIso(today, -7) };
      prevShort = "Last week";
      break;
    }
    case "month": {
      const start = `${today.slice(0, 7)}-01`;
      const pStart = `${shiftIso(start, -1).slice(0, 7)}-01`;
      const pEnd = shiftIso(start, -1);
      const sameDay = `${pStart.slice(0, 8)}${today.slice(8)}`;
      cur = { from: start, to: today };
      prev = { from: pStart, to: sameDay > pEnd || !isIso(sameDay) ? pEnd : sameDay };
      prevShort = "Last month";
      break;
    }
    case "custom": {
      let from = isIso(input.from) ? input.from : null;
      let to = isIso(input.to) ? input.to : null;
      if (!from || !to) { key = "today"; return resolvePeriod({ period: "today" }, today, holidays); }
      if (from > to) [from, to] = [to, from];
      if (to > today) to = today;
      if (from > to) from = to;
      if (daysBetween(from, to) > 366) from = shiftIso(to, -366);
      const len = daysBetween(from, to) + 1;
      cur = { from, to };
      prev = { from: shiftIso(from, -len), to: shiftIso(from, -1) };
      prevShort = "Previous period";
      break;
    }
    default: {
      const p = prevWorkingDay(today, holidays);
      cur = { from: today, to: today };
      prev = { from: p, to: p };
      prevShort = p === shiftIso(today, -1) ? "Yesterday" : dowDayMonth(p);
    }
  }
  const label = PERIOD_LABELS[key];
  const prevName = key === "today" ? prevShort : key === "yesterday" ? "Day before" : prevShort;
  return {
    key, cur, prev, label, prevShort: key === "yesterday" ? dowDayMonth(prev.from) : prevShort,
    curText: `${label} (${rangeText(cur)})`,
    prevText: `${prevName} (${rangeText(prev)})`,
    singleDay: cur.from === cur.to,
    today,
  };
}

/** The query string of a period + dimension (links, PDF export). */
export function periodQuery(p: { key: PeriodKey; cur: Range }, dim: DimKey): string {
  const q = new URLSearchParams();
  if (p.key !== "today") q.set("period", p.key);
  if (p.key === "custom") { q.set("from", p.cur.from); q.set("to", p.cur.to); }
  if (dim !== "all") q.set("dim", dim);
  return q.toString();
}
