// Compliance due-date rules and automatic task dates (client's "Compliance Rules" workbook, Dec 2026).
//
//   statutory due  — from the compliance's due-date rule, e.g. "20th of next month" (an extension, when the
//                    government notifies one, replaces it for that period);
//   internal due   — statutory due − 2 days (firm setting), moved back to the previous working day;
//   task date      — the day the task is created. The date entered on the client's compliance is the FIRST
//                    task date; every later period's task is created the same number of days before its due
//                    date (so "3 July for the 10 July due" repeats as 3 Aug, 3 Sep …), moved back to the
//                    previous working day if it is a Sunday or an office holiday.
//
// Pure (no database): used by the client form's live preview, the dashboard calendar and the task generator.

import { z } from "zod";

const DAY = 86_400_000;
const day = z.number().int().min(1).max(31);
const month = z.number().int().min(1).max(12);

export const scheduleSchema = z.discriminatedUnion("kind", [
  /** Period = a month; due on `day` of the next month. `overrides`: another day for one period month (March TDS: 30 April). */
  z.object({ kind: z.literal("monthly"), day, skipQuarterEnd: z.boolean().optional(), overrides: z.array(z.object({ month, day })).optional() }),
  /** Period = a quarter of the financial year; due on `day` of the `monthsAfter`-th month after it ends. */
  z.object({
    kind: z.literal("quarterly"), day, monthsAfter: z.number().int().min(1).max(3).default(1),
    q4: z.object({ monthsAfter: z.number().int().min(1).max(3), day }).optional(),
    /** GSTR-3B QRMP: the 22nd for clients of the southern / western states, `day` (24th) for the rest. */
    stateGroups: z.boolean().optional(),
  }),
  /** Period = Apr–Sep / Oct–Mar; due on `day` of the `monthsAfter`-th month after it ends. */
  z.object({ kind: z.literal("half-yearly"), day, monthsAfter: z.number().int().min(1).max(3).default(1) }),
  /** Period = a financial year Y-(Y+1); due on `day`/`month` of year Y + `yearOffset`; every `everyYears` years. */
  z.object({ kind: z.literal("annual"), month, day, yearOffset: z.number().int().min(0).max(2), everyYears: z.number().int().min(1).max(5).optional(), /** An optional compliance whose tasks still come every year without a date (IEC, S.No. 216). */ auto: z.boolean().optional() }),
  /** Fixed dates in each financial year (advance tax: 15 Jun / Sep / Dec / Mar). */
  z.object({ kind: z.literal("fixed"), dates: z.array(z.object({ month, day, label: z.string().max(40) })).min(1).max(12) }),
  /** Date-based ROC forms: due `days` after the AGM date entered for the company (30 Sep assumed when none). */
  z.object({ kind: z.literal("agm"), days: z.number().int().min(1).max(366) }),
  /** One-time: due `months` + `days` after the event date entered (order, request, expiry …). */
  z.object({ kind: z.literal("event"), days: z.number().int().min(0).max(366).default(0), months: z.number().int().min(0).max(24).default(0), dateLabel: z.string().min(2).max(60) }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;
export type ScheduleKind = Schedule["kind"];

export function parseSchedule(v: unknown): Schedule | null {
  const r = scheduleSchema.safeParse(v);
  return r.success ? r.data : null;
}

// ------------------------------------------------------------------ dates (UTC midnight = a calendar day)

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const fromIso = (s: string) => new Date(`${s}T00:00:00.000Z`);
const yy = (y: number) => pad(y % 100);

/** A calendar day; month may run past 12 (rolls into the next year); the day is kept within the month (31 → 30 Apr). */
export function ymd(y: number, m: number, d: number): Date {
  const yr = y + Math.floor((m - 1) / 12);
  const mo = ((m - 1) % 12 + 12) % 12;
  const last = new Date(Date.UTC(yr, mo + 1, 0)).getUTCDate();
  return new Date(Date.UTC(yr, mo, Math.min(d, last)));
}
export const plusDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
export const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / DAY);
const addMonths = (d: Date, n: number) => ymd(d.getUTCFullYear(), d.getUTCMonth() + 1 + n, d.getUTCDate());

/** Financial year (April–March) a day falls in, by its starting calendar year. */
export const fyStartOf = (d: Date) => (d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1);
export const fyLabel = (y: number) => `FY ${y}-${yy(y + 1)}`;

/** Sunday or an office holiday ("YYYY-MM-DD" in `holidays`). */
export function isOffDay(d: Date, holidays: ReadonlySet<string> = new Set()) {
  return d.getUTCDay() === 0 || holidays.has(iso(d));
}
/** The day itself if it is a working day, else the working day before it (Sunday / holiday rule of the sheet). */
export function previousWorkingDay(d: Date, holidays: ReadonlySet<string> = new Set()) {
  let x = d;
  for (let i = 0; i < 30 && isOffDay(x, holidays); i++) x = plusDays(x, -1);
  return x;
}

// ------------------------------------------------------------------ periods

export type Period = { key: string; label: string; due: Date; fy: number };

/** GSTR-3B (QRMP) is due on the 22nd for these GST state codes, on the 24th for the others (Delhi: 24th). */
export const GROUP_22_STATE_CODES = new Set(["22", "23", "24", "25", "26", "27", "29", "30", "31", "32", "33", "34", "35", "36", "37"]);

const QUARTERS = [
  { q: 1, months: "Apr–Jun", endMonth: 6, endYearOffset: 0 },
  { q: 2, months: "Jul–Sep", endMonth: 9, endYearOffset: 0 },
  { q: 3, months: "Oct–Dec", endMonth: 12, endYearOffset: 0 },
  { q: 4, months: "Jan–Mar", endMonth: 3, endYearOffset: 1 },
];

/** Every period of financial year `fy` (April fy – March fy+1), with its statutory due date. */
export function periodsOfYear(s: Schedule, fy: number, stateCode?: string | null): Period[] {
  const fyKey = `FY${fy}-${yy(fy + 1)}`;
  switch (s.kind) {
    case "monthly": {
      const out: Period[] = [];
      for (let i = 0; i < 12; i++) {
        const m = ((3 + i) % 12) + 1; // Apr … Mar
        const y = m >= 4 ? fy : fy + 1;
        if (s.skipQuarterEnd && m % 3 === 0) continue;
        const d = s.overrides?.find((o) => o.month === m)?.day ?? s.day;
        out.push({ key: `${y}-${pad(m)}`, label: `${MONTHS[m - 1]}-${y}`, due: ymd(y, m + 1, d), fy });
      }
      return out;
    }
    case "quarterly":
      return QUARTERS.map((q) => {
        const y = fy + q.endYearOffset;
        const rule = q.q === 4 && s.q4 ? s.q4 : { monthsAfter: s.monthsAfter, day: s.day };
        const d = s.stateGroups && stateCode && GROUP_22_STATE_CODES.has(stateCode) ? 22 : rule.day;
        return { key: `${fyKey}-Q${q.q}`, label: `${q.months} ${y}`, due: ymd(y, q.endMonth + rule.monthsAfter, d), fy };
      });
    case "half-yearly":
      return [
        { key: `${fyKey}-H1`, label: `Apr–Sep ${fy}`, due: ymd(fy, 9 + s.monthsAfter, s.day), fy },
        { key: `${fyKey}-H2`, label: `Oct ${fy}–Mar ${fy + 1}`, due: ymd(fy + 1, 3 + s.monthsAfter, s.day), fy },
      ];
    case "annual":
      return [{ key: fyKey, label: fyLabel(fy), due: ymd(fy + s.yearOffset, s.month, s.day), fy }];
    case "fixed":
      return s.dates.map((x, i) => ({ key: `${fyKey}-${i + 1}`, label: `${x.label} · ${fyLabel(fy)}`, due: ymd(x.month >= 4 ? fy : fy + 1, x.month, x.day), fy }));
    case "agm":
    case "event":
      return [];
  }
}

/** Statutory due dates in [from, to] of a periodic rule (not AGM / event), earliest first. */
export function periodsBetween(s: Schedule, from: Date, to: Date, stateCode?: string | null): Period[] {
  const out: Period[] = [];
  for (let fy = fyStartOf(from) - 3; fy <= fyStartOf(to) + 1; fy++) {
    for (const p of periodsOfYear(s, fy, stateCode)) if (p.due >= from && p.due <= to) out.push(p);
  }
  return out.sort((a, b) => a.due.getTime() - b.due.getTime());
}

// ------------------------------------------------------------------ the plan for one client's compliance

export type Occurrence = {
  key: string;
  label: string;
  /** Statutory due date (an extension, if any, applied). */
  due: Date;
  /** Due date before any extension. */
  originalDue: Date;
  internalDue: Date;
  taskDate: Date;
  /** false = waits for a date (AGM, event, optional or once-in-N-years rule): shown on calendars, no task is created. */
  scheduled: boolean;
};

export type PlanInput = {
  schedule: Schedule;
  /** The date entered on the client's compliance: first task date (periodic), AGM date or event date. */
  startDate: Date | null;
  /** Firm's "task created N days before due" — used when no date is entered, and for AGM / event rules. */
  leadDays: number;
  /** Firm's "internal due = statutory due − N days". */
  internalDays: number;
  holidays?: ReadonlySet<string>;
  /** First two digits of the client's GSTIN (22nd / 24th group of GSTR-3B QRMP). */
  stateCode?: string | null;
  /** Government extensions: period key → new due date. */
  extensions?: ReadonlyMap<string, Date>;
  /** Without a date entered, periods follow the rule and are scheduled (see `automaticWithoutDate`). */
  automatic?: boolean;
};

/**
 * Client, 12 Dec 2026: compliances ticked for a client reach the to-do list by themselves, also when no first
 * task date was entered. The date only moves the first task. It stays necessary where the rule alone cannot
 * say when: an AGM or event date, a rule once in several years, and compliances that are optional.
 */
export const automaticWithoutDate = (s: Schedule, isOptional: boolean) => isPeriodic(s) && (!isOptional || (s.kind === "annual" && !!s.auto)) && !(s.kind === "annual" && (s.everyYears ?? 1) > 1);

/** Days given for a return whose statutory date has already passed when its task is made. */
export const LATE_TARGET_DAYS = 7;
/**
 * Internal due date of a task created after its rule's task date (the compliance was ticked late): a day already
 * gone would make it overdue at once, so it moves to the last working day before the statutory date (today
 * included), else to the statutory date itself. When that has passed too (a tax audit of 30 Sep given out on
 * 19 Dec) the work gets a target a week ahead; the statutory date is shown next to it (client, 26 Dec 2026).
 */
export function lateInternalDue(o: Pick<Occurrence, "due" | "internalDue">, today: Date, holidays: ReadonlySet<string> = new Set()): Date {
  if (o.internalDue > today) return o.internalDue;
  const eve = previousWorkingDay(plusDays(o.due, -1), holidays);
  if (eve >= today) return eve;
  if (o.due >= today) return o.due;
  const target = previousWorkingDay(plusDays(today, LATE_TARGET_DAYS), holidays);
  return target > today ? target : plusDays(today, LATE_TARGET_DAYS);
}

const isPeriodic = (s: Schedule) => s.kind !== "agm" && s.kind !== "event";

function finish(p: Period, taskDate: Date, input: PlanInput, scheduled: boolean): Occurrence {
  const h = input.holidays ?? new Set<string>();
  const due = input.extensions?.get(p.key) ?? p.due;
  let internalDue = previousWorkingDay(plusDays(due, -input.internalDays), h);
  // The internal due date never comes before the task is created (a task entered late is due the same day).
  if (internalDue < taskDate) internalDue = taskDate <= due ? taskDate : due;
  return { key: p.key, label: p.label, due, originalDue: p.due, internalDue, taskDate, scheduled };
}

/** The first period handled from the entered date: the earliest whose statutory due date is on or after it. */
export function firstPeriod(input: PlanInput): Period | null {
  const s = input.schedule;
  if (!isPeriodic(s) || !input.startDate) return null;
  return periodsBetween(s, input.startDate, plusDays(input.startDate, 6 * 366), input.stateCode)[0] ?? null;
}

/**
 * Occurrences whose statutory due date falls in [from, to], with internal due and task dates.
 * With a date entered: periods from the first one on (every `everyYears` years for a multi-year rule).
 */
export function planOccurrences(input: PlanInput, from: Date, to: Date): Occurrence[] {
  const s = input.schedule;
  const h = input.holidays ?? new Set<string>();
  const ruleTaskDate = (due: Date) => previousWorkingDay(plusDays(due, -input.leadDays), h);

  if (s.kind === "event") {
    if (!input.startDate) return [];
    const due = plusDays(addMonths(input.startDate, s.months), s.days);
    const p: Period = { key: `E-${iso(input.startDate)}`, label: `${s.dateLabel} ${fmt(input.startDate)}`, due, fy: fyStartOf(due) };
    // A request / order starts the work at once; an expiry date is prepared for ahead of time.
    const taskDate = s.days + s.months > 0 ? input.startDate : ruleTaskDate(due);
    const o = finish(p, taskDate, input, true);
    return o.due >= from && o.due <= to ? [o] : [];
  }

  if (s.kind === "agm") {
    // No AGM date entered: 30 September is assumed (as in the sheet), for the calendars only.
    const base = input.startDate ?? ymd(fyStartOf(from) - 1, 9, 30);
    const out: Occurrence[] = [];
    for (let k = input.startDate ? 0 : -1; k < 40; k++) {
      const agm = ymd(base.getUTCFullYear() + k, base.getUTCMonth() + 1, base.getUTCDate());
      const due = plusDays(agm, s.days);
      if (due > to) break;
      const fy = fyStartOf(agm) - 1;
      const p: Period = { key: `AGM-${fy}`, label: fyLabel(fy), due, fy };
      const o = finish(p, ruleTaskDate(due), input, !!input.startDate);
      if (o.due >= from) out.push(o);
    }
    return out;
  }

  if (!input.startDate) {
    return periodsBetween(s, from, to, input.stateCode).map((p) => finish(p, ruleTaskDate(p.due), input, !!input.automatic));
  }
  const first = firstPeriod(input);
  if (!first) return [];
  const lead = daysBetween(input.startDate, first.due);
  const every = s.kind === "annual" ? s.everyYears ?? 1 : 1;
  return periodsBetween(s, first.due, to, input.stateCode)
    .filter((p) => (p.fy - first.fy) % every === 0)
    .map((p) => finish(p, p.key === first.key ? input.startDate! : previousWorkingDay(plusDays(p.due, -lead), h), input, true))
    .filter((o) => o.due >= from);
}

/**
 * Date to suggest for a compliance not yet scheduled: the rule's task date for the earliest period whose
 * internal due date is still ahead (it may be a few days past — the task is then created at once).
 * Null for AGM / event rules, which need the AGM / event date itself.
 */
export function suggestedStartDate(input: Omit<PlanInput, "startDate">, today: Date): Date | null {
  if (!isPeriodic(input.schedule)) return null;
  const next = planOccurrences({ ...input, startDate: null }, today, plusDays(today, 6 * 366)).find((o) => o.internalDue >= today);
  return next?.taskDate ?? null;
}

// ------------------------------------------------------------------ words

const fmt = (d: Date) => `${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
export const formatDay = fmt;
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
const after = (n: number) => (n === 1 ? "month" : `${ordinal(n)} month`);

/** The rule in words, e.g. "20th of next month" or "31st of the month after the quarter (Q4: 31 May)". */
export function describeSchedule(s: Schedule): string {
  switch (s.kind) {
    case "monthly":
      return `${ordinal(s.day)} of next month${s.skipQuarterEnd ? " (months 1 & 2 of a quarter)" : ""}${s.overrides?.length ? ` (${s.overrides.map((o) => `${MONTHS[o.month - 1]}: ${o.day} ${MONTHS[o.month % 12]}`).join(", ")})` : ""}`;
    case "quarterly":
      return `${s.stateGroups ? `${ordinal(s.day)} (22nd for southern / western states)` : ordinal(s.day)} of the ${after(s.monthsAfter)} after the quarter${s.q4 ? ` (Q4: ${s.q4.day} ${MONTHS[(3 + s.q4.monthsAfter - 1) % 12]})` : ""}`;
    case "half-yearly":
      return `${ordinal(s.day)} of the ${after(s.monthsAfter)} after each half-year`;
    case "annual":
      return `${s.day} ${MONTHS[s.month - 1]}${s.yearOffset === 0 ? " in the year" : s.yearOffset === 1 ? " after the year" : " of the second year after"}${s.everyYears && s.everyYears > 1 ? `, once in ${s.everyYears} years` : ""}`;
    case "fixed":
      return s.dates.map((d) => `${d.day} ${MONTHS[d.month - 1]}`).join(" / ");
    case "agm":
      return `AGM date + ${s.days} days`;
    case "event":
      return `${s.dateLabel}${s.months ? ` + ${s.months} month${s.months === 1 ? "" : "s"}` : ""}${s.days ? ` + ${s.days} days` : s.months ? "" : " (due on that date)"}`;
  }
}

export const FREQUENCY_OF_KIND: Record<ScheduleKind, string> = {
  monthly: "Monthly", quarterly: "Quarterly", "half-yearly": "Half-Yearly", annual: "Annual", fixed: "Quarterly", agm: "Annual", event: "One-Time",
};

/** Label of the date asked for on the client's compliance. */
export function startDateLabel(s: Schedule): string {
  if (s.kind === "agm") return "AGM date";
  if (s.kind === "event") return s.dateLabel;
  return "First task date";
}
