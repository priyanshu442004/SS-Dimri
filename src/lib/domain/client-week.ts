import { z } from "zod";

// Fixed weekly timing of a dedicated client (tracker S.No. 234, 25 Dec 2026): opening and closing time and
// "Weekly off" for each day, Monday first. A change starts on its own date; earlier days keep the old table.

export const WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export type WeekDay = { opens: string; closes: string; off: boolean };

const HHMM = /^\d{2}:\d{2}$/;
const weekSchema = z.array(z.object({ opens: z.string().regex(HHMM), closes: z.string().regex(HHMM), off: z.boolean() })).length(7);

/** The stored table, or null when it is not a full week. */
export function parseWeek(json: unknown): WeekDay[] | null {
  const r = weekSchema.safeParse(json);
  return r.success ? r.data : null;
}

/** Row of a date in the table: Monday = 0 … Sunday = 6. */
export const weekIndex = (day: Date) => (day.getUTCDay() + 6) % 7;

export type DatedWeek = { effectiveFrom: Date; days: WeekDay[] };

/** The table in force on a date: the latest one that has started. */
export function weekOn<T extends DatedWeek>(tables: readonly T[], day: Date): T | null {
  let best: T | null = null;
  for (const t of tables) if (t.effectiveFrom <= day && (!best || t.effectiveFrom > best.effectiveFrom)) best = t;
  return best;
}

/** Problems of a table before it is saved (closing after opening on every working day, at least one working day). */
export function weekProblem(days: readonly WeekDay[]): string | null {
  if (days.every((d) => d.off)) return "At least one day must be a working day.";
  for (const [i, d] of days.entries()) {
    if (d.off) continue;
    if (!HHMM.test(d.opens) || !HHMM.test(d.closes)) return `${WEEK[i]}: enter the opening and closing time, or tick Weekly off.`;
    if (d.closes <= d.opens) return `${WEEK[i]}: the closing time must be after the opening time.`;
  }
  return null;
}

/** "Mon–Fri 09:30–18:30, Sat 09:30–14:00, Sun weekly off". */
export function describeWeek(days: readonly WeekDay[]): string {
  const text = (d: WeekDay) => (d.off ? "weekly off" : `${d.opens}–${d.closes}`);
  const out: string[] = [];
  for (let i = 0; i < days.length;) {
    let j = i;
    while (j + 1 < days.length && text(days[j + 1]) === text(days[i])) j++;
    out.push(`${WEEK[i].slice(0, 3)}${j > i ? `–${WEEK[j].slice(0, 3)}` : ""} ${text(days[i])}`);
    i = j + 1;
  }
  return out.join(", ");
}
