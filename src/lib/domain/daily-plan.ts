// Morning plan and EOD report (policy §2, §4), as pure rules.
//
// - The plan is due by 10:30; a later plan is accepted and shown as late.
// - The EOD report is the timesheet. A day worked needs one. Not filed the same day, it may still be
//   filed the next working morning within 1 hour of marking in (tracker S.No. 130, 30 Nov 2026) —
//   never earlier than the reporting time. After that it is "not filed": a fine for the person.
// - The Team Lead must escalate a missing EOD the next day. If it is still missing at the end of
//   that day and nobody escalated it, the Team Lead is fined too.
// - Pending and Carried Forward lines need a reason; both come back as "old work" the next day.

import { addDays, dateOnly, toIsoDate, zonedDateTime } from "@/lib/dates";

/**
 * The morning plan and EOD report went live on 14 Nov 2026, in the afternoon. Nobody could file
 * one for an earlier day, so earlier days are never flagged, escalated or fined.
 * - EOD report: counts from 14 Nov (it could be filed that evening).
 * - Morning plan on time (10:30): counts from 15 Nov (the feature arrived after 10:30 on the 14th).
 */
export const EOD_RULES_FROM = "2026-11-14";
export const PLAN_RULES_FROM = "2026-11-15";
export const eodRuleApplies = (iso: string) => iso >= EOD_RULES_FROM;
export const planRuleApplies = (iso: string) => iso >= PLAN_RULES_FROM;

/** The first day after `iso` that is not a Sunday or office holiday. */
export function nextWorkingDay(iso: string, holidays: ReadonlySet<string>): string {
  let d = addDays(dateOnly(iso), 1);
  for (let i = 0; i < 31 && (d.getUTCDay() === 0 || holidays.has(toIsoDate(d))); i++) d = addDays(d, 1);
  return toIsoDate(d);
}

/** Minutes after the next morning's mark-in within which yesterday's EOD may still be filed without a fine. */
export const EOD_GRACE_AFTER_MARK_IN = 60;

export type EodDeadlines = {
  /**
   * Last moment to file the EOD without a fine: 1 hour after marking in on the next working day (not
   * before that day's reporting time). Until the person marks in, the reporting time + 1 hour.
   */
  fileBy: Date;
  /** Until when a missing EOD is still "due" (not yet fined): the deadline, or — while the person has
   *  not marked in yet on the next working day — the end of that day. */
  openUntil: Date;
  /** The Team Lead escalates a missing EOD by this time (end of that next working day). */
  escalateBy: Date;
  /** The next working day (when the deadline falls). */
  nextDay: string;
};

export function eodDeadlines(planIso: string, holidays: ReadonlySet<string>, reportingMinutes: number, endMinutes: number, tz: string, nextDayMarkIn: Date | null = null): EodDeadlines {
  const nextDay = nextWorkingDay(planIso, holidays);
  const reporting = zonedDateTime(nextDay, reportingMinutes, tz);
  const escalateBy = zonedDateTime(nextDay, endMinutes, tz);
  if (nextDayMarkIn) {
    const afterIn = new Date(nextDayMarkIn.getTime() + EOD_GRACE_AFTER_MARK_IN * 60_000);
    const fileBy = afterIn > reporting ? afterIn : reporting;
    return { nextDay, fileBy, openUntil: fileBy, escalateBy };
  }
  const fileBy = new Date(reporting.getTime() + EOD_GRACE_AFTER_MARK_IN * 60_000);
  return { nextDay, fileBy, openUntil: escalateBy > fileBy ? escalateBy : fileBy, escalateBy };
}

export type EodState = "NOT_NEEDED" | "FILED" | "FILED_LATE" | "DUE" | "MISSED";

/**
 * Where one day's EOD stands. Only days actually worked need one, and only from the day the rule
 * started (`day`, YYYY-MM-DD): before that an EOD is optional, so filing one any time counts as filed.
 */
export function eodState(v: { day: string; worked: boolean; submittedAt: Date | null; fileBy: Date; openUntil?: Date; now: Date }): EodState {
  if (!eodRuleApplies(v.day)) return v.submittedAt ? "FILED" : "NOT_NEEDED";
  if (v.submittedAt) return v.submittedAt <= v.fileBy ? "FILED" : "FILED_LATE";
  if (!v.worked) return "NOT_NEEDED";
  return v.now <= (v.openUntil ?? v.fileBy) ? "DUE" : "MISSED";
}

/** The person is fined when the EOD was not filed in time (filing it later does not undo it). */
export const personFined = (s: EodState) => s === "MISSED" || s === "FILED_LATE";

/**
 * The Team Lead is fined when, at the end of the next working day, the EOD is still not filed
 * and nobody escalated it by then.
 */
export function leadFined(v: { state: EodState; submittedAt: Date | null; escalatedAt: Date | null; escalateBy: Date; now: Date }): boolean {
  if (!personFined(v.state) || v.now <= v.escalateBy) return false;
  if (v.escalatedAt && v.escalatedAt <= v.escalateBy) return false;
  return !v.submittedAt || v.submittedAt > v.escalateBy;
}

/** Is it time to escalate (the EOD is overdue and the Team Lead has not escalated yet)? */
export const needsEscalation = (v: { state: EodState; escalatedAt: Date | null }) => v.state === "MISSED" && !v.escalatedAt;

export const planIsLate = (day: string, submittedAt: Date | null, dueBy: Date) => planRuleApplies(day) && !!submittedAt && submittedAt > dueBy;

export type EodLine = { status: "DONE" | "PENDING" | "CARRIED_FORWARD" | null; reason: string | null; task: string };

/** Why a line is not done, chosen from a list (client, 26 Dec 2026: "Pendingggggg" and "." had been accepted). */
export const EOD_REASONS: { label: string; with: "CLIENT" | "TEAM" | null }[] = [
  { label: "Data awaited from client", with: "CLIENT" },
  { label: "Payment awaited from client", with: "CLIENT" },
  { label: "Client's confirmation awaited", with: "CLIENT" },
  { label: "With senior", with: "TEAM" },
  { label: "With a colleague", with: "TEAM" },
  { label: "No time today", with: null },
  { label: "In progress, continues tomorrow", with: null },
  { label: "Not due yet", with: null },
  { label: "Portal / technical problem", with: null },
  { label: "Other", with: null },
];
/** Stored as "Label" or "Label: note". A text from before the list is a note without a choice. */
export function splitReason(reason: string | null | undefined): { choice: string; note: string } {
  const t = reason ?? "";
  const hit = EOD_REASONS.find((r) => t === r.label || t.startsWith(`${r.label}: `) || t === `${r.label}:`);
  return hit ? { choice: hit.label, note: t.slice(hit.label.length).replace(/^: ?/, "") } : { choice: "", note: t };
}
export const joinReason = (choice: string, note: string) => (choice ? (note ? `${choice}: ${note}` : choice) : note);
/** Who the line waits for, by the reason chosen; undefined = no choice in it. */
export const reasonWith = (reason: string | null | undefined) => EOD_REASONS.find((r) => r.label === splitReason(reason).choice)?.with;

/** An older, typed reason that says the work waits for the client ("docs pending", "data not received from party"). */
export const saysClient = (reason: string | null | undefined) => {
  const t = (reason ?? "").toLowerCase();
  if (/\b(sir|senior|boss|team)\b/.test(t)) return false;
  const waits = "(pending|await\\w*|wait\\w*|not (yet )?(received|given|provided|shared|sent)|required|needed)";
  const what = "(data|docs?|documents?|details?|statements?|invoices?|bills?|payment|confirmation|conformation|approval|otp|information|info)";
  return new RegExp(`\\b(client|party|customer)\\b.*\\b${waits}|\\b${waits}\\b.*\\b(client|party|customer)\\b|\\b(data|docs?|documents?|statements?)\\b.*\\b${waits}|\\b(from|by) (the )?(client|party)\\b.*${what}|${what}.*\\b(from|by) (the )?(client|party)\\b`).test(t);
};

/** Words that say that a line is not done, not why (client, 23 Dec 2026: a real reason for every pending line). */
const NO_REASON = new Set(["pending", "not done", "not completed", "not complete", "incomplete", "carried forward", "carry forward", "carried", "not finished", "none", "nothing", "same", "work pending", "task pending", "still pending", "no reason", "reason", "will do", "to do"]);
/** Is this a reason: at least 4 letters, and not just "pending"? */
export const givesReason = (reason: string | null | undefined) => {
  // "Pendingggggg" is "pending".
  const t = (reason ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/(\p{L})\1{2,}/gu, "$1").trim();
  return new Set(t.replace(/[^\p{L}]/gu, "")).size >= 3 && t.replace(/[^\p{L}]/gu, "").length >= 4 && !NO_REASON.has(t);
};
/** Chosen from the list; "Other" with a real reason written. */
const reasonProblem = (reason: string): string | null => {
  const { choice, note } = splitReason(reason);
  if (!choice) return "choose the reason from the list";
  if (choice === "Other" && !givesReason(note)) return "write the reason next to “Other”";
  return null;
};

/** Problems that stop the EOD from being filed: every line needs a status, and a reason when not done. */
export function eodProblems(lines: EodLine[]): string[] {
  const out: string[] = [];
  if (!lines.length) out.push("Add at least one line of work done today.");
  for (const l of lines) {
    if (!l.status) out.push(`Choose Done, Pending or Carried Forward for "${short(l.task)}".`);
    else if (l.status !== "DONE" && !l.reason?.trim()) out.push(`Give the reason "${short(l.task)}" is not done.`);
    else if (l.status !== "DONE") { const wrong = reasonProblem(l.reason!.trim()); if (wrong) out.push(`"${short(l.task)}" is not done: ${wrong}.`); }
  }
  return out;
}

/** Lines that come back as old work the next day. */
export const carriesOver = (status: string | null) => status === "PENDING" || status === "CARRIED_FORWARD";

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);

// ---------------------------------------------------------------- priority (tracker S.No. 129)

export const PLAN_PRIORITIES = { URGENT: "Urgent", HIGH: "High", MEDIUM: "Medium", LOW: "Low" } as const;
export type PlanPriority = keyof typeof PLAN_PRIORITIES;
export const PLAN_PRIORITY_KEYS = Object.keys(PLAN_PRIORITIES) as [PlanPriority, ...PlanPriority[]];
const RANK: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
/** Unset counts as Medium. */
export const priorityRank = (p: string | null | undefined) => RANK[p ?? "MEDIUM"] ?? 2;

/** A task's priority as a plan line's: an ASAP task is Urgent. */
export const taskPlanPriority = (t: { isAsap: boolean; priority: string }): PlanPriority => (t.isAsap ? "URGENT" : (t.priority as PlanPriority) in PLAN_PRIORITIES ? (t.priority as PlanPriority) : "MEDIUM");

/** Lines by priority (Urgent first), then the nearest expected date (none last); equal lines keep their order. */
export function sortByPriority<T extends { priority?: string | null; expectedBy?: string | Date | null }>(lines: T[]): T[] {
  const day = (d: string | Date | null | undefined) => (d == null ? "9999-12-31" : typeof d === "string" ? d : toIsoDate(d));
  return lines.map((l, i) => ({ l, i })).sort((a, b) => priorityRank(a.l.priority) - priorityRank(b.l.priority) || day(a.l.expectedBy).localeCompare(day(b.l.expectedBy)) || a.i - b.i).map((x) => x.l);
}
