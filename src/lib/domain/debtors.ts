// Debtors (tracker S.No. 206, 21 Dec 2026): balance, ageing, sharing a receipt over invoices, the reminder
// wording and reading an Excel row. Pure: no I/O. Money is counted in paise so sums never drift.

const DAY = 86_400_000;
const paise = (n: number) => Math.round(n * 100);
const rupees = (p: number) => p / 100;

export type Money = { amount: number; received: number; tds: number };
/** Still to come on an invoice: amount − received − TDS (never below 0). */
export const balanceOf = (i: Money) => Math.max(0, rupees(paise(i.amount) - paise(i.received) - paise(i.tds)));
/** The balance of a database sum over open invoices. */
export const dueSum = (s: { amount: unknown; receivedAmount: unknown; tdsAmount: unknown } | null | undefined) => balanceOf({ amount: Number(s?.amount ?? 0), received: Number(s?.receivedAmount ?? 0), tds: Number(s?.tdsAmount ?? 0) });
export const sumMoney = (list: readonly number[]) => rupees(list.reduce((s, n) => s + paise(n), 0));

export const AGE_BUCKETS = ["0-30", "31-60", "61-90", "90+"] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

/** Days since the invoice date (an invoice dated ahead counts 0). */
export const daysOutstanding = (invoiceDate: Date, today: Date) => Math.max(0, Math.round((today.getTime() - invoiceDate.getTime()) / DAY));
export const bucketOf = (days: number): AgeBucket => (days <= 30 ? "0-30" : days <= 60 ? "31-60" : days <= 90 ? "61-90" : "90+");

export const PAYMENT_MODES = { NEFT: "NEFT", RTGS: "RTGS", IMPS: "IMPS", UPI: "UPI", CHEQUE: "Cheque", CASH: "Cash", CARD: "Card", OTHER: "Other" } as const;
export type PaymentMode = keyof typeof PAYMENT_MODES;
export const PAYMENT_MODE_KEYS = Object.keys(PAYMENT_MODES) as [PaymentMode, ...PaymentMode[]];

export const FOLLOW_UP_MODES = { CALL: "Phone call", WHATSAPP: "WhatsApp", EMAIL: "Email", VISIT: "Visit" } as const;
export type FollowUpMode = keyof typeof FOLLOW_UP_MODES;
export const FOLLOW_UP_MODE_KEYS = Object.keys(FOLLOW_UP_MODES) as [FollowUpMode, ...FollowUpMode[]];
export const modeLabel = (m: string) => (m === "SYSTEM" ? "By the ERP" : (FOLLOW_UP_MODES as Record<string, string>)[m] ?? (PAYMENT_MODES as Record<string, string>)[m] ?? m);

export type Share = { id: string; amount: number; tds: number };

/**
 * One receipt over several invoices, the oldest first: money fills an invoice before TDS does.
 * `left` is what is more than everything outstanding (the caller refuses it).
 */
export function shareReceipt(invoices: readonly { id: string; balance: number }[], amount: number, tds: number): { shares: Share[]; left: number } {
  let cash = paise(amount);
  let tax = paise(tds);
  const shares: Share[] = [];
  for (const i of invoices) {
    const b = paise(i.balance);
    const c = Math.min(b, cash);
    const t = Math.min(b - c, tax);
    if (c + t > 0) shares.push({ id: i.id, amount: rupees(c), tds: rupees(t) });
    cash -= c;
    tax -= t;
    if (!cash && !tax) break;
  }
  return { shares, left: rupees(cash + tax) };
}

export type DebtorState = { balance: number; nextFollowUpOn: Date | null; promisedOn: Date | null };
/** A follow-up is due today (or was due earlier and not made). */
export const followUpDue = (d: DebtorState, today: Date) => d.balance > 0 && !!d.nextFollowUpOn && d.nextFollowUpOn <= today;
/** The client promised to pay by a day that has passed, and money is still outstanding. */
export const promiseMissed = (d: DebtorState, today: Date) => d.balance > 0 && !!d.promisedOn && d.promisedOn < today;

/** May the ERP itself write to the client today? Not while a promised date is still ahead, and not more often than set. */
export function clientReminderDue(v: { autoRemind: boolean; everyDays: number; lastOn: Date | null; promisedOn: Date | null; oldestDue: Date | null }, today: Date): boolean {
  if (!v.autoRemind || !v.oldestDue || v.oldestDue >= today) return false;
  if (v.promisedOn && v.promisedOn >= today) return false;
  return !v.lastOn || (today.getTime() - v.lastOn.getTime()) / DAY >= Math.max(1, v.everyDays);
}

// ---------------------------------------------------------------- reminder wording

export const REMINDER_FIELDS = { client: "client's name", amount: "total outstanding", invoices: "list of invoices", date: "today's date", firm: "our firm's name" } as const;
export const DEFAULT_SUBJECT = "Payment reminder: {amount} outstanding, {firm}";
export const DEFAULT_BODY = `Dear {client},

This is a gentle reminder that {amount} is outstanding as on {date} against the following:

{invoices}

Kindly arrange the payment at the earliest and share the UTR / payment details with us. If you have already paid, please ignore this message.

Regards,
{firm}`;

export const fillTemplate = (text: string, v: Record<keyof typeof REMINDER_FIELDS, string>) => text.replace(/\{(client|amount|invoices|date|firm)\}/g, (_, k: keyof typeof REMINDER_FIELDS) => v[k]);

// ---------------------------------------------------------------- Excel import

export const INVOICE_HEADERS = ["Client", "Invoice no.", "Invoice date", "Invoice amount", "Amount received", "TDS", "Received on", "Mode", "UTR / reference", "Received in account", "Due date", "Description", "Follow-up owner", "Next follow-up date"] as const;

const COLUMNS: { key: string; re: RegExp }[] = [
  { key: "client", re: /^(client|client name|name of (the )?client|party|party name|debtor)$/ },
  { key: "invoice", re: /^(invoice|bill|inv)\s*(no|number|#)?$/ },
  { key: "date", re: /^(invoice|bill|inv)?\s*(date|dt)$/ },
  { key: "amount", re: /^(invoice|bill|total|gross|net)?\s*(amount|amt|value)$/ },
  { key: "received", re: /^(amount|amt|payment)?\s*(received|recd|paid)(\s*(amount|amt))?$/ },
  { key: "tds", re: /^tds(\s*(amount|amt|deducted))?$/ },
  { key: "paidOn", re: /^(received on|date of (receipt|payment)|(payment|receipt|received) date)$/ },
  { key: "mode", re: /^(payment )?mode( of payment)?$/ },
  { key: "reference", re: /^(utr.*|reference|ref( no)?|cheque no|transaction no)$/ },
  { key: "account", re: /^(received in.*|account|bank account|bank)$/ },
  { key: "due", re: /^due date$/ },
  { key: "description", re: /^(description|particulars|service|nature of work|remarks?)$/ },
  { key: "owner", re: /^(follow ?up (owner|by)|responsible|owner)$/ },
  { key: "next", re: /^next follow ?up( date| on)?$/ },
];
const norm = (s: string) => s.toLowerCase().replace(/\*|₹|\(.*?\)/g, " ").replace(/[^a-z0-9/# ]+/g, " ").replace(/\s*\/\s*/g, " / ").replace(/\s+/g, " ").trim();

/** Column of each field, or null when the row is not the heading row (client and amount are needed). */
export function mapInvoiceHeaders(cells: readonly string[]): Record<string, number> | null {
  const out: Record<string, number> = {};
  cells.forEach((c, i) => {
    const n = norm(c);
    const hit = COLUMNS.find((x) => out[x.key] === undefined && x.re.test(n));
    if (hit) out[hit.key] = i;
  });
  return out.client !== undefined && out.amount !== undefined ? out : null;
}

/** DD-MM-YYYY, DD/MM/YY, YYYY-MM-DD, 5 Dec 2026, or Excel's day number. */
export function readDate(text: string): string | null | undefined {
  const t = text.trim();
  if (!t || t === "-") return undefined;
  const iso = (y: number, m: number, d: number) => {
    const x = new Date(Date.UTC(y, m - 1, d));
    return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d && y >= 2000 && y <= 2100 ? x.toISOString().slice(0, 10) : null;
  };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t);
  if (m) return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[-\s]([a-z]{3})[a-z]*[-\s,]+(\d{2}|\d{4})$/i.exec(t);
  if (m) {
    const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].toLowerCase()) + 1;
    return month ? iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], month, +m[1]) : null;
  }
  if (/^\d{5}(\.\d+)?$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(+t) * DAY).toISOString().slice(0, 10);
  return null;
}

const readMoney = (text: string): number | null => {
  const t = text.replace(/[₹,\s]|rs\.?|inr/gi, "");
  if (!t || t === "-") return 0;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n < 1e12 ? Math.round(n * 100) / 100 : null;
};

export type InvoiceRow = {
  client: string; invoice: string | null; date: string | null; amount: number; received: number; tds: number; paidOn: string | null; mode: PaymentMode;
  reference: string | null; account: string | null; due: string | null; description: string | null; owner: string | null; next: string | null;
};

export function readInvoiceRow(cells: readonly string[], map: Record<string, number>): { skip: true } | { errors: string[] } | { row: InvoiceRow } {
  const get = (k: string) => (map[k] === undefined ? "" : (cells[map[k]] ?? "").trim());
  const client = get("client");
  if (!client || /^(grand )?total/i.test(client)) return { skip: true };
  const errors: string[] = [];
  const money = (k: string, label: string) => { const n = readMoney(get(k)); if (n === null) errors.push(`${label} "${get(k)}" is not an amount`); return n ?? 0; };
  const date = (k: string, label: string) => { const d = readDate(get(k)); if (d === null) errors.push(`${label} "${get(k)}" is not a date (use DD-MM-YYYY)`); return d ?? null; };
  const row: InvoiceRow = {
    client, invoice: get("invoice") || null, date: date("date", "Invoice date"), amount: money("amount", "Invoice amount"), received: money("received", "Amount received"), tds: money("tds", "TDS"),
    paidOn: date("paidOn", "Received on"), mode: PAYMENT_MODE_KEYS.find((m) => m === get("mode").toUpperCase()) ?? "OTHER", reference: get("reference") || null, account: get("account") || null,
    due: date("due", "Due date"), description: get("description") || null, owner: get("owner") || null, next: date("next", "Next follow-up date"),
  };
  if (!errors.length && row.amount <= 0) errors.push("Invoice amount is missing");
  if (paise(row.received) + paise(row.tds) > paise(row.amount)) errors.push("Received + TDS is more than the invoice amount");
  return errors.length ? { errors } : { row };
}
