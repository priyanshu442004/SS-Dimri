// Post-lunch review (client, 21 Dec 2026): after lunch the Team Lead looks at what each person was given and did
// in the first half of the day, and says "on track" or "needs attention". Pure: no I/O.

export type ReviewLine = {
  status: string | null;
  startedAt: Date | null;
  workedMinutes: number;
  /** Status of the linked task, if the line is one. */
  taskStatus?: string | null;
};

const FINISHED = ["PENDING_REVIEW", "COMPLETED"];
export type LineState = "done" | "working" | "waiting" | "open";

/** Done; being worked on (or worked on this morning); waiting for someone (pending with a reason); not started. */
export function lineState(l: ReviewLine): LineState {
  if (l.status === "DONE" || (l.taskStatus && FINISHED.includes(l.taskStatus))) return "done";
  if (l.startedAt || l.workedMinutes > 0 || l.taskStatus === "IN_PROGRESS") return "working";
  if (l.status === "PENDING" || l.status === "CARRIED_FORWARD" || ["AWAITING_CLIENT", "AWAITING_TEAM_MEMBER", "ON_HOLD"].includes(l.taskStatus ?? "")) return "waiting";
  return "open";
}

export type HalfDay = { done: number; working: number; waiting: number; open: number; minutes: number };

export function halfDay(lines: readonly ReviewLine[], now: Date): HalfDay {
  const out: HalfDay = { done: 0, working: 0, waiting: 0, open: 0, minutes: 0 };
  for (const l of lines) {
    out[lineState(l)]++;
    out.minutes += l.workedMinutes + (l.startedAt ? Math.max(0, Math.round((now.getTime() - l.startedAt.getTime()) / 60_000)) : 0);
  }
  return out;
}

export const MIN_REMARK = 5;
export const REVIEW_LABEL = { ON_TRACK: "On track", ATTENTION: "Needs attention" } as const;
export type ReviewOutcome = keyof typeof REVIEW_LABEL;

/** "Needs attention" without a word on what is wrong helps nobody. */
export const remarkProblem = (outcome: ReviewOutcome, remark: string | null | undefined): string | null =>
  outcome === "ATTENTION" && (remark ?? "").trim().length < MIN_REMARK ? `Write what needs attention: at least ${MIN_REMARK} characters.` : null;
