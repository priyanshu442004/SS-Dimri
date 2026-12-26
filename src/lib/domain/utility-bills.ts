// Utility bills (client's Utility Bill Tracker, 3 Dec 2026) as pure functions: the repeat cycles, the state
// of a bill on a day, and reading an Excel row (our template or the client's "Bills Master" sheet).
//
//   internal due date = last date − lead days (2 in the SSDA sheet)
//   from the internal due date: daily reminder to the Maker and the Checker, and the bill sits in their
//   morning plan; from the last (final) date: the Owner too; until the bill is marked Paid.

import { maskBill } from "./card-mask";

export const BILL_FREQUENCIES = {
  MONTHLY: "Monthly",
  MONTH_END: "Month end",
  QUARTERLY: "Quarterly",
  HALF_YEARLY: "Half-yearly",
  YEARLY: "Yearly",
  EVERY_N_DAYS: "Every N days",
  ONE_TIME: "One-time",
} as const;
export type BillFrequency = keyof typeof BILL_FREQUENCIES;
export const BILL_FREQUENCY_KEYS = Object.keys(BILL_FREQUENCIES) as BillFrequency[];

const DAY = 86_400_000;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const lastDay = (y: number, m: number) => utc(y, m + 1, 0).getUTCDate();
export const isoOf = (d: Date) => d.toISOString().slice(0, 10);
export const addDaysUtc = (d: Date, n: number) => new Date(d.getTime() + n * DAY);

/** The same day of the month `months` later; a 30 / 31 becomes the last day of a short month. */
function addMonths(d: Date, months: number, dueDay?: number | null): Date {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const target = utc(y, m, 1);
  const want = dueDay && dueDay > 0 ? dueDay : d.getUTCDate();
  return utc(target.getUTCFullYear(), target.getUTCMonth(), Math.min(want, lastDay(target.getUTCFullYear(), target.getUTCMonth())));
}

export type BillRule = { frequency: string; dueDay?: number | null; everyNDays?: number | null };

/** The last date of the cycle after `due` (null for a one-time bill). */
export function nextCycleDue(rule: BillRule, due: Date): Date | null {
  switch (rule.frequency as BillFrequency) {
    case "MONTHLY": return addMonths(due, 1, rule.dueDay);
    case "MONTH_END": { const n = utc(due.getUTCFullYear(), due.getUTCMonth() + 1, 1); return utc(n.getUTCFullYear(), n.getUTCMonth(), lastDay(n.getUTCFullYear(), n.getUTCMonth())); }
    case "QUARTERLY": return addMonths(due, 3, rule.dueDay);
    case "HALF_YEARLY": return addMonths(due, 6, rule.dueDay);
    case "YEARLY": return addMonths(due, 12, rule.dueDay);
    case "EVERY_N_DAYS": return rule.everyNDays && rule.everyNDays > 0 ? addDaysUtc(due, rule.everyNDays) : null;
    default: return null;
  }
}

/** Cycles of a bill falling between `from` and `to` (for the calendar), starting with the current one. */
export function cyclesBetween(rule: BillRule, current: Date, from: Date, to: Date, max = 24): Date[] {
  const out: Date[] = [];
  let d: Date | null = current;
  for (let i = 0; d && d <= to && i < max; i++) {
    if (d >= from) out.push(d);
    d = nextCycleDue(rule, d);
  }
  return out;
}

export const internalDueOf = (due: Date, leadDays: number) => addDaysUtc(due, -Math.max(0, leadDays));

/**
 * NO_DATE    no next due date entered
 * SCHEDULED  internal due date more than 7 days away
 * UPCOMING   internal due date within 7 days
 * DUE        internal due date reached (Maker + Checker reminded daily, in their morning plan)
 * FINAL_DAY  the last date to pay is today (Owner reminded too)
 * OVERDUE    the last date has passed and it is not paid (Maker, Checker, Owner reminded daily)
 */
export type BillState = "NO_DATE" | "SCHEDULED" | "UPCOMING" | "DUE" | "FINAL_DAY" | "OVERDUE";
export const BILL_STATE_LABELS: Record<BillState, string> = {
  NO_DATE: "Due date needed", SCHEDULED: "Scheduled", UPCOMING: "Coming up", DUE: "Pay now", FINAL_DAY: "Last day today", OVERDUE: "Overdue",
};

export function billState(b: { nextDueDate: Date | null; leadDays: number }, today: Date): BillState {
  if (!b.nextDueDate) return "NO_DATE";
  const due = b.nextDueDate.getTime();
  const t = today.getTime();
  if (t > due) return "OVERDUE";
  if (t === due) return "FINAL_DAY";
  const internal = internalDueOf(b.nextDueDate, b.leadDays).getTime();
  if (t >= internal) return "DUE";
  return internal - t <= 7 * DAY ? "UPCOMING" : "SCHEDULED";
}

/** Reminders and the morning plan apply from the internal due date until paid. */
export const needsAction = (s: BillState) => s === "DUE" || s === "FINAL_DAY" || s === "OVERDUE";
/** The Owner joins from the last date. */
export const ownerInvolved = (s: BillState) => s === "FINAL_DAY" || s === "OVERDUE";

export const daysOverdue = (due: Date, today: Date) => Math.max(0, Math.round((today.getTime() - due.getTime()) / DAY));

// ---------------------------------------------------------------- reading an Excel row

/** Our template's columns, in order (the client's own "Bills Master" headings are read too). */
export const BILL_TEMPLATE_HEADERS = [
  "Utility / bill name", "Provider", "Account / consumer no.", "Location", "Frequency", "Every N days",
  "Internal due date", "Last due date", "Amount (usual)", "Maker", "Checker", "Owner", "Remark",
] as const;

const HEADER_ALIASES: Record<string, string[]> = {
  name: ["utility / bill name", "utility name", "bill name", "bills name & number", "bills name", "name", "utility"],
  provider: ["provider", "company", "service provider"],
  account: ["account / consumer no.", "account no.", "account number", "consumer no.", "consumer number", "ca no.", "account / consumer number"],
  location: ["location", "place", "premises"],
  frequency: ["frequency", "repeat type", "repeat"],
  dueDay: ["due day", "due day (1-31)"],
  dueMonth: ["due month (1-12)", "due month"],
  everyNDays: ["every n days", "every n days (days)"],
  oneTimeDate: ["last / one-time due date"],
  internalDue: ["internal due date", "internal due"],
  lastDue: ["last due date", "next due date", "due date (last date)", "final due date", "last date to pay"],
  amount: ["amount (usual)", "amount (₹)", "amount", "usual amount"],
  maker: ["maker"],
  checker: ["checker"],
  owner: ["owner"],
  leadDays: ["lead days"],
  remark: ["remark", "remarks", "due date (as per bill)"],
};

const clean = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const normHead = (h: string) => h.toLowerCase().replace(/\s+/g, " ").replace(/[*]/g, "").trim();

/** Which column holds each field, from the header row (null when it is not a header row). */
export function mapBillHeaders(row: unknown[]): Record<string, number> | null {
  const map: Record<string, number> = {};
  row.forEach((cell, i) => {
    const h = normHead(clean(cell));
    for (const [field, names] of Object.entries(HEADER_ALIASES)) if (!(field in map) && names.includes(h)) map[field] = i;
  });
  return "name" in map && ("frequency" in map || "lastDue" in map) ? map : null;
}

const FREQ_WORDS: Record<string, BillFrequency> = {
  monthly: "MONTHLY", "every month": "MONTHLY", "month end": "MONTH_END", "month-end": "MONTH_END", quarterly: "QUARTERLY",
  "half-yearly": "HALF_YEARLY", "half yearly": "HALF_YEARLY", "six monthly": "HALF_YEARLY", yearly: "YEARLY", annual: "YEARLY", annually: "YEARLY",
  "every n days": "EVERY_N_DAYS", "every n day": "EVERY_N_DAYS", "one-time": "ONE_TIME", "one time": "ONE_TIME", once: "ONE_TIME",
};
export function parseFrequency(v: unknown): BillFrequency | null {
  const s = clean(v).toLowerCase();
  if (!s) return null;
  if ((BILL_FREQUENCY_KEYS as string[]).includes(s.toUpperCase().replace(/[ -]/g, "_"))) return s.toUpperCase().replace(/[ -]/g, "_") as BillFrequency;
  if (FREQ_WORDS[s]) return FREQ_WORDS[s];
  if (/^every \d+ days?$/.test(s)) return "EVERY_N_DAYS";
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A date cell: an Excel date, "2026-12-31", "31-12-2026", "31/12/2026" or "31-Dec-2026". Undefined = blank, null = not a date. */
export function parseBillDate(v: unknown): Date | null | undefined {
  if (v === null || v === undefined || clean(v) === "") return undefined;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return utc(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate() + (v.getUTCHours() >= 12 ? 1 : 0));
  if (typeof v === "number" && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * DAY);
  const s = clean(v);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return valid(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[- ]([A-Za-z]{3})[A-Za-z]*[- ](\d{4})$/);
  if (m && MONTHS.includes(m[2].toLowerCase())) return valid(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  return null;
}
function valid(y: number, m: number, d: number): Date | null {
  if (m < 1 || m > 12 || d < 1 || d > lastDay(y, m - 1)) return null;
  return utc(y, m - 1, d);
}

/** The first last-date on or after `today` from a rule (when the sheet gives Due Day / Month instead of a date). */
export function firstDueFromRule(freq: BillFrequency, today: Date, o: { dueDay?: number | null; dueMonth?: number | null; everyNDays?: number | null; lastDue?: Date | null }): Date | null {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  if (freq === "MONTH_END") return utc(y, m, lastDay(y, m));
  if (freq === "MONTHLY" || freq === "QUARTERLY" || freq === "HALF_YEARLY") {
    if (!o.dueDay) return null;
    const thisMonth = utc(y, m, Math.min(o.dueDay, lastDay(y, m)));
    return thisMonth >= today ? thisMonth : addMonths(thisMonth, 1, o.dueDay);
  }
  if (freq === "YEARLY") {
    if (!o.dueDay || !o.dueMonth) return null;
    const thisYear = utc(y, o.dueMonth - 1, Math.min(o.dueDay, lastDay(y, o.dueMonth - 1)));
    return thisYear >= today ? thisYear : addMonths(thisYear, 12, o.dueDay);
  }
  if (freq === "EVERY_N_DAYS") {
    if (!o.lastDue || !o.everyNDays) return null;
    let d = o.lastDue;
    for (let i = 0; d < today && i < 400; i++) d = addDaysUtc(d, o.everyNDays);
    return d;
  }
  return o.lastDue ?? null;
}

export type BillRowInput = {
  row: number;
  name: string;
  provider: string | null;
  accountNumber: string | null;
  location: string | null;
  frequency: BillFrequency;
  everyNDays: number | null;
  dueDay: number | null;
  nextDueDate: Date | null;
  leadDays: number;
  usualAmount: number | null;
  maker: string;
  checker: string;
  owner: string | null;
  remark: string | null;
};

/** One sheet row → a bill, or the reasons it is rejected. People are matched later (by name). */
export function readBillRow(cells: unknown[], map: Record<string, number>, row: number, today: Date, defaults: { leadDays: number; maker?: string; checker?: string; owner?: string }, opts: { allowNoDate?: boolean } = {}): { bill: BillRowInput } | { errors: string[] } | { skip: true } {
  const at = (f: string) => (f in map ? cells[map[f]] : undefined);
  const name = clean(at("name"));
  const nonEmpty = cells.some((c) => clean(c) !== "");
  if (!nonEmpty) return { skip: true };
  const errors: string[] = [];
  if (!name) errors.push("Utility / bill name is missing");
  const freqRaw = clean(at("frequency"));
  const frequency = parseFrequency(freqRaw);
  if (!freqRaw && !frequency) errors.push("Frequency is missing");
  else if (!frequency) errors.push(`Frequency "${freqRaw}" is not one of: ${Object.values(BILL_FREQUENCIES).join(", ")}`);
  const nRaw = clean(at("everyNDays"));
  const fromFreq = freqRaw.match(/every (\d+) days?/i);
  const everyNDays = nRaw ? Number(nRaw) : fromFreq ? Number(fromFreq[1]) : null;
  if (frequency === "EVERY_N_DAYS" && (!everyNDays || !Number.isInteger(everyNDays) || everyNDays < 1 || everyNDays > 400)) errors.push("Every N days needs the number of days (1–400)");
  const dueDayRaw = clean(at("dueDay"));
  const dueDay = dueDayRaw ? Number(dueDayRaw) : null;
  if (dueDayRaw && (!Number.isInteger(dueDay) || dueDay! < 1 || dueDay! > 31)) errors.push(`Due day "${dueDayRaw}" must be 1–31`);
  const dueMonthRaw = clean(at("dueMonth"));
  const dueMonth = dueMonthRaw ? Number(dueMonthRaw) : null;
  if (dueMonthRaw && (!Number.isInteger(dueMonth) || dueMonth! < 1 || dueMonth! > 12)) errors.push(`Due month "${dueMonthRaw}" must be 1–12`);

  const lastDue = parseBillDate(at("lastDue"));
  const oneTime = parseBillDate(at("oneTimeDate"));
  const internal = parseBillDate(at("internalDue"));
  if (lastDue === null) errors.push(`Last due date "${clean(at("lastDue"))}" is not a date (use DD-MM-YYYY)`);
  if (oneTime === null) errors.push(`Last / one-time due date "${clean(at("oneTimeDate"))}" is not a date (use DD-MM-YYYY)`);
  if (internal === null) errors.push(`Internal due date "${clean(at("internalDue"))}" is not a date (use DD-MM-YYYY)`);
  const leadRaw = clean(at("leadDays"));
  let leadDays = leadRaw ? Number(leadRaw) : defaults.leadDays;
  if (leadRaw && (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > 60)) { errors.push(`Lead days "${leadRaw}" must be 0–60`); leadDays = defaults.leadDays; }

  let nextDueDate: Date | null = lastDue ?? null;
  if (!nextDueDate && frequency) nextDueDate = firstDueFromRule(frequency, today, { dueDay, dueMonth, everyNDays, lastDue: oneTime ?? null });
  if (nextDueDate && internal) {
    if (internal > nextDueDate) errors.push("Internal due date is after the last due date");
    else leadDays = Math.round((nextDueDate.getTime() - internal.getTime()) / DAY);
  }
  if (!nextDueDate && !opts.allowNoDate && frequency) errors.push("Last due date is missing (or Due day for a monthly bill / Last due date for Every N days)");

  const amountRaw = clean(at("amount")).replace(/[₹,\s]/g, "");
  const usualAmount = amountRaw ? Number(amountRaw) : null;
  if (amountRaw && (!Number.isFinite(usualAmount) || usualAmount! < 0)) errors.push(`Amount "${clean(at("amount"))}" is not a number`);
  const maker = clean(at("maker")) || defaults.maker || "";
  const checker = clean(at("checker")) || defaults.checker || "";
  if (!maker) errors.push("Maker is missing");
  if (!checker) errors.push("Checker is missing");
  const owner = clean(at("owner")) || defaults.owner || null;
  if (errors.length) return { errors };
  if (frequency === "ONE_TIME" || frequency === "YEARLY" || frequency === "MONTH_END") { /* no due day needed */ }
  return {
    bill: maskBill({
      row, name, provider: clean(at("provider")) || null, accountNumber: clean(at("account")) || null, location: clean(at("location")) || null,
      frequency: frequency!, everyNDays: frequency === "EVERY_N_DAYS" ? everyNDays : null,
      dueDay: frequency === "MONTHLY" || frequency === "QUARTERLY" || frequency === "HALF_YEARLY" || frequency === "YEARLY" ? (dueDay ?? nextDueDate?.getUTCDate() ?? null) : null,
      nextDueDate, leadDays, usualAmount: usualAmount ?? null, maker, checker, owner, remark: clean(at("remark")) || null,
    }),
  };
}

/** Same bill = same name and account number (case and spaces ignored). */
export const billKey = (name: string, account: string | null) => `${name.toLowerCase().replace(/\s+/g, " ").trim()}|${(account ?? "").toLowerCase().replace(/\s+/g, "")}`;

// The utility bills live inside Trackers (client, 21 Dec 2026): Trackers → Utility bills → Bills / Payment log / Add.
export const BILL_SECTIONS = ["bills", "payments", "add"] as const;
export type BillSection = (typeof BILL_SECTIONS)[number];
export function billsHref(o: { sub?: BillSection; show?: string; q?: string } = {}): string {
  const p = new URLSearchParams({ tab: "utility" });
  if (o.sub && o.sub !== "bills") p.set("sub", o.sub);
  if (o.show) p.set("show", o.show);
  if (o.q) p.set("q", o.q);
  return `/app/trackers?${p.toString()}`;
}
export const billHref = (id: string) => `/app/trackers/utility-bills/${id}`;
/** Where an address of the old Utility bills page (saved links, old notifications) goes now. */
export function oldBillsHref(sp: Record<string, string | string[] | undefined>): string {
  const s = (k: string) => (typeof sp[k] === "string" && sp[k] ? (sp[k] as string) : undefined);
  const sub = BILL_SECTIONS.find((x) => x === s("tab"));
  return billsHref({ sub, show: s("show"), q: s("q") });
}
