// "I can't do this task" (client, 21 Dec 2026): anyone who was given a task can send it back to whoever gave it,
// always with the reason; the giver decides what happens. Pure: no I/O.

export const MIN_REASON = 5;

export const ESCALATION_STATUS = {
  PENDING: "Waiting for a decision",
  REASSIGNED: "Given to someone else",
  HELP_ADDED: "Help added",
  MORE_TIME: "More time given",
  KEPT: "Stays with the person",
  CALLED_OFF: "Task called off",
  WITHDRAWN: "Taken back",
} as const;
export type EscalationStatus = keyof typeof ESCALATION_STATUS;

export const DECISIONS = ["REASSIGNED", "HELP_ADDED", "MORE_TIME", "KEPT", "CALLED_OFF"] as const;
export type Decision = (typeof DECISIONS)[number];

/** Did the request get what it asked for? "Stays with the person" is the one refusal. */
export const accepted = (s: EscalationStatus) => s === "REASSIGNED" || s === "HELP_ADDED" || s === "MORE_TIME" || s === "CALLED_OFF";

export const reasonProblem = (reason: string | null | undefined): string | null =>
  (reason ?? "").replace(/\s+/g, " ").trim().length < MIN_REASON ? `Write the reason: at least ${MIN_REASON} characters.` : null;

/** What is missing in a decision, in words for the person deciding; null when it is complete. */
export function decisionProblem(d: { decision: Decision; employeeId?: string | null; dueAt?: Date | null; note?: string | null }, o: { raiserId: string; now: Date; latestDue?: Date | null }): { field: string; message: string } | null {
  if (d.decision === "REASSIGNED" || d.decision === "HELP_ADDED") {
    if (!d.employeeId) return { field: "employeeId", message: d.decision === "REASSIGNED" ? "Choose who does the task instead." : "Choose who helps." };
    if (d.employeeId === o.raiserId) return { field: "employeeId", message: "This is the person who sent the task back. Choose someone else." };
  }
  if (d.decision === "MORE_TIME") {
    if (!d.dueAt) return { field: "dueAt", message: "Enter the new date and time." };
    if (d.dueAt <= o.now) return { field: "dueAt", message: "The new date must be in the future." };
    if (o.latestDue && d.dueAt > o.latestDue) return { field: "dueAt", message: "This is past the statutory due date of the return." };
  }
  if (d.decision === "KEPT" && reasonProblem(d.note)) return { field: "note", message: `Tell the person why it stays with them: at least ${MIN_REASON} characters.` };
  return null;
}
