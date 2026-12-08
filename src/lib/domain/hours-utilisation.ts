/**
 * Daily Log – available vs utilised hours (client feedback 8 Dec 2026). Every staff member has the firm's
 * working day available (9 hours; half of it on a half day); what they logged in the timesheet that day is
 * utilised, the rest is remaining. Pure: no I/O.
 */
export type Utilisation = { available: number; utilised: number; remaining: number; over: number; percent: number };

export function utilisation(availableMinutes: number, utilisedMinutes: number): Utilisation {
  const available = Math.max(0, Math.round(availableMinutes));
  const utilised = Math.max(0, Math.round(utilisedMinutes));
  return {
    available,
    utilised,
    remaining: Math.max(0, available - utilised),
    over: Math.max(0, utilised - available),
    percent: available ? Math.round((utilised / available) * 100) : 0,
  };
}

/** Minutes available on a day by the attendance of that day: a half day has half; leave / absent / not marked, none. */
export function availableFor(status: string | null | undefined, dayMinutes: number): number {
  if (status === "PRESENT") return dayMinutes;
  if (status === "HALF_DAY") return Math.round(dayMinutes / 2);
  return 0;
}
