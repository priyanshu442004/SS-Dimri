// The penalty register (S.No. 199): kinds, filters and its address.

export const PENALTY_KINDS = {
  EOD: "EOD not filed in time",
  LEAD: "Team Lead did not escalate",
  REVIEW: "Late timesheet review",
} as const;
export type PenaltyKind = keyof typeof PENALTY_KINDS;

export type PenaltyFilters = { from: string; to: string; employees?: string[]; clients?: string[]; kinds?: PenaltyKind[] };

/** Months "YYYY-MM" from one date to another (at most two years). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number);
  while (out.length < 24) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    if (key > to.slice(0, 7)) break;
    out.push(key);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

/** Address of the register for a period, person and kind (the penalty tiles open it). */
export function penaltiesHref(f: { from?: string; to?: string; employee?: string; client?: string; kind?: PenaltyKind }) {
  const p = new URLSearchParams(Object.entries(f).filter((x): x is [string, string] => !!x[1]));
  return `/app/penalties?${p}`;
}
