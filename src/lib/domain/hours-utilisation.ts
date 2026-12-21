/**
 * Daily Log – available vs utilised hours (client feedback 8 Dec 2026). Every staff member has the firm's
 * working day available (9 hours; half of it on a half day); what they logged in the timesheet that day is
 * utilised, the rest is remaining. Pure: no I/O.
 */
export type Utilisation = { available: number; utilised: number; remaining: number; over: number; percent: number; /** Moving between clients: neither utilised nor unutilised (client, 21 Dec 2026). */ travel: number };

export function utilisation(availableMinutes: number, utilisedMinutes: number, travelMinutes = 0): Utilisation {
  const available = Math.max(0, Math.round(availableMinutes));
  const utilised = Math.max(0, Math.round(utilisedMinutes));
  const travel = Math.max(0, Math.round(travelMinutes));
  return {
    available,
    utilised,
    travel,
    remaining: Math.max(0, available - utilised - travel),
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
