// Holidays on the same date every year (client, 25 Dec 2026): Republic Day, Independence Day … They hold in every
// coming year whether or not the uploaded calendar has them. Pure: no database access.

export type FixedRule = { id: string; month: number; day: number; name: string; skippedYears: readonly number[] };

/** Given to every new firm; the firm can remove them or add its own. */
export const NATIONAL_HOLIDAYS = [
  { month: 1, day: 26, name: "Republic Day" },
  { month: 8, day: 15, name: "Independence Day" },
  { month: 10, day: 2, name: "Gandhi Jayanti" },
] as const;

/** How many years ahead are filled in (compliance dates look about two years ahead). */
export const FIXED_YEARS_AHEAD = 3;

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" of a yearly date in one year, or null when that year has no such day (29 February). */
export function dateInYear(month: number, day: number, year: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? `${year}-${pad(month)}-${pad(day)}` : null;
}

export const isSunday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0;

/** Days the yearly holidays give from `fromIso` on. Sundays are left out: they are always off and never stored. */
export function fixedOccurrences(rules: readonly FixedRule[], fromIso: string, yearsAhead = FIXED_YEARS_AHEAD): { date: string; name: string; fixedHolidayId: string }[] {
  const start = Number(fromIso.slice(0, 4));
  const out: { date: string; name: string; fixedHolidayId: string }[] = [];
  for (let y = start; y <= start + yearsAhead; y++) {
    for (const r of rules) {
      const date = r.skippedYears.includes(y) ? null : dateInYear(r.month, r.day, y);
      if (date && date >= fromIso && !isSunday(date)) out.push({ date, name: r.name, fixedHolidayId: r.id });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** The next time a yearly holiday comes, from `todayIso` on (years the office works are passed over). */
export function nextOccurrence(r: Pick<FixedRule, "month" | "day" | "skippedYears">, todayIso: string): string | null {
  const y0 = Number(todayIso.slice(0, 4));
  for (let y = y0; y <= y0 + 9; y++) {
    const d = r.skippedYears.includes(y) ? null : dateInYear(r.month, r.day, y);
    if (d && d >= todayIso) return d;
  }
  return null;
}
