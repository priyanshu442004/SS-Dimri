import { NextResponse } from "next/server";
import { formatDate, toIsoDate, todayDateOnly } from "@/lib/dates";
import { AGE_BUCKETS, modeLabel } from "@/lib/domain/debtors";
import { debtorList, followUpLog, hasDebtorAccess, invoiceList } from "@/lib/services/debtors";
import { getContext } from "@/lib/session";
import { xlsxResponse, type Cell } from "@/lib/xlsx";

const STATUS = { PAID: "Paid", PART_PAID: "Part paid", UNPAID: "Unpaid", WRITTEN_OFF: "Written off" } as const;

/** Debtors report: one sheet each for debtors with ageing, invoices, payments and follow-ups. */
export async function GET() {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !(await hasDebtorAccess(ctx))) return new NextResponse("Not found", { status: 404 });
  const today = todayDateOnly(ctx.organization.timezone);
  const [invoices, log] = await Promise.all([invoiceList(ctx), followUpLog(ctx)]);
  const debtors = await debtorList(ctx, invoices);
  const sum = (k: (r: (typeof debtors)[number]) => number) => Math.round(debtors.reduce((s, r) => s + k(r), 0) * 100) / 100;
  const subtitle = `As on ${formatDate(today)}`;
  const title = (t: string) => `${ctx.organization.tradeName}: ${t}`;
  const rows: Cell[][] = [
    ["Client", "Invoices", "Billed", "Received", "TDS", "Balance", ...AGE_BUCKETS.map((b) => `${b} days`), "Oldest (days)", "Follow-up owner", "Next follow-up", "Promised on", "Promise missed", "Last follow-up", "Last answer"],
    ...debtors.map((r): Cell[] => [r.client, r.count, r.amount, r.received, r.tds, r.balance, ...AGE_BUCKETS.map((b) => r.age[b]), r.days, r.owner ?? "Administrators", r.next, r.promised, r.missed ? "Yes" : "", r.last?.followedOn, r.last?.response ?? r.last?.remark]),
    ["Total", debtors.reduce((s, r) => s + r.count, 0), sum((r) => r.amount), sum((r) => r.received), sum((r) => r.tds), sum((r) => r.balance), ...AGE_BUCKETS.map((b) => sum((r) => r.age[b]))],
  ];
  return xlsxResponse(`debtors-${toIsoDate(today)}.xlsx`, [
    { name: "Debtors", title: title("Debtors"), subtitle, rows, widths: [32, 9, 13, 13, 11, 13, 12, 12, 12, 12, 10, 20, 14, 14, 10, 14, 44] },
    { name: "Invoices", title: title("Invoices"), subtitle, widths: [32, 16, 13, 30, 13, 13, 13, 11, 13, 9, 12, 22], rows: [["Client", "Invoice no.", "Invoice date", "Description", "Due date", "Amount", "Received", "TDS", "Balance", "Days", "Status", "Received in"], ...invoices.map((i): Cell[] => [i.client, i.invoice, i.date, i.description, i.due, i.amount, i.received, i.tds, i.balance, i.balance ? i.days : null, STATUS[i.status], [...new Set(i.payments.map((p) => p.receivedIn).filter(Boolean))].join(", ")])] },
    { name: "Payments", title: title("Payments received"), subtitle, widths: [13, 32, 20, 13, 11, 12, 24, 22, 30], rows: [["Date", "Client", "Invoice", "Amount", "TDS", "Mode", "UTR / reference", "Received in", "Note"], ...invoices.flatMap((i) => i.payments.map((p): Cell[] => [p.paidOn, i.client, i.invoice ?? i.description, p.amount, p.tds, modeLabel(p.mode), p.reference, p.receivedIn, p.note]))] },
    { name: "Follow-ups", title: title("Follow-ups"), subtitle, widths: [13, 32, 14, 46, 14, 36, 14, 20], rows: [["Date", "Client", "How", "Client's answer", "Promised on", "Remark", "Next follow-up", "By"], ...log.map((f): Cell[] => [f.followedOn, f.debtor.client.tradeName, modeLabel(f.mode), f.response, f.promisedOn, f.remark, f.nextFollowUpOn, f.actor?.name ?? "ERP"])] },
  ]);
}
