// Salary advance recovery (tracker S.No. 85): pure, no database access.

export type AdvanceTerms = { amount: number; monthlyDeduction: number; startMonth: string; closedMonth: string | null };
const nextMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; };

/**
 * One advance in a month: the deduction (EMI, or the rest if less) and the balance before and after.
 * Deducted every month from `startMonth` until recovered; nothing from `closedMonth` on.
 */
export function advanceInMonth(a: AdvanceTerms, month: string): { deduction: number; before: number; after: number } {
  let balance = a.amount;
  for (let m = a.startMonth; m < month; m = nextMonth(m)) {
    if (a.closedMonth && m >= a.closedMonth) return { deduction: 0, before: balance, after: balance };
    balance = Math.max(0, Math.round((balance - Math.min(a.monthlyDeduction, balance)) * 100) / 100);
    if (balance <= 0) return { deduction: 0, before: 0, after: 0 };
  }
  if (month < a.startMonth || (a.closedMonth && month >= a.closedMonth)) return { deduction: 0, before: balance, after: balance };
  const deduction = Math.min(a.monthlyDeduction, balance);
  return { deduction, before: balance, after: Math.round((balance - deduction) * 100) / 100 };
}


// ---------------------------------------------------------------- advance policy (tracker S.No. 142)

export type AdvancePolicy = {
  /** Months of service needed before asking (0 = none). */
  minServiceMonths: number;
  /** Most the advance may be, as times the monthly salary (null = no limit). */
  maxTimesSalary: number | null;
  /** Most the advance may be in rupees (null = no limit). */
  maxAmount: number | null;
  /** Most monthly instalments (0 = no limit). */
  maxInstalments: number;
  /** Highest monthly deduction as a % of the monthly salary (0 = no limit). */
  maxEmiPercent: number;
  /** An advance still being recovered blocks a new one. */
  oneOpenOnly: boolean;
};

export type AdvanceAsk = {
  amount: number;
  monthlyDeduction: number;
  /** Monthly salary now (null = not entered). */
  monthlySalary: number | null;
  /** Whole months since joining (null = joining date not entered). */
  serviceMonths: number | null;
  /** Balance still to recover on earlier advances. */
  openBalance: number;
};

const rs = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** The highest advance this person may ask for under the policy (null = no limit). */
export function advanceLimit(p: AdvancePolicy, monthlySalary: number | null): number | null {
  const limits = [p.maxAmount, p.maxTimesSalary && monthlySalary ? p.maxTimesSalary * monthlySalary : null].filter((x): x is number => x !== null && x > 0);
  return limits.length ? Math.min(...limits) : null;
}

/** Every policy condition the request breaks, in plain words (empty = it may go for approval). */
export function advancePolicyProblems(p: AdvancePolicy, a: AdvanceAsk): string[] {
  const out: string[] = [];
  // Without a joining date or a salary in the ERP those limits cannot be worked out: the administrator judges them.
  if (p.minServiceMonths > 0 && a.serviceMonths !== null && a.serviceMonths < p.minServiceMonths) {
    out.push(`An advance needs at least ${p.minServiceMonths} months of service (you have ${a.serviceMonths}).`);
  }
  if (p.oneOpenOnly && a.openBalance > 0) out.push(`You still have ${rs(a.openBalance)} to repay on an earlier advance. A new advance can be asked once it is recovered.`);
  const limit = advanceLimit(p, a.monthlySalary);
  if (limit !== null && a.amount > limit) out.push(`The most you can ask for is ${rs(limit)}${p.maxTimesSalary && a.monthlySalary ? ` (${p.maxTimesSalary} × your monthly salary${p.maxAmount ? `, at most ${rs(p.maxAmount)}` : ""})` : ""}.`);
  const months = a.monthlyDeduction > 0 ? Math.ceil(a.amount / a.monthlyDeduction) : Infinity;
  if (p.maxInstalments > 0 && months > p.maxInstalments) out.push(`It must be repaid in at most ${p.maxInstalments} monthly instalments: deduct at least ${rs(Math.ceil(a.amount / p.maxInstalments))} a month.`);
  if (p.maxEmiPercent > 0 && a.monthlySalary && a.monthlyDeduction > (a.monthlySalary * p.maxEmiPercent) / 100) {
    out.push(`The monthly deduction may be at most ${p.maxEmiPercent}% of your salary (${rs((a.monthlySalary * p.maxEmiPercent) / 100)}).`);
  }
  return out;
}

/** Whole months from joining to the given day. */
export function serviceMonths(joined: Date | null, today: Date): number | null {
  if (!joined) return null;
  let m = (today.getUTCFullYear() - joined.getUTCFullYear()) * 12 + (today.getUTCMonth() - joined.getUTCMonth());
  if (today.getUTCDate() < joined.getUTCDate()) m--;
  return Math.max(0, m);
}

const prevMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`; };

/**
 * The earliest salary month an advance may be deducted from (tracker S.No. 191, 18 Dec 2026): a month's salary is
 * still open until it is released on the salary pay day of the next month — e.g. an advance taken on 2 Dec
 * can still come off November's salary, paid on 10 Dec; from 11 Dec the earliest is December.
 */
export function earliestDeductionMonth(dayIso: string, payDay: number): string {
  const month = dayIso.slice(0, 7);
  return Number(dayIso.slice(8, 10)) <= Math.max(1, Math.min(28, payDay || 10)) ? prevMonth(month) : month;
}
