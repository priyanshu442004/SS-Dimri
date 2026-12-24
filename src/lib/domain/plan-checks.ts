// The plan is checked twice a day (client, 23 Dec 2026): in the morning before 10:00, and after lunch at 2:00 pm,
// when everyone says how the day is going. Pure: no I/O.

/** The checks exist from this day; earlier days are never listed as missed. */
export const PLAN_CHECKS_FROM = "2026-12-24";
/** The 2 pm update may be sent from an hour before the check. */
export const PROGRESS_OPENS_MINUTES = 60;
/** After this long the reminder is no use any more. */
export const PROGRESS_REMIND_FOR_MINUTES = 180;

export type CheckState = "SENT" | "LATE" | "MISSING" | "WAITING" | "NOT_NEEDED";

/**
 * One person at one check. Someone who marked in after the check time is not late for it, but still has to send it;
 * someone who had already left by then is not asked.
 */
export function checkState(v: { checkAt: Date; timeIn: Date | null; timeOut: Date | null; sentAt: Date | null; now: Date; ifLeftEarly?: "asked" }): CheckState {
  if (v.sentAt) return v.sentAt > v.checkAt && !!v.timeIn && v.timeIn <= v.checkAt ? "LATE" : "SENT";
  if (!v.timeIn || (v.timeOut && v.timeOut <= v.checkAt && !v.ifLeftEarly)) return "NOT_NEEDED";
  return v.now < v.checkAt ? "WAITING" : "MISSING";
}

export const CHECK_LABEL: Record<CheckState, string> = { SENT: "Updated", LATE: "Updated late", MISSING: "Not updated", WAITING: "Not yet", NOT_NEEDED: "—" };
