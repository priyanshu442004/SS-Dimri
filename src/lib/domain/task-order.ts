// Order of work (client, 21 Dec 2026): the tasks a manager or lead gives a person are done in a sequence — P1
// first, then P2, P3 … The number is never stored as such: it is the place among the person's open tasks, so
// when P1 is finished the next one becomes P1 by itself. Pure: no I/O.

export type OrderItem = {
  taskId: string;
  /** Place kept in the database; null = never placed (given before this feature). */
  sequence: number | null;
  isAsap: boolean;
  priority: string;
  dueAt: Date | null;
  assignedAt: Date;
};

const RANK: Record<string, number> = { HIGH: 1, MEDIUM: 2, LOW: 3 };
/** Urgent (ASAP) first, then High, Medium, Low. */
export const urgency = (t: { isAsap: boolean; priority: string }) => (t.isAsap ? 0 : RANK[t.priority] ?? 2);

/** Placed tasks by their place, then the others by urgency, due date and the date they were given. */
export function inOrder<T extends OrderItem>(items: readonly T[]): T[] {
  return [...items].sort((a, b) =>
    a.sequence !== null && b.sequence !== null ? a.sequence - b.sequence || a.assignedAt.getTime() - b.assignedAt.getTime()
      : a.sequence !== null ? -1
      : b.sequence !== null ? 1
      : urgency(a) - urgency(b) || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity) || a.assignedAt.getTime() - b.assignedAt.getTime() || a.taskId.localeCompare(b.taskId));
}

/**
 * Where a new task goes when nobody chose a place: urgent ones to the front (after other urgent ones), any
 * other after the last task that is at least as important. The order set by hand is not shuffled.
 */
export function autoIndex(ordered: readonly { isAsap: boolean; priority: string }[], task: { isAsap: boolean; priority: string }): number {
  const u = urgency(task);
  if (u === 0) {
    const first = ordered.findIndex((t) => urgency(t) !== 0);
    return first === -1 ? ordered.length : first;
  }
  return ordered.findLastIndex((t) => urgency(t) <= u) + 1;
}

/** Put a task at place `at` (1 = do first; null = automatic) in the person's order. Returns all ids in order. */
export function placeIn<T extends OrderItem>(items: readonly T[], taskId: string, at: number | null): string[] {
  const task = items.find((t) => t.taskId === taskId);
  const rest = inOrder(items.filter((t) => t.taskId !== taskId));
  if (!task) return rest.map((t) => t.taskId);
  const i = at === null ? autoIndex(rest, task) : Math.min(Math.max(at, 1) - 1, rest.length);
  const ids = rest.map((t) => t.taskId);
  ids.splice(i, 0, taskId);
  return ids;
}

/** P1, P2 … for the ids in order. */
export const ranks = (ordered: readonly { taskId: string }[]): Map<string, number> => new Map(ordered.map((t, i) => [t.taskId, i + 1]));

/** Lines of a day in the order given by the lead (P1, P2 …) first; the rest keep their own order. */
export function byRank<T>(lines: readonly T[], rankOf: (line: T) => number | undefined): T[] {
  return lines.map((l, i) => ({ l, i, r: rankOf(l) ?? Infinity })).sort((a, b) => (a.r === b.r ? a.i - b.i : a.r - b.r)).map((x) => x.l);
}
