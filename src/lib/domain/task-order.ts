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
  /** Compliance work nobody has placed: it comes by the hundred, so it follows the other work (client, 23 Dec 2026). */
  later?: boolean;
};

const RANK: Record<string, number> = { HIGH: 1, MEDIUM: 2, LOW: 3 };
/** Urgent (ASAP) first, then High, Medium, Low. */
export const urgency = (t: { isAsap: boolean; priority: string }) => (t.isAsap ? 0 : RANK[t.priority] ?? 2);

/**
 * Every piece of work of a person in one order (client, 23 Dec 2026: "priority S.No. 1, 2, 3 for every task"):
 * placed work by its place; anything else slips in where its priority belongs; unplaced compliance work follows.
 */
export function fullOrder<T extends OrderItem>(items: readonly T[]): T[] {
  const out = inOrder(items.filter((i) => i.sequence !== null));
  for (const i of inOrder(items.filter((x) => x.sequence === null && !x.later))) out.splice(autoIndex(out, i), 0, i);
  return [...out, ...inOrder(items.filter((i) => i.sequence === null && i.later))];
}

/**
 * Put one piece of work at place `at` (1 = first; null = by its priority). Returns only the places that must be
 * kept: everything up to the last placed or ordinary work; the compliance work after it keeps its natural order.
 */
export const LAST = 1000; // "Last": after all other work, before the compliance work nobody placed
export function moveTo<T extends OrderItem>(items: readonly T[], key: string, at: number | null): { key: string; place: number }[] {
  const moved = items.find((i) => i.taskId === key);
  if (!moved || (at === null && moved.later && moved.sequence === null)) return [];
  const rest = fullOrder(items.filter((i) => i.taskId !== key));
  const known = rest.filter((i) => i.sequence !== null || !i.later);
  const i = at === null ? autoIndex(known, moved) : at === LAST ? known.length : Math.min(Math.max(at, 1) - 1, rest.length);
  const list = [...rest];
  list.splice(i, 0, moved);
  const last = Math.max(i, list.findLastIndex((x) => x.sequence !== null || !x.later));
  return list.slice(0, last + 1).map((x, n) => ({ key: x.taskId, place: n + 1, was: x.sequence })).filter((x) => x.was !== x.place).map(({ key: k, place }) => ({ key: k, place }));
}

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

/** P1, P2 … for the ids in order. */
export const ranks = (ordered: readonly { taskId: string }[]): Map<string, number> => new Map(ordered.map((t, i) => [t.taskId, i + 1]));

/** Lines of a day in the order given by the lead (P1, P2 …) first; the rest keep their own order. */
export function byRank<T>(lines: readonly T[], rankOf: (line: T) => number | undefined): T[] {
  return lines.map((l, i) => ({ l, i, r: rankOf(l) ?? Infinity })).sort((a, b) => (a.r === b.r ? a.i - b.i : a.r - b.r)).map((x) => x.l);
}
