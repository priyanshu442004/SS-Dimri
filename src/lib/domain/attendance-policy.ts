// Leave, Timing and Office Decorum Rules and Regulations (client PDF, 14 Nov 2026), as pure
// functions. One source for every screen: My attendance, Team attendance, Payroll and the
// Excel exports all score days with `scoreMonth`, so a figure never differs between pages.
//
//   §5  Office 9:30–18:30, grace till 9:45. Client-site team: reporting time fixed by the Team
//       Lead, and the length of their day (8 hours unless the Team Lead sets other hours, 25 Nov 2026).
//   §6  ≤15 min late: grace. 15 min–1 h late on 3 days in a month: half day. Over 1 h: half day.
//       One late arrival a month is excused when the Team Lead was told in the ERP beforehand.
//   §8  Leaving before 17:30 (one hour before the scheduled end) counts as a half day.
//   §9  Overtime: actual minutes from 18:46 to the time out, only with an approved request.
//   §10 One leave a month with intimation; without a request in the ERP an absence counts
//       double; Sundays and holidays inside a continuous leave count as leave; no leave in the
//       month adds two days' salary.

import { hhmmToMinutes, isoDateInTz, minutesOfDayInTz } from "@/lib/dates";

// ---------------------------------------------------------------- the schedule of a day

export type PolicyTimes = {
  officeStart: string; // "09:30"
  reportingGraceUntil: string; // "09:45"
  officeEnd: string; // "18:30"
  leavingGraceUntil: string; // "18:45"
  halfDayIfLeavingBefore: string; // "17:30"
  autoAbsentAt: string; // "12:00"
  /** Outsourcing team: length of the day from the client's opening time (540 = 9 h, 2 Dec 2026). */
  onsiteRequiredMinutes: number;
  /** Multi-client visit team: length of a day marked in or out at a client (510 = 8 h 30 min, 2 Dec 2026). */
  multiClientSiteMinutes?: number;
  /** Drivers (3 Dec 2026): usual reporting time and the regular duty (600 = 10 hours). */
  driverReportingTime?: string;
  driverDutyMinutes?: number;
};

/** Minutes of the day. `start`/`end` is the scheduled day; the rest derive from it. */
export type Schedule = {
  start: number;
  graceUntil: number;
  end: number;
  halfDayBefore: number;
  /** Overtime counts after this minute (18:45 → from 18:46). */
  overtimeAfter: number;
  /** Not marked in by now → absent (§3). */
  absentAt: number;
  site: boolean;
};

/** Where someone can mark in: the office, a client's office, or a client visit. */
export const WORK_LOCATIONS = ["OFFICE", "CLIENT_OFFICE", "CLIENT_VISIT"] as const;
export type WorkLocation = (typeof WORK_LOCATIONS)[number];
export const WORK_LOCATION_WORDS: Record<WorkLocation, string> = { OFFICE: "Office", CLIENT_OFFICE: "Client office", CLIENT_VISIT: "Client visit" };

/**
 * The places the Team Lead lets this person mark in at (Team timings "Works at", 26 Nov 2026), in the
 * usual order. Nothing set = all three, as before.
 */
export function allowedWorkLocations(set: readonly string[] | null | undefined): WorkLocation[] {
  const picked = WORK_LOCATIONS.filter((l) => set?.includes(l));
  return picked.length ? picked : [...WORK_LOCATIONS];
}

/**
 * The three teams (client, 2 Dec 2026). The value is stored as the employee's attendance profile:
 *   STANDARD      Backend team — office hours (9:30–18:30), wherever they mark in.
 *   ONSITE        Outsourcing team — the client's timing: 9 hours from the client's opening time.
 *   MULTI_CLIENT  Multi-client visit team — office hours on an office day; 8 h 30 min on a day
 *                 marked in or out at a client.
 */
export const TEAMS = ["STANDARD", "ONSITE", "MULTI_CLIENT", "DRIVER"] as const;
export type Team = (typeof TEAMS)[number];
export const TEAM_WORDS: Record<Team, string> = { STANDARD: "Backend team", ONSITE: "Outsourcing team", MULTI_CLIENT: "Multi-client visit team", DRIVER: "Driver" };
export const teamOf = (profile: string | null | undefined): Team => (TEAMS as readonly string[]).includes(profile ?? "") ? (profile as Team) : "STANDARD";

const fmtHours = (min: number) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
};

/** One line on how the team's day is worked out (forms, rules, notifications). */
export function teamHoursText(team: Team, p: PolicyTimes): string {
  const office = hhmmToMinutes(p.officeEnd) - hhmmToMinutes(p.officeStart);
  if (team === "ONSITE") return `${fmtHours(p.onsiteRequiredMinutes)} from the client's opening time`;
  if (team === "MULTI_CLIENT") return `office ${p.officeStart}–${p.officeEnd}; ${fmtHours(multiClientMinutes(p))} on a day at a client`;
  if (team === "DRIVER") return `${fmtHours(driverDuty(p))} duty from ${p.driverReportingTime ?? p.officeStart}; overtime after that`;
  return `office ${p.officeStart}–${p.officeEnd} (${fmtHours(office)})`;
}

/** The three teams as choices in a form: "Backend team — office 09:30–18:30 (9 h)". */
export const teamOptions = (p: PolicyTimes) => TEAMS.map((t) => ({ value: t, label: `${TEAM_WORDS[t]} — ${teamHoursText(t, p)}` }));

/** A driver's regular duty in minutes (10 hours unless Settings say otherwise). */
export const driverDuty = (p: PolicyTimes) => (p.driverDutyMinutes && p.driverDutyMinutes > 0 ? p.driverDutyMinutes : 600);

const multiClientMinutes = (p: PolicyTimes) => (p.multiClientSiteMinutes && p.multiClientSiteMinutes > 0 ? p.multiClientSiteMinutes : 510);

/** A client's office or a client visit (not the firm's office). */
export const isClientPlace = (loc: string | null | undefined) => loc === "CLIENT_OFFICE" || loc === "CLIENT_VISIT";

export type ScheduleOwner = {
  attendanceProfile: string;
  siteReportingTime: string | null;
  siteDayMinutes?: number | null;
  /**
   * Reporting time an administrator set for this one day ("HH:MM", 3 Dec 2026 — e.g. a driver back late
   * from the previous night's duty). The day starts then, with its usual length; nobody is late against it.
   */
  reportingOverride?: string | null;
  /**
   * The person sits at a fixed (dedicated) client with its own weekly timing (S.No. 234, 25 Dec 2026): that
   * day's opening and closing time. Lateness, early leaving, hours and overtime of the day follow it.
   */
  dayTiming?: DayTiming | null;
};
export type DayTiming = { opens: string; closes: string };

/** Has this person a client-site schedule set by the Team Lead? */
export const isSiteSchedule = (e: ScheduleOwner) => e.attendanceProfile === "ONSITE" && !!e.siteReportingTime;

/**
 * A day from its start and length. The grace, the half-day cut-off and the overtime start keep the
 * same distance from the start / end as in the office day, and the absent cut-off moves with a
 * later start (it never comes before 12:00).
 */
export function daySpan(p: PolicyTimes, start: number, length: number): Schedule {
  const officeStart = hhmmToMinutes(p.officeStart);
  const officeEnd = hhmmToMinutes(p.officeEnd);
  const grace = hhmmToMinutes(p.reportingGraceUntil) - officeStart;
  const halfDayGap = officeEnd - hhmmToMinutes(p.halfDayIfLeavingBefore);
  const otGap = hhmmToMinutes(p.leavingGraceUntil) - officeEnd;
  const absent = hhmmToMinutes(p.autoAbsentAt);
  const end = start + length;
  return {
    start,
    graceUntil: start + grace,
    end,
    halfDayBefore: end - halfDayGap,
    overtimeAfter: end + otGap,
    absentAt: Math.max(absent, absent + (start - officeStart)),
    site: start !== officeStart || end !== officeEnd,
  };
}

/**
 * Someone's working day by their team (2 Dec 2026):
 *   Backend        the office day, wherever they mark in.
 *   Outsourcing    from the client's opening time — the client they mark in at (its office opening
 *                  time), else the reporting time the Team Lead set, else the office start — for 9 hours.
 *   Multi-client   the office day; marked in or out at a client, 8 h 30 min from the start (the
 *                  client's opening time when they report straight to a client that has one).
 * `day` says where the day was marked (unknown before mark-in) and the opening time of the client
 * marked in at, if it has one.
 */
export function daySchedule(
  p: PolicyTimes,
  e: ScheduleOwner | null,
  day: { inLocation?: string | null; outLocation?: string | null; clientOpens?: string | null; clientTiming?: DayTiming | null } = {},
): Schedule {
  const officeStart = hhmmToMinutes(p.officeStart);
  const officeLength = hhmmToMinutes(p.officeEnd) - officeStart;
  const team = teamOf(e?.attendanceProfile);
  const clientOpens = isClientPlace(day.inLocation) && day.clientOpens ? hhmmToMinutes(day.clientOpens) : null;
  const override = e?.reportingOverride ? hhmmToMinutes(e.reportingOverride) : null;
  if (team === "DRIVER") {
    const usual = e?.siteReportingTime ?? p.driverReportingTime ?? p.officeStart;
    return daySpan(p, override ?? hhmmToMinutes(usual), driverDuty(p));
  }
  if (override !== null) {
    // The revised reporting time wins over the client's / office time; the day keeps its usual length.
    const usual = daySchedule(p, { ...e!, reportingOverride: null }, day);
    return daySpan(p, override, usual.end - usual.start);
  }
  // A client with a fixed weekly timing: that day's own opening and closing (S.No. 234) — for the people placed
  // there, and for a visiting team member who marks in there. The backend team keeps office hours elsewhere.
  const fixed = (team !== "STANDARD" && isClientPlace(day.inLocation) ? day.clientTiming : null) ?? e?.dayTiming ?? null;
  if (fixed) {
    const opens = hhmmToMinutes(fixed.opens);
    return daySpan(p, opens, Math.max(60, hhmmToMinutes(fixed.closes) - opens));
  }
  if (team === "ONSITE") {
    // Their client timing holds on every day (also a day they mark in at the office), as before.
    const start = clientOpens ?? (e?.siteReportingTime ? hhmmToMinutes(e.siteReportingTime) : officeStart);
    return daySpan(p, start, p.onsiteRequiredMinutes);
  }
  if (team === "MULTI_CLIENT") {
    const atClient = isClientPlace(day.inLocation) || isClientPlace(day.outLocation);
    return daySpan(p, clientOpens ?? officeStart, atClient ? multiClientMinutes(p) : officeLength);
  }
  return daySpan(p, officeStart, officeLength);
}

/**
 * At mark-out: a multi-client visit team member who marked in at the office and marks out at a
 * client works the shorter client day (8 h 30 min from the same start). Everyone else keeps the
 * day fixed at mark-in.
 */
export function scheduleAtMarkOut(p: PolicyTimes, e: ScheduleOwner | null, current: Schedule, inLocation: string | null | undefined, outLocation: string | null | undefined): Schedule {
  if (teamOf(e?.attendanceProfile) !== "MULTI_CLIENT" || isClientPlace(inLocation) || !isClientPlace(outLocation)) return current;
  return daySpan(p, current.start, multiClientMinutes(p));
}

/**
 * The schedule kept on a day's record (fixed at mark-in), or — with none recorded — the person's
 * usual day by their team (before mark-in: office or their client reporting time).
 */
export function scheduleFor(p: PolicyTimes, e: ScheduleOwner | null, recorded?: { start: string | null; end: string | null }): Schedule {
  if (recorded?.start && recorded.end) {
    const start = hhmmToMinutes(recorded.start);
    return daySpan(p, start, hhmmToMinutes(recorded.end) - start);
  }
  return daySchedule(p, e);
}

export const hhmm = (min: number) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Minutes of `d` on the calendar day `iso` (a time out after midnight runs past 1440). */
export function minutesOn(d: Date, iso: string, tz: string): number {
  const m = minutesOfDayInTz(d, tz);
  return isoDateInTz(d, tz) > iso ? m + 1440 : m;
}

// ---------------------------------------------------------------- one day

export type LateBand = "ON_TIME" | "GRACE" | "LATE" | "VERY_LATE";

export type DayTimes = {
  lateMinutes: number;
  lateBand: LateBand;
  /** Left before the scheduled end. */
  leftEarly: boolean;
  /** Left before the half-day cut-off (17:30). */
  earlyHalfDay: boolean;
  /** Minutes after 18:45 to the time out, approved or not. */
  stayedMinutes: number;
  workedMinutes: number | null;
};

/** Arrival and leaving of one worked day against its schedule. */
export function timesOfDay(rec: { timeIn: Date | null; timeOut: Date | null }, iso: string, s: Schedule, veryLateAfter: number, tz: string): DayTimes {
  const inMin = rec.timeIn ? minutesOn(rec.timeIn, iso, tz) : null;
  const outMin = rec.timeOut ? minutesOn(rec.timeOut, iso, tz) : null;
  const lateMinutes = inMin === null ? 0 : Math.max(0, inMin - s.start);
  const grace = s.graceUntil - s.start;
  const lateBand: LateBand = lateMinutes === 0 ? "ON_TIME" : lateMinutes <= grace ? "GRACE" : lateMinutes <= veryLateAfter ? "LATE" : "VERY_LATE";
  return {
    lateMinutes,
    lateBand,
    leftEarly: outMin !== null && outMin < s.end,
    earlyHalfDay: outMin !== null && outMin < s.halfDayBefore,
    stayedMinutes: outMin === null ? 0 : Math.max(0, outMin - s.overtimeAfter),
    workedMinutes: rec.timeIn && rec.timeOut ? Math.max(0, Math.round((rec.timeOut.getTime() - rec.timeIn.getTime()) / 60000)) : null,
  };
}

// ---------------------------------------------------------------- a month

export type PolicyNumbers = {
  lateArrivalsPerHalfDay: number; // 3
  lateGracePerMonth: number; // 1
  veryLateAfterMinutes: number; // 60
  paidLeavesPerMonth: number; // 1
  unrequestedAbsenceDays: number; // 2 ("double absent")
  noLeaveBonusDays: number; // 2
  overtimeMinutesPerDay: number; // minutes that make one day's pay of overtime (on an office-length day)
  /**
   * Length of the office day in minutes (540). When given, a day of another length (8 h 30 min at a
   * client) values its overtime against its own hours: overtimeMinutesPerDay × day length ÷ office day.
   */
  officeDayMinutes?: number;
  /** Days a month attendance may be marked on the person's request; each later one is a half day (25 Nov 2026). */
  requestMarksPerMonth?: number; // 3
  /** Drivers (3 Dec 2026): rupees per hour of duty beyond the regular duty, and the step overtime is counted in (60 = full hours, 30 = half hours, 1 = exact minutes). */
  driverOvertimeRate?: number; // 100
  driverOvertimeStepMinutes?: number; // 30
};

export type DayInput = {
  iso: string;
  /** Sunday or office holiday. */
  off: boolean;
  /** Within the joining / exit dates. */
  employed: boolean;
  /** After the last day counted (today before the cut-off, or a future day): only known leave matters. */
  future: boolean;
  record: { status: "PRESENT" | "ABSENT" | "LEAVE" | "HALF_DAY"; timeIn: Date | null; timeOut: Date | null; autoAbsent?: boolean; markedOnRequest?: boolean } | null;
  schedule: Schedule;
  /** Approved leave covering the day. */
  leave: { paid: boolean; halfDay: boolean; withIntimation: boolean } | null;
  /** A leave request (pending or rejected) exists for the day: an absence is then not "without intimation". */
  requested: boolean;
  /** Late intimation raised before the reporting time and not rejected (§6 warning). */
  lateIntimated: boolean;
  earlyLeaveApproved: boolean;
  overtimeApproved: boolean;
  /** Work on this Sunday / holiday approved as an extra day (tracker S.No. 82). */
  offDayWorkApproved?: boolean;
  /** The client's office was closed (approved, or on the client's holiday list, S.No. 229): the client's name. */
  clientHoliday?: string | null;
  /** The client was closed and the Team Lead gave other work: the late start is not counted against the person. */
  lateWaived?: boolean;
  /** A driver's day: overtime is every minute worked beyond the duty, counted automatically (no request), paid per hour. */
  driver?: boolean;
};

export type DayKind = "NOT_EMPLOYED" | "FUTURE" | "OFF" | "CLIENT_HOLIDAY" | "WORKED" | "HALF_DAY" | "LEAVE" | "HALF_LEAVE" | "ABSENT";

export type DayScore = {
  iso: string;
  kind: DayKind;
  times: DayTimes | null;
  /** The late arrival excused as this month's warning. */
  lateExcused: boolean;
  /** Absent without any request in the ERP: counts `unrequestedAbsenceDays`. */
  absentUnrequested: boolean;
  /** Sunday / holiday inside a continuous leave. */
  sandwiched: boolean;
  /** Leave paid from the monthly allowance. */
  paidLeave: number;
  unpaidLeave: number;
  /** Half day from leaving before 17:30 or arriving over an hour late. */
  earlyHalfDay: boolean;
  veryLateHalfDay: boolean;
  /** Left before the end without the Team Lead's permission (a flag, no deduction of its own). */
  leftEarlyUnapproved: boolean;
  overtimeMinutes: number;
  /** Stayed after 18:45 without approved overtime (not counted). */
  stayedUnapproved: number;
  /** Marked in, never marked out: hours and overtime can't be counted. */
  noTimeOut: boolean;
  /** Marked by a senior / administrator on the person's request (forgot / could not mark). */
  requestMarked: boolean;
  /** A request-marked day beyond the monthly allowance: counted as a half day. */
  requestHalfDay: boolean;
  /** Driver overtime of the day (minutes beyond the duty, in the counting step): paid in rupees per hour, not in days. */
  driverOvertimeMinutes: number;
  /** The closed client of a "Client holiday" day (paid, not leave). */
  clientHoliday?: string | null;
};

export type MonthScore = {
  days: DayScore[];
  employedDays: number;
  /** Employed days already reached (the rest of a running month is not counted yet). */
  countedDays: number;
  worked: number;
  halfDays: number;
  paidLeave: number;
  unpaidLeave: number;
  excessLeave: number;
  absent: number;
  absentUnrequested: number;
  /** Days deducted for absences (unrequested ones count double). */
  absentDaysCharged: number;
  sandwichDays: number;
  lateArrivals: number; // 15 min – 1 h
  veryLateArrivals: number; // over 1 h
  lateExcused: number;
  lateHalfDays: number;
  earlyHalfDays: number;
  overtimeMinutes: number;
  /** Approved overtime in days of pay, each day's minutes valued against that day's own length (exact, not rounded). */
  overtimeDays?: number;
  stayedUnapprovedMinutes: number;
  /** Everything unpaid, in days. */
  unpaidDays: number;
  payableDays: number;
  /** Any leave, absence or half day this month. */
  tookLeave: boolean;
  /** Days away this month for the no-leave bonus: leave (paid or not), absences and half days. */
  leaveTaken: number;
  /** Sundays / holidays worked with approval: paid as extra days (½ for a half day). */
  extraDays: number;
  /** Working days not worked because the client's office was closed: paid, not leave (S.No. 229). */
  clientHolidays?: number;
  /** Days marked on the person's request this month, and those beyond the allowance (½ day each). */
  requestMarked: number;
  requestHalfDays: number;
  /** Driver overtime of the month in minutes (already in the counting step), paid at the hourly rate. */
  driverOvertimeMinutes: number;
};

const isFullWorking = (d: DayInput) => d.record && (d.record.status === "PRESENT" || d.record.status === "HALF_DAY");

function kindOf(d: DayInput): DayKind {
  if (!d.employed) return "NOT_EMPLOYED";
  if (isFullWorking(d)) {
    if (d.leave?.halfDay) return "HALF_LEAVE";
    return d.record!.status === "HALF_DAY" ? "HALF_DAY" : "WORKED";
  }
  // The client's office is closed: paid, never leave or absent — even inside a leave the person asked for.
  if (d.clientHoliday && !d.off) return d.future ? "FUTURE" : "CLIENT_HOLIDAY";
  if (d.leave) return d.leave.halfDay ? "HALF_LEAVE" : "LEAVE";
  if (d.future) return "FUTURE";
  if (d.record?.status === "LEAVE") return "LEAVE";
  if (d.off) return "OFF";
  return "ABSENT";
}

/** Is the day a full day away from work (for the Sunday / holiday rule)? */
function away(d: DayInput | undefined): boolean | null {
  if (!d || !d.employed) return null;
  if (isFullWorking(d) || d.clientHoliday) return false;
  if (d.leave) return !d.leave.halfDay;
  if (d.record?.status === "LEAVE") return true;
  if (d.future) return null; // unknown yet
  return true; // absent / not marked
}

/**
 * Score a month. `days` must be in date order and may include a few days on each side of the
 * month (`inMonth` picks the month) so a Sunday on the edge is judged with its neighbours.
 */
export function scoreMonth(days: (DayInput & { inMonth: boolean })[], p: PolicyNumbers, tz: string): MonthScore {
  const scored: (DayScore & { inMonth: boolean; input: DayInput })[] = days.map((d) => {
    const kind = kindOf(d);
    const worked = kind === "WORKED" || kind === "HALF_DAY";
    const real = worked && d.record ? timesOfDay(d.record, d.iso, d.schedule, p.veryLateAfterMinutes, tz) : null;
    const times = real && d.lateWaived ? { ...real, lateMinutes: 0, lateBand: "ON_TIME" as const } : real;
    // A half day is already half a day; a Sunday / holiday worked has no late or early-leaving rules.
    const scoreTimes = kind === "WORKED" && !d.off ? times : null;
    const driverOt = d.driver && worked ? driverOvertime(times?.workedMinutes ?? null, d.schedule, p) : 0;
    return {
      iso: d.iso,
      kind,
      times,
      lateExcused: false,
      absentUnrequested: kind === "ABSENT" && !d.requested,
      sandwiched: false,
      paidLeave: 0,
      unpaidLeave: 0,
      earlyHalfDay: !!scoreTimes?.earlyHalfDay,
      veryLateHalfDay: scoreTimes?.lateBand === "VERY_LATE",
      leftEarlyUnapproved: !!scoreTimes && scoreTimes.leftEarly && !scoreTimes.earlyHalfDay && !d.earlyLeaveApproved,
      overtimeMinutes: d.driver ? driverOt : worked && d.overtimeApproved ? (times?.stayedMinutes ?? 0) : 0,
      stayedUnapproved: d.driver ? 0 : worked && !d.overtimeApproved ? (times?.stayedMinutes ?? 0) : 0,
      driverOvertimeMinutes: driverOt,
      clientHoliday: kind === "CLIENT_HOLIDAY" ? d.clientHoliday : null,
      noTimeOut: worked && !!d.record?.timeIn && !d.record.timeOut,
      requestMarked: worked && !!d.record?.markedOnRequest,
      requestHalfDay: false,
      inMonth: d.inMonth,
      input: d,
    };
  });

  // §10: a Sunday or holiday with a full day away on both sides counts as leave.
  for (let i = 0; i < scored.length; i++) {
    if (scored[i].kind !== "OFF") continue;
    let a = i - 1;
    while (a >= 0 && scored[a].input.off && !isFullWorking(scored[a].input)) a--;
    let b = i + 1;
    while (b < scored.length && scored[b].input.off && !isFullWorking(scored[b].input)) b++;
    if (away(scored[a]?.input) === true && away(scored[b]?.input) === true) scored[i].sandwiched = true;
  }

  const month = scored.filter((s) => s.inMonth);

  // 25 Nov 2026: attendance marked on the person's request is fine on up to N days a month (3); each
  // later one counts as a half day. That half day replaces the day's late / early penalties.
  let requestAllowance = p.requestMarksPerMonth ?? 3;
  for (const s of month) {
    if (!s.requestMarked || s.kind !== "WORKED" || s.input.off) continue;
    if (requestAllowance > 0) { requestAllowance--; continue; }
    s.requestHalfDay = true;
    s.veryLateHalfDay = false;
    s.earlyHalfDay = false;
  }

  // §6: one late arrival a month (the first one told in advance) is a warning only.
  let excusable = p.lateGracePerMonth;
  for (const s of month) {
    const band = s.kind === "WORKED" && !s.input.off && !s.requestHalfDay ? s.times?.lateBand : undefined;
    if (excusable > 0 && (band === "LATE" || band === "VERY_LATE") && s.input.lateIntimated) {
      s.lateExcused = true;
      s.veryLateHalfDay = false;
      excusable--;
    }
  }
  const lateArrivals = month.filter((s) => s.kind === "WORKED" && !s.input.off && !s.requestHalfDay && s.times?.lateBand === "LATE" && !s.lateExcused).length;
  const veryLate = month.filter((s) => s.veryLateHalfDay).length;
  const lateHalfDays = Math.floor(lateArrivals / Math.max(1, p.lateArrivalsPerHalfDay)) * 0.5 + veryLate * 0.5;

  // §10: leave with intimation is paid up to the monthly allowance; the rest is unpaid.
  let allowance = p.paidLeavesPerMonth;
  let excessLeave = 0;
  for (const s of month) {
    const units = s.kind === "LEAVE" ? 1 : s.kind === "HALF_LEAVE" ? 0.5 : 0;
    if (!units) continue;
    const l = s.input.leave;
    if (l && l.paid && l.withIntimation) {
      const paid = Math.min(units, allowance);
      allowance -= paid;
      s.paidLeave = paid;
      s.unpaidLeave = units - paid;
      excessLeave += units - paid;
    } else {
      s.unpaidLeave = units;
    }
  }
  // A half-day leave with nobody at work the other half: that half is an absence.
  const halfLeaveAbsent = month.filter((s) => s.kind === "HALF_LEAVE" && !isFullWorking(s.input) && !s.input.future).length * 0.5;

  const absentDays = month.filter((s) => s.kind === "ABSENT");
  const absentUnrequested = absentDays.filter((s) => s.absentUnrequested).length;
  const absentDaysCharged = (absentDays.length - absentUnrequested) + absentUnrequested * p.unrequestedAbsenceDays + halfLeaveAbsent;
  const sandwichDays = month.filter((s) => s.sandwiched).length;
  const halfDays = month.filter((s) => s.kind === "HALF_DAY").length;
  const earlyHalfDays = month.filter((s) => s.earlyHalfDay).length * 0.5;
  const paidLeave = month.reduce((t, s) => t + s.paidLeave, 0);
  const unpaidLeave = month.reduce((t, s) => t + s.unpaidLeave, 0);
  const employedDays = month.filter((s) => s.kind !== "NOT_EMPLOYED").length;
  const counted = month.filter((s) => s.kind !== "NOT_EMPLOYED" && s.kind !== "FUTURE").length;

  const requestHalfDays = month.filter((s) => s.requestHalfDay).length;
  const unpaidDays = round2(unpaidLeave + absentDaysCharged + sandwichDays + halfDays * 0.5 + lateHalfDays + earlyHalfDays + requestHalfDays * 0.5);
  const tookLeave = unpaidDays > 0 || paidLeave > 0;
  // Leave actually taken (not the late / early penalties): leave days, absences (counted once), half days.
  const leaveTaken = round2(month.reduce((t, s) => t + (s.kind === "LEAVE" ? 1 : s.kind === "HALF_LEAVE" ? 0.5 : 0), 0) + absentDays.length + halfLeaveAbsent + halfDays * 0.5 + sandwichDays);
  const extraDays = month.reduce((t, s) => t + (s.input.off && s.input.offDayWorkApproved ? (s.kind === "WORKED" ? 1 : s.kind === "HALF_DAY" || s.kind === "HALF_LEAVE" ? 0.5 : 0) : 0), 0);
  return {
    days: month.map(({ inMonth: _i, input: _d, ...s }) => s),
    employedDays,
    countedDays: counted,
    worked: month.filter((s) => s.kind === "WORKED").length,
    halfDays,
    paidLeave,
    unpaidLeave: round2(unpaidLeave - excessLeave),
    excessLeave,
    absent: absentDays.length,
    absentUnrequested,
    absentDaysCharged: round2(absentDaysCharged),
    sandwichDays,
    lateArrivals,
    veryLateArrivals: veryLate,
    lateExcused: month.filter((s) => s.lateExcused).length,
    lateHalfDays,
    earlyHalfDays,
    overtimeMinutes: month.reduce((t, s) => t + s.overtimeMinutes, 0),
    // Driver overtime is paid per hour (driverOvertimePay), not as days of salary.
    overtimeDays: month.reduce((t, s) => t + (s.input.driver ? 0 : overtimeDayShare(s.overtimeMinutes, s.input.schedule, p)), 0),
    stayedUnapprovedMinutes: month.reduce((t, s) => t + s.stayedUnapproved, 0),
    unpaidDays,
    payableDays: Math.max(0, round2(counted - unpaidDays)),
    tookLeave,
    leaveTaken,
    extraDays,
    clientHolidays: month.filter((s) => s.kind === "CLIENT_HOLIDAY").length,
    requestMarked: month.filter((s) => s.requestMarked).length,
    requestHalfDays,
    driverOvertimeMinutes: month.reduce((t, s) => t + s.driverOvertimeMinutes, 0),
  };
}

/**
 * A driver's overtime for one day (Driver duty & overtime policy, 3 Dec 2026): the actual time from
 * check-in to check-out beyond the regular duty (10 hours), counted down to the step set in Settings
 * (whole hours, half hours or exact minutes). Nothing without a check-out.
 */
export function driverOvertime(workedMinutes: number | null, s: Pick<Schedule, "start" | "end">, p: Pick<PolicyNumbers, "driverOvertimeStepMinutes">): number {
  if (workedMinutes === null) return 0;
  const beyond = Math.max(0, workedMinutes - (s.end - s.start));
  const step = p.driverOvertimeStepMinutes && p.driverOvertimeStepMinutes > 0 ? p.driverOvertimeStepMinutes : 30;
  return Math.floor(beyond / step) * step;
}

/** Rupees for driver overtime minutes at the hourly rate (₹100 an hour unless Settings say otherwise). */
export function driverOvertimeAmount(minutes: number, p: Pick<PolicyNumbers, "driverOvertimeRate">): number {
  const rate = p.driverOvertimeRate ?? 100;
  return round2((minutes / 60) * rate);
}

/** One day's approved overtime in days of pay: against an office-length day, overtimeMinutesPerDay make one day. */
export function overtimeDayShare(minutes: number, s: Pick<Schedule, "start" | "end">, p: Pick<PolicyNumbers, "overtimeMinutesPerDay" | "officeDayMinutes">): number {
  if (!minutes || p.overtimeMinutesPerDay <= 0) return 0;
  const length = s.end - s.start;
  const perDay = p.officeDayMinutes && p.officeDayMinutes > 0 && length > 0 ? (p.overtimeMinutesPerDay * length) / p.officeDayMinutes : p.overtimeMinutesPerDay;
  return minutes / perDay;
}

// ---------------------------------------------------------------- pay

/**
 * No-leave bonus (office rule §10, as in the salary sheet): the full bonus (2 days) with no leave in the
 * month, one day less for each day of leave taken (1 day with one leave), nothing beyond that.
 */
export function noLeaveBonusDays(score: Pick<MonthScore, "leaveTaken">, p: Pick<PolicyNumbers, "noLeaveBonusDays">): number {
  return Math.max(0, p.noLeaveBonusDays - Math.ceil(score.leaveTaken));
}

export type PayInput = {
  monthlySalary: number | null;
  daysInMonth: number;
  /** The whole month has passed. */
  complete: boolean;
  /** Employed for every day of the month (the no-leave bonus needs a full month). */
  fullMonth: boolean;
  score: MonthScore;
  fines: number;
  /** Approved conveyance claims of the month (tracker S.No. 84), paid as "Any other". */
  conveyance?: number;
  /** Salary advance recovered this month (tracker S.No. 85). */
  advanceDeduction?: number;
  /** Fixed monthly allowance on top of the salary (SSDA salary slip, 25 Nov 2026). */
  fixedAllowance?: number;
};

export type Pay = {
  perDay: number | null;
  basePay: number | null;
  overtimePay: number | null;
  bonusDays: number;
  bonus: number | null;
  extraDays: number;
  extraPay: number | null;
  conveyance: number;
  advanceDeduction: number;
  fines: number;
  /** Fixed allowance paid this month (in full for a complete month, pro rata while it runs or for part of a month). */
  fixedAllowance: number;
  /** Approved overtime expressed in days (minutes ÷ minutes per day), for the salary slip. */
  overtimeDays: number;
  /** Salary slip: payable days + overtime days + no-leave bonus days + extra days worked. */
  payableDaysTotal: number;
  /** Salary for those days: monthly salary ÷ days in month × payableDaysTotal (= base + overtime + bonus + extra pay). */
  salaryForDays: number | null;
  /** Driver overtime: hours beyond the duty × hourly rate (paid even without a salary record's day rate). */
  driverOvertimeMinutes: number;
  driverOvertimePay: number;
  net: number | null;
};

export function computePay(i: PayInput, p: PolicyNumbers): Pay {
  const bonusDays = i.complete && i.fullMonth ? noLeaveBonusDays(i.score, p) : 0;
  const conveyance = round2(i.conveyance ?? 0);
  const advanceDeduction = round2(i.advanceDeduction ?? 0);
  const extraDays = i.score.extraDays ?? 0;
  const overtimeDaysExact = i.score.overtimeDays ?? (p.overtimeMinutesPerDay > 0 ? i.score.overtimeMinutes / p.overtimeMinutesPerDay : 0);
  const overtimeDays = round2(overtimeDaysExact);
  const payableDaysTotal = round2(i.score.payableDays + overtimeDaysExact + bonusDays + extraDays);
  // The allowance is a monthly amount, paid for the payable days (in full for a full month with nothing deducted).
  const allowanceMonthly = i.fixedAllowance ?? 0;
  const fixedAllowance = round2((allowanceMonthly * Math.min(i.score.payableDays, i.daysInMonth)) / Math.max(1, i.daysInMonth));
  const driverOvertimeMinutes = i.score.driverOvertimeMinutes ?? 0;
  const driverOvertimePay = driverOvertimeAmount(driverOvertimeMinutes, p);
  if (i.monthlySalary === null) return { perDay: null, basePay: null, overtimePay: null, bonusDays, bonus: null, extraDays, extraPay: null, conveyance, advanceDeduction, fines: i.fines, fixedAllowance, overtimeDays, payableDaysTotal, salaryForDays: null, driverOvertimeMinutes, driverOvertimePay, net: null };
  const perDay = i.monthlySalary / i.daysInMonth;
  const basePay = perDay * i.score.payableDays;
  const overtimePay = perDay * overtimeDaysExact;
  const bonus = perDay * bonusDays;
  const extraPay = perDay * extraDays;
  // One rounding, as on the slip ("27,500.00 ÷ 31 days × 38 days"); the net is the sum of the slip's lines.
  const salaryForDays = round2(basePay + overtimePay + bonus + extraPay);
  return {
    perDay: round2(perDay),
    basePay: round2(basePay),
    overtimePay: round2(overtimePay),
    bonusDays,
    bonus: round2(bonus),
    extraDays,
    extraPay: round2(extraPay),
    conveyance,
    advanceDeduction,
    fines: i.fines,
    fixedAllowance,
    overtimeDays,
    payableDaysTotal,
    salaryForDays,
    driverOvertimeMinutes,
    driverOvertimePay,
    net: round2(Math.max(0, salaryForDays + fixedAllowance + driverOvertimePay + conveyance - i.fines - advanceDeduction)),
  };
}

// ---------------------------------------------------------------- leave requests

/** Raised before the reporting time on the first day of leave → "with intimation" (§10). */
export function leaveWithIntimation(requestedAt: Date, fromIso: string, schedule: Schedule, tz: string): boolean {
  const day = isoDateInTz(requestedAt, tz);
  if (day < fromIso) return true;
  if (day > fromIso) return false;
  return minutesOfDayInTz(requestedAt, tz) < schedule.start;
}

/** Whole days between today and the first day of leave. */
export function noticeDays(todayIso: string, fromIso: string): number {
  return Math.round((Date.parse(`${fromIso}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86_400_000);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
