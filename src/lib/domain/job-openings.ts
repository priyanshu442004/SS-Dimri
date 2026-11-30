// Open positions in Careers (client feedback 1 Dec 2026). Pure helpers shared by the pages, the
// service and the Excel export.

export const POSITION_STATUSES = {
  DRAFT: "Draft (not published)",
  OPEN: "Open",
  CLOSED: "Closed",
} as const;
export type PositionStatus = keyof typeof POSITION_STATUSES;

export const SALARY_PERIODS = { MONTH: "a month", YEAR: "a year" } as const;
export type SalaryPeriod = keyof typeof SALARY_PERIODS;

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** "₹25,000 – ₹35,000 a month", "Up to ₹4,50,000 a year", "From ₹20,000 a month" or "Not specified". */
export function salaryText(min: number | null | undefined, max: number | null | undefined, period: string | null | undefined): string {
  const per = SALARY_PERIODS[(period ?? "MONTH") as SalaryPeriod] ?? SALARY_PERIODS.MONTH;
  const lo = min ?? null;
  const hi = max ?? null;
  if (lo === null && hi === null) return "Not specified";
  if (lo !== null && hi !== null) return lo === hi ? `${rupees(lo)} ${per}` : `${rupees(lo)} – ${rupees(hi)} ${per}`;
  return lo !== null ? `From ${rupees(lo)} ${per}` : `Up to ${rupees(hi!)} ${per}`;
}

/** A typed amount ("25,000", "₹ 3.5 lakh", "4.5L", "35k") in whole rupees; null when empty, NaN when unreadable. */
export function readRupees(raw: string | null | undefined): number | null {
  const s = (raw ?? "").trim().toLowerCase().replace(/₹|rs\.?|inr|\/-|,|\s/g, "");
  if (!s) return null;
  const m = /^(\d+(?:\.\d+)?)(lakhs?|lacs?|l|k|thousand)?$/.exec(s);
  if (!m) return Number.NaN;
  const n = Number(m[1]) * (m[2] ? (m[2].startsWith("l") ? 100_000 : 1000) : 1);
  return Number.isFinite(n) ? Math.round(n) : Number.NaN;
}

/** The mobile of whoever shared a resume: an Indian mobile (10 digits, optional +91) or +<country code><number>. */
export const REFERRER_PHONE = /^((\+91)?[6-9][0-9]{9}|\+(?!91)[1-9][0-9]{6,14})$/;
