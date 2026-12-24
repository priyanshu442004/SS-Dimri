import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zCheckbox, zInt, zIsoDate, zMoney, zOptionalText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, isoDateInTz, minutesOfDayInTz, toIsoDate, todayDateOnly } from "@/lib/dates";
import {
  balanceOf, bucketOf, clientReminderDue, daysOutstanding, DEFAULT_BODY, DEFAULT_SUBJECT, fillTemplate, FOLLOW_UP_MODE_KEYS, followUpDue, mapInvoiceHeaders, PAYMENT_MODE_KEYS,
  promiseMissed, readInvoiceRow, REMINDER_FIELDS, shareReceipt, sumMoney, type AgeBucket, type InvoiceRow,
} from "@/lib/domain/debtors";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { readObject } from "@/lib/storage/s3";
import { readTableFile, TableFileError } from "@/lib/table-file";
import type { SheetPreview, SheetRowCheck } from "@/components/sheet-import";
import { audit } from "./audit";
import { clientScope } from "./clients";
import { storeUpload } from "./files";
import { sendMail, textEmail } from "./mailer";
import { messagingSettings, sendWhatsApp, waNumber } from "./messaging";
import { notifyEmployees, notifyRoles } from "./notifications";

// Debtors (tracker S.No. 206, 21 Dec 2026): what every client owes, invoice by invoice; one follow-up owner per
// client with a next date and a log; part payments with TDS; reminders to the client; escalation of missed promises.
// An invoice is a ClientDue; its received and TDS amounts are always the sums of its payments.

type Tx = Prisma.TransactionClient;
const NOBODY = "00000000-0000-0000-0000-000000000000";
export const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const nm = (e: { firstName: string; lastName: string | null } | null | undefined) => (e ? `${e.firstName} ${e.lastName ?? ""}`.trim() : null);
const money = (d: { amount: unknown; receivedAmount: unknown; tdsAmount: unknown }) => ({ amount: Number(d.amount), received: Number(d.receivedAmount), tds: Number(d.tdsAmount) });

// ---------------------------------------------------------------- who sees what

export const canManageDues = (ctx: AppContext) => can(ctx, "dues.manage");

/** Those with "Debtors & fees" see the clients they see; everyone sees the debtors they follow up. */
const clientsWhere = (ctx: AppContext): Prisma.ClientWhereInput => {
  const own: Prisma.ClientWhereInput = { organizationId: ctx.organization.id, debtor: { is: { ownerEmployeeId: ctx.employee?.id ?? NOBODY } } };
  return canManageDues(ctx) ? { OR: [clientScope(ctx), own] } : own;
};

/** Someone without the right still gets the page when a debtor is theirs to follow up. */
export async function hasDebtorAccess(ctx: AppContext): Promise<boolean> {
  if (canManageDues(ctx)) return true;
  if (!ctx.employee) return false;
  return !!(await prisma.debtor.findFirst({ where: { organizationId: ctx.organization.id, ownerEmployeeId: ctx.employee.id }, select: { id: true } }));
}

async function clientFor(ctx: AppContext, clientId: string) {
  const c = await prisma.client.findFirst({ where: { AND: [clientsWhere(ctx), { id: clientId }] }, select: { id: true, tradeName: true } });
  if (!c) throw new BusinessRuleError("Client not found.");
  return c;
}
const needManage = (ctx: AppContext) => { if (!canManageDues(ctx)) throw new BusinessRuleError("Only those with the Debtors & fees right can record invoices and payments. You can log follow-ups."); };

// ---------------------------------------------------------------- settings

export async function debtorSettings(organizationId: string) {
  const s = await prisma.debtorSettings.findUnique({ where: { organizationId }, include: { approvedBy: { select: { name: true } } } });
  return {
    autoRemind: s?.autoRemind ?? false, remindEveryDays: s?.remindEveryDays ?? 7, emailSubject: s?.emailSubject || DEFAULT_SUBJECT, emailBody: s?.emailBody || DEFAULT_BODY,
    whatsappTemplate: s?.whatsappTemplate ?? null, whatsappLanguage: s?.whatsappLanguage ?? "en", accounts: s?.accounts.length ? s.accounts : ["Firm's bank account", "Cash", "Other"],
    approvedAt: s?.approvedAt ?? null, approvedBy: s?.approvedBy?.name ?? null,
  };
}

export const debtorSettingsSchema = z.object({
  autoRemind: zCheckbox,
  remindEveryDays: zInt(1, 90),
  emailSubject: z.string({ error: "Write a subject" }).min(5, "Write a subject").max(200),
  emailBody: z.string({ error: "Write the message" }).min(30, "Write the message").max(5000).refine((t) => t.includes("{amount}") || t.includes("{invoices}"), "Keep {amount} or {invoices} in the message, so the client knows what is due"),
  whatsappTemplate: z.string().regex(/^[a-z0-9_]{1,200}$/, "Small letters, digits and _ only, as in Meta").optional(),
  whatsappLanguage: z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/, "e.g. en or en_US").default("en"),
  accounts: z.string({ error: "Name at least one account" }).max(1000),
});

export async function saveDebtorSettings(ctx: AppContext, v: z.infer<typeof debtorSettingsSchema>) {
  if (!can(ctx, "org.manage")) throw new BusinessRuleError("Only an administrator can approve the reminder wording.");
  const accounts = [...new Set(v.accounts.split(/[\n,]/).map((a) => a.trim()).filter(Boolean))].slice(0, 20);
  if (!accounts.length) throw new BusinessRuleError("Name at least one account a payment can be received in.");
  const data = { autoRemind: v.autoRemind, remindEveryDays: v.remindEveryDays, emailSubject: v.emailSubject, emailBody: v.emailBody, whatsappTemplate: v.whatsappTemplate ?? null, whatsappLanguage: v.whatsappLanguage, accounts, approvedById: ctx.user.id, approvedAt: new Date() };
  await prisma.$transaction(async (tx) => {
    await tx.debtorSettings.upsert({ where: { organizationId: ctx.organization.id }, update: data, create: { organizationId: ctx.organization.id, ...data } });
    await audit(tx, ctx, "debtors.settings", "organization", ctx.organization.id, { autoRemind: v.autoRemind, everyDays: v.remindEveryDays });
  });
}

// ---------------------------------------------------------------- invoices

export const invoiceSchema = z.object({
  referenceNumber: zOptionalText(80),
  invoiceDate: zIsoDate,
  description: zOptionalText(300),
  amount: zMoney.refine((n) => n > 0, "Enter the invoice amount"),
  dueDate: zIsoDate.optional(),
  clientServiceId: z.uuid().optional(),
  notes: zOptionalText(1000),
});

/** Who follows a client up when nobody is chosen: the Team Leader of its allocation, else the person's reporting senior, else the person. */
async function defaultOwner(tx: Tx, clientId: string): Promise<string | null> {
  const a = await tx.teamAllocation.findMany({ where: { clientId, status: "ACTIVE" }, orderBy: { startDate: "asc" }, select: { teamLeaderEmployeeId: true, reportsToEmployeeId: true, employeeId: true } });
  return a.find((x) => x.teamLeaderEmployeeId)?.teamLeaderEmployeeId ?? a.find((x) => x.reportsToEmployeeId)?.reportsToEmployeeId ?? a[0]?.employeeId ?? null;
}

/** The client's debtor card, with the first follow-up on the due date (or 30 days after the invoice), never in the past. */
async function openDebtor(tx: Tx, organizationId: string, clientId: string, today: Date, inv: { due: Date | null; date: Date }, set: { ownerId?: string | null; next?: Date | null } = {}) {
  const first = set.next ?? inv.due ?? addDays(inv.date, 30);
  const next = first > today ? first : today;
  const d = await tx.debtor.findUnique({ where: { clientId } });
  if (!d) return tx.debtor.create({ data: { organizationId, clientId, ownerEmployeeId: set.ownerId ?? (await defaultOwner(tx, clientId)), nextFollowUpOn: next } });
  return tx.debtor.update({ where: { id: d.id }, data: { ...(set.ownerId ? { ownerEmployeeId: set.ownerId } : {}), ...(set.next || !d.nextFollowUpOn || next < d.nextFollowUpOn ? { nextFollowUpOn: next } : {}) } });
}

export async function createInvoice(ctx: AppContext, clientId: string, v: z.infer<typeof invoiceSchema>, file?: File | null) {
  needManage(ctx);
  const client = await clientFor(ctx, clientId);
  const today = todayDateOnly(ctx.organization.timezone);
  if (dateOnly(v.invoiceDate) > today) throw new BusinessRuleError("The invoice date cannot be in the future.");
  if (v.dueDate && v.dueDate < v.invoiceDate) throw new BusinessRuleError("The due date cannot be before the invoice date.");
  if (v.clientServiceId && !(await prisma.clientService.findFirst({ where: { id: v.clientServiceId, clientId }, select: { id: true } }))) throw new BusinessRuleError("That service does not belong to this client.");
  if (v.referenceNumber && (await prisma.clientDue.findFirst({ where: { organizationId: ctx.organization.id, clientId, referenceNumber: { equals: v.referenceNumber, mode: "insensitive" } }, select: { id: true } }))) {
    throw new BusinessRuleError(`Invoice ${v.referenceNumber} is already recorded for ${client.tradeName}.`);
  }
  const stored = file ? await storeUpload(ctx, file, { area: "clients", ownerId: clientId }) : null;
  return prisma.$transaction(async (tx) => {
    const d = await tx.clientDue.create({
      data: {
        organizationId: ctx.organization.id, clientId, clientServiceId: v.clientServiceId, referenceNumber: v.referenceNumber, invoiceDate: dateOnly(v.invoiceDate),
        description: v.description || (v.referenceNumber ? `Invoice ${v.referenceNumber}` : "Professional fees"), amount: v.amount, dueDate: v.dueDate ? dateOnly(v.dueDate) : null, notes: v.notes,
        invoiceFileId: stored?.id, createdById: ctx.user.id,
      },
    });
    await openDebtor(tx, ctx.organization.id, clientId, today, { due: d.dueDate, date: d.invoiceDate! });
    await audit(tx, ctx, "client_due.created", "client_due", d.id, { invoice: v.referenceNumber ?? null, amount: v.amount });
    return d;
  });
}

export async function attachInvoice(ctx: AppContext, dueId: string, file: File) {
  needManage(ctx);
  const due = await prisma.clientDue.findFirst({ where: { id: dueId, organizationId: ctx.organization.id, client: clientsWhere(ctx) }, select: { id: true, clientId: true } });
  if (!due) throw new BusinessRuleError("Invoice not found.");
  const stored = await storeUpload(ctx, file, { area: "clients", ownerId: due.clientId });
  await prisma.$transaction(async (tx) => {
    await tx.clientDue.update({ where: { id: due.id }, data: { invoiceFileId: stored.id } });
    await audit(tx, ctx, "client_due.invoice_attached", "client_due", due.id, { name: file.name });
  });
}

// ---------------------------------------------------------------- payments

export const receiptSchema = z.object({
  clientDueId: z.uuid().optional(), // blank = the oldest invoices first
  paidOn: zIsoDate,
  amount: zMoney.default(0),
  tds: zMoney.default(0),
  mode: z.enum(PAYMENT_MODE_KEYS, { error: "Choose how it was paid" }),
  reference: zOptionalText(120),
  receivedIn: z.string({ error: "Choose the account" }).min(1, "Choose the account").max(120),
  note: zOptionalText(1000),
  promisedOn: zIsoDate.optional(),
});

/** Received and TDS of an invoice from its payments; paid in full closes it, and removing a payment opens it again. */
async function recount(tx: Tx, dueId: string) {
  const [due, sum] = await Promise.all([tx.clientDue.findUniqueOrThrow({ where: { id: dueId } }), tx.clientDuePayment.aggregate({ where: { clientDueId: dueId }, _sum: { amount: true, tds: true } })]);
  const received = Number(sum._sum.amount ?? 0);
  const tds = Number(sum._sum.tds ?? 0);
  const left = balanceOf({ amount: Number(due.amount), received, tds });
  const status = left <= 0 ? "SETTLED" : due.status === "SETTLED" ? "OPEN" : due.status;
  await tx.clientDue.update({ where: { id: dueId }, data: { receivedAmount: received, tdsAmount: tds, status, settledAt: status === "SETTLED" ? (due.settledAt ?? new Date()) : null } });
}

async function balanceIn(tx: Tx, clientId: string) {
  const g = await tx.clientDue.aggregate({ where: { clientId, status: "OPEN" }, _sum: { amount: true, receivedAmount: true, tdsAmount: true } });
  return balanceOf({ amount: Number(g._sum.amount ?? 0), received: Number(g._sum.receivedAmount ?? 0), tds: Number(g._sum.tdsAmount ?? 0) });
}

/** The follow-up line in a plan not yet reported is answered: the follow-up was made, or nothing is owed any more. */
const closePlanLines = (tx: Tx, debtorId: string) =>
  tx.dailyPlanItem.updateMany({ where: { debtorId, OR: [{ status: null }, { status: { not: "DONE" } }], plan: { eodSubmittedAt: null } }, data: { status: "DONE", reason: null, pendingWith: null } });

/** Everything is paid (or written off): no follow-up, no promise, no plan line. */
export async function closeIfClear(tx: Tx, clientId: string): Promise<boolean> {
  if ((await balanceIn(tx, clientId)) > 0) return false;
  const d = await tx.debtor.findUnique({ where: { clientId }, select: { id: true } });
  if (d) {
    await tx.debtor.update({ where: { id: d.id }, data: { nextFollowUpOn: null, promisedOn: null, promiseEscalatedAt: null } });
    await closePlanLines(tx, d.id);
  }
  return true;
}

export async function recordReceipt(ctx: AppContext, clientId: string, v: z.infer<typeof receiptSchema>) {
  needManage(ctx);
  const client = await clientFor(ctx, clientId);
  const today = todayDateOnly(ctx.organization.timezone);
  const paidOn = dateOnly(v.paidOn);
  if (paidOn > today) throw new BusinessRuleError("The payment date cannot be in the future.");
  if (v.amount + v.tds <= 0) throw new BusinessRuleError("Enter the amount received, the TDS, or both.");
  if (v.amount > 0 && !["CASH", "OTHER"].includes(v.mode) && !v.reference) throw new BusinessRuleError("Enter the UTR / cheque number of the payment.");
  if (v.promisedOn && dateOnly(v.promisedOn) < today) throw new BusinessRuleError("The date promised for the rest cannot be in the past.");
  return prisma.$transaction(async (tx) => {
    // Two people recording the same receipt at once wait for each other.
    await tx.$queryRaw`SELECT id FROM client_dues WHERE client_id = ${clientId}::uuid AND status = 'OPEN' ORDER BY id FOR UPDATE`;
    const open = await tx.clientDue.findMany({ where: { clientId, organizationId: ctx.organization.id, status: "OPEN", ...(v.clientDueId ? { id: v.clientDueId } : {}) } });
    if (!open.length) throw new BusinessRuleError(v.clientDueId ? "That invoice is already paid." : `${client.tradeName} has no unpaid invoice.`);
    const oldest = open.sort((a, b) => (a.invoiceDate ?? a.dueDate ?? a.createdAt).getTime() - (b.invoiceDate ?? b.dueDate ?? b.createdAt).getTime());
    const { shares, left } = shareReceipt(oldest.map((d) => ({ id: d.id, balance: balanceOf(money(d)) })), v.amount, v.tds);
    if (left > 0) throw new BusinessRuleError(`That is ${inr(left)} more than the balance ${v.clientDueId ? "of this invoice" : "of all unpaid invoices"}. Check the amount, or record the new invoice first.`);
    for (const s of shares) {
      await tx.clientDuePayment.create({ data: { organizationId: ctx.organization.id, clientDueId: s.id, paidOn, amount: s.amount, tds: s.tds, mode: v.mode, reference: v.reference, receivedIn: v.receivedIn, note: v.note, createdById: ctx.user.id } });
      await recount(tx, s.id);
    }
    const debtor = await openDebtor(tx, ctx.organization.id, clientId, today, { due: null, date: today });
    const clear = await closeIfClear(tx, clientId);
    if (!clear && v.promisedOn) await tx.debtor.update({ where: { id: debtor.id }, data: { promisedOn: dateOnly(v.promisedOn), promiseEscalatedAt: null } });
    const rest = clear ? 0 : await balanceIn(tx, clientId);
    await audit(tx, ctx, "client_due.payment", "client", clientId, { amount: v.amount, tds: v.tds, mode: v.mode, invoices: shares.length, balance: rest });
    if (debtor.ownerEmployeeId && debtor.ownerEmployeeId !== ctx.employee?.id) {
      await notifyEmployees(tx, ctx.organization.id, [debtor.ownerEmployeeId], {
        type: "debtor.payment", title: `Payment from ${client.tradeName}: ${inr(sumMoney([v.amount, v.tds]))}`, body: rest ? `Still outstanding: ${inr(rest)}.` : "Everything is paid. No more follow-up.", link: `/app/dues/${clientId}`,
      });
    }
    return { invoices: shares.length, balance: rest };
  }, { timeout: 20_000 });
}

export async function removePayment(ctx: AppContext, paymentId: string) {
  needManage(ctx);
  const p = await prisma.clientDuePayment.findFirst({ where: { id: paymentId, organizationId: ctx.organization.id, clientDue: { client: clientsWhere(ctx) } }, include: { clientDue: { select: { id: true, clientId: true } } } });
  if (!p) throw new BusinessRuleError("Payment not found.");
  const today = todayDateOnly(ctx.organization.timezone);
  await prisma.$transaction(async (tx) => {
    await tx.clientDuePayment.delete({ where: { id: p.id } });
    await recount(tx, p.clientDueId);
    await openDebtor(tx, ctx.organization.id, p.clientDue.clientId, today, { due: today, date: today });
    await audit(tx, ctx, "client_due.payment_removed", "client_due", p.clientDueId, { amount: Number(p.amount), tds: Number(p.tds), reference: p.reference });
  });
  return p.clientDue.clientId;
}

export const invoiceStateSchema = z.object({ status: z.enum(["OPEN", "WRITTEN_OFF"]), note: z.string({ error: "Write the reason" }).trim().min(3, "Write the reason").max(500) });

/** The unpaid rest of an invoice is given up, or a written-off invoice is opened again. "Paid" only ever comes from payments. */
export async function setInvoiceState(ctx: AppContext, dueId: string, v: z.infer<typeof invoiceStateSchema>) {
  needManage(ctx);
  const due = await prisma.clientDue.findFirst({ where: { id: dueId, organizationId: ctx.organization.id, client: clientsWhere(ctx) } });
  if (!due) throw new BusinessRuleError("Invoice not found.");
  if (due.status === "SETTLED") throw new BusinessRuleError("This invoice is paid. Remove its payment first if that was a mistake.");
  if (due.status === v.status) return;
  const today = todayDateOnly(ctx.organization.timezone);
  await prisma.$transaction(async (tx) => {
    await tx.clientDue.update({ where: { id: due.id }, data: { status: v.status } });
    await tx.followUp.create({ data: { organizationId: ctx.organization.id, clientDueId: due.id, note: `${v.status === "OPEN" ? "Opened again" : "Written off"}: ${v.note}`, actorUserId: ctx.user.id } });
    if (v.status === "OPEN") await openDebtor(tx, ctx.organization.id, due.clientId, today, { due: today, date: today });
    else await closeIfClear(tx, due.clientId);
    await audit(tx, ctx, `client_due.${v.status.toLowerCase()}`, "client_due", due.id, { balance: balanceOf(money(due)), note: v.note });
  });
}

/** For the dashboards: outstanding, follow-ups due today and missed promises of the clients the person sees; null = no debtors for them. */
export async function debtorTiles(ctx: AppContext) {
  if (!(await hasDebtorAccess(ctx))) return null;
  const rows = await debtorList(ctx);
  const t = debtorTotals(rows);
  const mine = rows.filter((r) => r.ownerId && r.ownerId === ctx.employee?.id && r.due).length;
  return { ...t, mine, manage: canManageDues(ctx) };
}

// ---------------------------------------------------------------- follow-up

export const followUpSchema = z.object({
  followedOn: zIsoDate,
  mode: z.enum(FOLLOW_UP_MODE_KEYS, { error: "Choose how you followed up" }),
  response: z.string({ error: "Write what the client said (or “no answer”)" }).min(3, "Write what the client said (or “no answer”)").max(2000),
  promisedOn: zIsoDate.optional(),
  nextFollowUpOn: zIsoDate.optional(),
  remark: zOptionalText(1000),
});

export async function logFollowUp(ctx: AppContext, clientId: string, v: z.infer<typeof followUpSchema>) {
  const client = await clientFor(ctx, clientId);
  const today = todayDateOnly(ctx.organization.timezone);
  const on = dateOnly(v.followedOn);
  if (on > today) throw new BusinessRuleError("The follow-up date cannot be in the future.");
  const promised = v.promisedOn ? dateOnly(v.promisedOn) : null;
  if (promised && promised < today) throw new BusinessRuleError("The promised payment date cannot be in the past.");
  let next = v.nextFollowUpOn ? dateOnly(v.nextFollowUpOn) : promised;
  if (!next) throw new BusinessRuleError("Enter the next follow-up date (or the date the client promised to pay).");
  if (v.nextFollowUpOn && next <= today) throw new BusinessRuleError("The next follow-up date must be after today.");
  if (next <= today) next = addDays(today, 1);
  await prisma.$transaction(async (tx) => {
    const d = await openDebtor(tx, ctx.organization.id, clientId, today, { due: next, date: today });
    if (!(await balanceIn(tx, clientId))) throw new BusinessRuleError(`${client.tradeName} owes nothing: there is nothing to follow up.`);
    await tx.debtorFollowUp.create({ data: { organizationId: ctx.organization.id, debtorId: d.id, followedOn: on, mode: v.mode, response: v.response, promisedOn: promised, remark: v.remark, nextFollowUpOn: next, actorUserId: ctx.user.id } });
    await tx.debtor.update({ where: { id: d.id }, data: { nextFollowUpOn: next, ...(promised ? { promisedOn: promised, promiseEscalatedAt: null } : {}) } });
    await closePlanLines(tx, d.id);
    await audit(tx, ctx, "debtor.followed_up", "client", clientId, { mode: v.mode, promisedOn: v.promisedOn ?? null, next: toIsoDate(next!) });
  });
  return next;
}

export const debtorCardSchema = z.object({ ownerEmployeeId: z.uuid().optional(), nextFollowUpOn: zIsoDate.optional(), autoRemind: zCheckbox });

/** Follow-up owner (blank = the administrators), next date, and whether the ERP may write to this client. */
export async function updateDebtor(ctx: AppContext, clientId: string, v: z.infer<typeof debtorCardSchema>) {
  needManage(ctx);
  const client = await clientFor(ctx, clientId);
  const today = todayDateOnly(ctx.organization.timezone);
  if (v.ownerEmployeeId && !(await prisma.employee.findFirst({ where: { id: v.ownerEmployeeId, organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, select: { id: true } }))) throw new BusinessRuleError("Choose a current team member.");
  if (v.nextFollowUpOn && dateOnly(v.nextFollowUpOn) < today) throw new BusinessRuleError("The next follow-up date cannot be in the past.");
  await prisma.$transaction(async (tx) => {
    const d = await openDebtor(tx, ctx.organization.id, clientId, today, { due: today, date: today });
    const owner = v.ownerEmployeeId ?? null;
    await tx.debtor.update({ where: { id: d.id }, data: { ownerEmployeeId: owner, autoRemind: v.autoRemind, ...(v.nextFollowUpOn ? { nextFollowUpOn: dateOnly(v.nextFollowUpOn) } : {}), ...(owner !== d.ownerEmployeeId ? { followUpNotifiedOn: null } : {}) } });
    if (owner !== d.ownerEmployeeId) {
      // The line leaves the earlier owner's open plan; the new owner gets their own.
      await tx.dailyPlanItem.deleteMany({ where: { debtorId: d.id, status: null, startedAt: null, workedMinutes: 0, plan: { eodSubmittedAt: null } } });
      if (owner && owner !== ctx.employee?.id) await notifyEmployees(tx, ctx.organization.id, [owner], { type: "debtor.assigned", title: `You follow up the payment of ${client.tradeName}`, body: "It joins your morning plan on every follow-up date.", link: `/app/dues/${clientId}` });
    }
    await audit(tx, ctx, "debtor.updated", "client", clientId, { owner, next: v.nextFollowUpOn ?? null, autoRemind: v.autoRemind });
  });
}

// ---------------------------------------------------------------- reading

const dueInclude = {
  client: { select: { id: true, tradeName: true, clientCode: true } },
  clientService: { select: { service: { select: { name: true } } } },
  payments: { orderBy: [{ paidOn: "desc" }, { createdAt: "desc" }], include: { createdBy: { select: { name: true } } } },
} satisfies Prisma.ClientDueInclude;

export async function invoiceList(ctx: AppContext, opts: { clientId?: string; openOnly?: boolean } = {}) {
  const today = todayDateOnly(ctx.organization.timezone);
  const rows = await prisma.clientDue.findMany({
    where: { organizationId: ctx.organization.id, client: clientsWhere(ctx), ...(opts.clientId ? { clientId: opts.clientId } : {}), ...(opts.openOnly ? { status: "OPEN" } : {}) },
    include: dueInclude, take: 10_000,
  });
  return rows.map((d) => {
    const m = money(d);
    const date = d.invoiceDate ?? d.dueDate ?? dateOnly(isoDateInTz(d.createdAt, ctx.organization.timezone));
    const balance = d.status === "OPEN" ? balanceOf(m) : 0;
    const days = daysOutstanding(date, today);
    return {
      id: d.id, clientId: d.clientId, client: d.client.tradeName, clientCode: d.client.clientCode, invoice: d.referenceNumber, description: d.description, service: d.clientService?.service.name ?? null, date, due: d.dueDate, ...m,
      balance, days: balance ? days : 0, bucket: bucketOf(days), status: d.status === "WRITTEN_OFF" ? "WRITTEN_OFF" as const : !balance ? "PAID" as const : m.received + m.tds > 0 ? "PART_PAID" as const : "UNPAID" as const,
      fileId: d.invoiceFileId, notes: d.notes, payments: d.payments.map((p) => ({ id: p.id, paidOn: p.paidOn, amount: Number(p.amount), tds: Number(p.tds), mode: p.mode, reference: p.reference, receivedIn: p.receivedIn, note: p.note, by: p.createdBy?.name ?? null })),
    };
  }).sort((a, b) => a.date.getTime() - b.date.getTime() || a.client.localeCompare(b.client));
}
export type InvoiceView = Awaited<ReturnType<typeof invoiceList>>[number];

const debtorSelect = {
  id: true, clientId: true, ownerEmployeeId: true, nextFollowUpOn: true, promisedOn: true, autoRemind: true, lastClientReminderOn: true, owner: { select: { firstName: true, lastName: true } },
  followUps: { orderBy: [{ followedOn: "desc" }, { createdAt: "desc" }], take: 1 },
} satisfies Prisma.DebtorSelect;

/** One row per client that owes money, the largest balance first. */
export async function debtorList(ctx: AppContext, given?: InvoiceView[]) {
  const today = todayDateOnly(ctx.organization.timezone);
  const [invoices, cards] = await Promise.all([
    given ?? invoiceList(ctx, { openOnly: true }),
    prisma.debtor.findMany({ where: { organizationId: ctx.organization.id, client: clientsWhere(ctx) }, select: debtorSelect }),
  ]);
  const by = new Map<string, InvoiceView[]>();
  for (const i of invoices) if (i.balance > 0) by.set(i.clientId, [...(by.get(i.clientId) ?? []), i]);
  const card = new Map(cards.map((c) => [c.clientId, c]));
  return [...by].map(([clientId, list]) => {
    const c = card.get(clientId);
    const balance = sumMoney(list.map((i) => i.balance));
    const age = Object.fromEntries((["0-30", "31-60", "61-90", "90+"] as AgeBucket[]).map((b) => [b, sumMoney(list.filter((i) => i.bucket === b).map((i) => i.balance))])) as Record<AgeBucket, number>;
    const state = { balance, nextFollowUpOn: c?.nextFollowUpOn ?? null, promisedOn: c?.promisedOn ?? null };
    return {
      clientId, client: list[0].client, clientCode: list[0].clientCode, count: list.length, amount: sumMoney(list.map((i) => i.amount)), received: sumMoney(list.map((i) => i.received)), tds: sumMoney(list.map((i) => i.tds)), balance, age,
      days: Math.max(...list.map((i) => i.days)), ownerId: c?.ownerEmployeeId ?? null, owner: nm(c?.owner), next: state.nextFollowUpOn, promised: state.promisedOn, last: c?.followUps[0] ?? null,
      due: followUpDue(state, today), missed: promiseMissed(state, today),
    };
  }).sort((a, b) => b.balance - a.balance || a.client.localeCompare(b.client));
}
export type DebtorRow = Awaited<ReturnType<typeof debtorList>>[number];

export const debtorTotals = (rows: readonly DebtorRow[]) => ({
  outstanding: sumMoney(rows.map((r) => r.balance)), clients: rows.length, due: rows.filter((r) => r.due).length, missed: rows.filter((r) => r.missed).length,
  over90: sumMoney(rows.map((r) => r.age["90+"])),
  age: Object.fromEntries((["0-30", "31-60", "61-90", "90+"] as AgeBucket[]).map((b) => [b, sumMoney(rows.map((r) => r.age[b]))])) as Record<AgeBucket, number>,
});

export async function debtorDetail(ctx: AppContext, clientId: string) {
  const client = await prisma.client.findFirst({
    where: { AND: [clientsWhere(ctx), { id: clientId }] },
    select: { id: true, tradeName: true, clientCode: true, contacts: { orderBy: { isPrimary: "desc" }, select: { name: true, mobile: true, email: true } }, services: { select: { id: true, service: { select: { name: true } } } } },
  });
  if (!client) return null;
  const [invoices, debtor] = await Promise.all([
    invoiceList(ctx, { clientId }),
    prisma.debtor.findUnique({ where: { clientId }, include: { owner: { select: { firstName: true, lastName: true } }, followUps: { orderBy: [{ followedOn: "desc" }, { createdAt: "desc" }], take: 200, include: { actor: { select: { name: true } } } } } }),
  ]);
  const today = todayDateOnly(ctx.organization.timezone);
  const balance = sumMoney(invoices.map((i) => i.balance));
  const state = { balance, nextFollowUpOn: debtor?.nextFollowUpOn ?? null, promisedOn: debtor?.promisedOn ?? null };
  return { client, invoices, debtor, ownerName: nm(debtor?.owner), balance, due: followUpDue(state, today), missed: promiseMissed(state, today) };
}

/** Follow-ups made in a period, for the Excel report. */
export function followUpLog(ctx: AppContext, take = 5000) {
  return prisma.debtorFollowUp.findMany({ where: { organizationId: ctx.organization.id, debtor: { client: clientsWhere(ctx) } }, orderBy: [{ followedOn: "desc" }, { createdAt: "desc" }], take, include: { actor: { select: { name: true } }, debtor: { select: { client: { select: { tradeName: true } } } } } });
}

/** Debtors whose follow-up day has come for this person: they join the morning plan (plan-timer.ts). */
export async function followUpsFor(organizationId: string, employeeId: string, day: Date) {
  const cards = await prisma.debtor.findMany({
    where: { organizationId, ownerEmployeeId: employeeId, nextFollowUpOn: { lte: day }, client: { dues: { some: { status: "OPEN" } } } },
    select: { id: true, clientId: true, nextFollowUpOn: true, promisedOn: true, client: { select: { tradeName: true, dues: { where: { status: "OPEN" }, select: { amount: true, receivedAmount: true, tdsAmount: true } } } } },
  });
  return cards
    .map((c) => ({ id: c.id, clientId: c.clientId, client: c.client.tradeName, balance: sumMoney(c.client.dues.map((d) => balanceOf(money(d)))), missed: !!c.promisedOn && c.promisedOn < day }))
    .filter((c) => c.balance > 0);
}

// ---------------------------------------------------------------- reminders to the client

type Sent = { email: string | null; whatsapp: string | null; problems: string[] };

async function reminderFor(organizationId: string, clientId: string, today: Date) {
  const [org, client, dues, settings] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { tradeName: true } }),
    prisma.client.findUniqueOrThrow({ where: { id: clientId }, select: { tradeName: true, contacts: { orderBy: { isPrimary: "desc" }, select: { email: true, mobile: true } } } }),
    prisma.clientDue.findMany({ where: { clientId, status: "OPEN" }, orderBy: [{ invoiceDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }], include: { invoiceFile: { select: { objectKey: true, originalFileName: true, mimeType: true, sizeBytes: true, deletedAt: true } } } }),
    debtorSettings(organizationId),
  ]);
  const open = dues.map((d) => ({ d, balance: balanceOf(money(d)) })).filter((x) => x.balance > 0);
  const total = sumMoney(open.map((x) => x.balance));
  const lines = open.map(({ d, balance }) => `• ${d.referenceNumber ? `Invoice ${d.referenceNumber}` : d.description}${d.invoiceDate ? ` dated ${formatDate(d.invoiceDate)}` : ""}: ${inr(balance)}${balance < Number(d.amount) ? ` (of ${inr(Number(d.amount))})` : ""}`);
  const fields: Record<keyof typeof REMINDER_FIELDS, string> = { client: client.tradeName, amount: inr(total), invoices: lines.join("\n"), date: formatDate(today), firm: org.tradeName };
  return {
    total, settings, firm: org.tradeName, files: open.map((x) => x.d.invoiceFile).filter((f) => !!f && !f.deletedAt), count: open.length, client: client.tradeName,
    email: client.contacts.find((c) => c.email)?.email ?? null, mobile: waNumber(client.contacts.find((c) => waNumber(c.mobile))?.mobile),
    subject: fillTemplate(settings.emailSubject, fields).replace(/\s+/g, " "), text: fillTemplate(settings.emailBody, fields),
  };
}

/** The message as the client will read it, for the debtor page and the "Open in WhatsApp" link. */
export async function reminderPreview(ctx: AppContext, clientId: string) {
  await clientFor(ctx, clientId);
  const r = await reminderFor(ctx.organization.id, clientId, todayDateOnly(ctx.organization.timezone));
  return { email: r.email, mobile: r.mobile, subject: r.subject, text: r.text, files: r.files.length, total: r.total, approved: !!r.settings.approvedAt };
}

const MAX_ATTACHED = 12 * 1024 * 1024;

async function sendReminder(organizationId: string, clientId: string, today: Date): Promise<Sent> {
  const r = await reminderFor(organizationId, clientId, today);
  const out: Sent = { email: null, whatsapp: null, problems: [] };
  if (r.total <= 0) return { ...out, problems: ["Nothing is outstanding."] };
  if (r.email) {
    const attachments: { filename: string; content: Uint8Array; contentType: string }[] = [];
    let size = 0;
    for (const f of r.files) {
      size += Number(f!.sizeBytes);
      if (size > MAX_ATTACHED) break;
      const content = await readObject(f!.objectKey).catch(() => null);
      if (content) attachments.push({ filename: f!.originalFileName, content, contentType: f!.mimeType });
    }
    const mail = textEmail({ firm: r.firm, subject: r.subject, text: r.text });
    const res = await sendMail({ organizationId, to: r.email, template: "debtor-reminder", ...mail, attachments });
    if (res.status === "FAILED") out.problems.push("The email could not be sent.");
    else out.email = r.email;
  } else out.problems.push("The client has no email address on record.");
  const m = await messagingSettings(organizationId);
  if (m?.whatsappEnabled && r.settings.whatsappTemplate) {
    if (!r.mobile) out.problems.push("The client has no mobile number on record.");
    else {
      const res = await sendWhatsApp(m, r.mobile, r.settings.whatsappTemplate, r.settings.whatsappLanguage, [r.client, inr(r.total), `${r.count} invoice${r.count === 1 ? "" : "s"}`, r.firm]);
      if (res.ok) out.whatsapp = r.mobile;
      else out.problems.push("WhatsApp did not accept the message.");
      await prisma.messageLog.create({ data: { organizationId, channel: "WHATSAPP", event: "debtor.reminder", recipient: r.mobile, status: res.ok ? "SENT" : "FAILED", error: res.error } }).catch(() => undefined);
    }
  }
  return out;
}

const sentText = (s: Sent) => [s.email && `email to ${s.email}`, s.whatsapp && `WhatsApp to ${s.whatsapp}`].filter(Boolean).join(" and ");

/** "Send reminder" on the debtor page. */
export async function remindClient(ctx: AppContext, clientId: string): Promise<string> {
  const client = await clientFor(ctx, clientId);
  const today = todayDateOnly(ctx.organization.timezone);
  const s = await sendReminder(ctx.organization.id, clientId, today);
  if (!s.email && !s.whatsapp) throw new BusinessRuleError(s.problems.join(" "));
  await prisma.$transaction(async (tx) => {
    const d = await openDebtor(tx, ctx.organization.id, clientId, today, { due: today, date: today });
    await tx.debtor.update({ where: { id: d.id }, data: { lastClientReminderOn: today } });
    await tx.debtorFollowUp.create({ data: { organizationId: ctx.organization.id, debtorId: d.id, followedOn: today, mode: s.email ? "EMAIL" : "WHATSAPP", remark: `Payment reminder sent: ${sentText(s)}`, actorUserId: ctx.user.id } });
    await audit(tx, ctx, "debtor.reminded", "client", clientId, { email: !!s.email, whatsapp: !!s.whatsapp });
  });
  return `Reminder sent to ${client.tradeName}: ${sentText(s)}.${s.problems.length ? ` ${s.problems.join(" ")}` : ""}`;
}

/**
 * Scheduled call, from 9:00: the owner is told of today's follow-ups (daily until made), a missed promise goes to the
 * administrators once, and, when an administrator has approved the wording and switched it on, the client is reminded.
 */
export async function sweepDebtors(organizationId: string, tz: string, now = new Date()) {
  const out = { followUps: 0, escalated: 0, reminded: 0 };
  if (minutesOfDayInTz(now, tz) < 9 * 60) return out;
  const today = dateOnly(isoDateInTz(now, tz));
  const cards = await prisma.debtor.findMany({
    where: { organizationId, client: { dues: { some: { status: "OPEN" } } } },
    include: { owner: { select: { firstName: true, lastName: true } }, client: { select: { tradeName: true, dues: { where: { status: "OPEN" }, select: { amount: true, receivedAmount: true, tdsAmount: true, dueDate: true, invoiceDate: true, createdAt: true } } } } },
  });
  if (!cards.length) return out;
  const settings = await debtorSettings(organizationId);
  for (const c of cards) {
    const balance = sumMoney(c.client.dues.map((d) => balanceOf(money(d))));
    const state = { balance, nextFollowUpOn: c.nextFollowUpOn, promisedOn: c.promisedOn };
    const link = `/app/dues/${c.clientId}`;
    if (promiseMissed(state, today) && !c.promiseEscalatedAt) {
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.debtor.updateMany({ where: { id: c.id, promiseEscalatedAt: null, promisedOn: c.promisedOn }, data: { promiseEscalatedAt: now, nextFollowUpOn: c.nextFollowUpOn && c.nextFollowUpOn < today ? c.nextFollowUpOn : today } });
        if (!claimed.count) return;
        state.nextFollowUpOn = today;
        await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], { type: "debtor.promise_missed", title: `Promised payment missed: ${c.client.tradeName}, ${inr(balance)}`, body: `Promised for ${formatDate(c.promisedOn)}. Follow-up: ${nm(c.owner) ?? "administrators"}.`, link });
        await tx.debtorFollowUp.create({ data: { organizationId, debtorId: c.id, followedOn: today, mode: "SYSTEM", remark: `Promised payment of ${formatDate(c.promisedOn)} did not come: escalated to the administrators`, nextFollowUpOn: today } });
        out.escalated++;
      });
    }
    if (followUpDue(state, today) && (!c.followUpNotifiedOn || c.followUpNotifiedOn < today)) {
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.debtor.updateMany({ where: { id: c.id, OR: [{ followUpNotifiedOn: null }, { followUpNotifiedOn: { lt: today } }] }, data: { followUpNotifiedOn: today } });
        if (!claimed.count) return;
        const note = { type: "debtor.follow_up", title: `Payment follow-up today: ${c.client.tradeName}, ${inr(balance)}`, body: `${c.promisedOn && c.promisedOn < today ? `Promised for ${formatDate(c.promisedOn)}, not received. ` : ""}Log the client's answer and the next date.`, link };
        if (c.ownerEmployeeId) await notifyEmployees(tx, organizationId, [c.ownerEmployeeId], note);
        else await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], note);
        out.followUps++;
      });
    }
    const dueDates = c.client.dues.filter((d) => balanceOf(money(d)) > 0).map((d) => d.dueDate ?? addDays(d.invoiceDate ?? dateOnly(isoDateInTz(d.createdAt, tz)), 30));
    const oldestDue = dueDates.length ? new Date(Math.min(...dueDates.map((d) => d.getTime()))) : null;
    // Clients hear from us in office hours only.
    if (settings.approvedAt && minutesOfDayInTz(now, tz) < 18 * 60 && clientReminderDue({ autoRemind: settings.autoRemind && c.autoRemind, everyDays: settings.remindEveryDays, lastOn: c.lastClientReminderOn, promisedOn: c.promisedOn, oldestDue }, today)) {
      const claimed = await prisma.debtor.updateMany({ where: { id: c.id, OR: [{ lastClientReminderOn: null }, { lastClientReminderOn: { lt: today } }] }, data: { lastClientReminderOn: today } });
      if (!claimed.count) continue;
      const s = await sendReminder(organizationId, c.clientId, today).catch((e): Sent => (console.error("debtor reminder failed", e instanceof Error ? e.message : e), { email: null, whatsapp: null, problems: ["The reminder could not be sent."] }));
      await prisma.debtorFollowUp.create({ data: { organizationId, debtorId: c.id, followedOn: today, mode: "SYSTEM", remark: s.email || s.whatsapp ? `Automatic payment reminder sent: ${sentText(s)}` : `Automatic payment reminder not sent: ${s.problems.join(" ")}` } });
      if (s.email || s.whatsapp) out.reminded++;
    }
  }
  return out;
}

// ---------------------------------------------------------------- Excel import (opening invoices)

type Planned = InvoiceRow & { clientId: string; ownerId: string | null };

async function analyse(ctx: AppContext, file: File): Promise<{ preview: SheetPreview; planned: Planned[]; rejected: { row: number; name: string; errors: string[] }[] }> {
  needManage(ctx);
  let raw;
  try {
    raw = await readTableFile(file, { what: "invoices", preferSheet: /invoice|debtor|payment|tracker/i });
  } catch (e) {
    if (e instanceof TableFileError) throw new BusinessRuleError(e.message);
    throw e;
  }
  let head = -1;
  let map: Record<string, number> | null = null;
  for (let i = 0; i < Math.min(raw.length, 15) && !map; i++) { map = mapInvoiceHeaders(raw[i].cells); if (map) head = i; }
  if (!map) throw new BusinessRuleError("The headings were not found. The sheet needs at least Client and Invoice amount (see the template).");
  const [clients, staff, known] = await Promise.all([
    prisma.client.findMany({ where: clientScope(ctx), select: { id: true, tradeName: true, clientCode: true } }),
    prisma.employee.findMany({ where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, select: { id: true, firstName: true, lastName: true } }),
    prisma.clientDue.findMany({ where: { organizationId: ctx.organization.id, referenceNumber: { not: null } }, select: { clientId: true, referenceNumber: true } }),
  ]);
  const key = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/\b(private|pvt|limited|ltd|llp)\b\.?/g, "").replace(/[^a-z0-9]/g, "");
  const one = <T,>(list: T[]) => (list.length === 1 ? list[0] : null);
  const findClient = (t: string) => one(clients.filter((c) => c.clientCode?.toLowerCase() === t.toLowerCase() || c.tradeName.toLowerCase() === t.toLowerCase())) ?? one(clients.filter((c) => key(c.tradeName) === key(t)));
  const findPerson = (t: string) => one(staff.filter((e) => nm(e)!.toLowerCase() === t.toLowerCase())) ?? one(staff.filter((e) => e.firstName.toLowerCase() === t.toLowerCase()));
  const taken = new Set(known.map((d) => `${d.clientId}|${d.referenceNumber!.toLowerCase()}`));
  const today = toIsoDate(todayDateOnly(ctx.organization.timezone));
  const rows: SheetRowCheck[] = [];
  const planned: Planned[] = [];
  const rejected: { row: number; name: string; errors: string[] }[] = [];
  for (const r of raw.slice(head + 1)) {
    const res = readInvoiceRow(r.cells, map);
    if ("skip" in res) continue;
    const who = (r.cells[map.client] ?? "").trim();
    if (/^example\b/i.test(who)) { rows.push({ row: r.n, who, detail: "", outcome: "skip", message: "Example row" }); continue; }
    const fail = (errors: string[]) => { rejected.push({ row: r.n, name: who, errors }); rows.push({ row: r.n, who, detail: "", outcome: "error", message: errors.join("; ") }); };
    if ("errors" in res) { fail(res.errors); continue; }
    const v = res.row;
    const client = findClient(v.client);
    const owner = v.owner ? findPerson(v.owner) : null;
    const errors: string[] = [];
    if (!client) errors.push(`No client named "${v.client}" (write the trade name as in Clients)`);
    if (v.owner && !owner) errors.push(`Follow-up owner "${v.owner}" was not found, or more than one person has that name`);
    for (const [label, d] of [["Invoice date", v.date], ["Received on", v.paidOn]] as const) if (d && d > today) errors.push(`${label} is in the future`);
    const id = client && v.invoice ? `${client.id}|${v.invoice.toLowerCase()}` : null;
    if (id && taken.has(id)) errors.push("Duplicate: this invoice is already recorded");
    if (errors.length) { fail(errors); continue; }
    if (id) taken.add(id);
    const balance = balanceOf(v);
    rows.push({ row: r.n, who: client!.tradeName, detail: `${v.invoice ? `Invoice ${v.invoice} · ` : ""}${inr(v.amount)}${balance < v.amount ? ` · balance ${inr(balance)}` : ""}`, outcome: "ready", message: v.date ? undefined : "Ready. No invoice date: ageing counts from today" });
    planned.push({ ...v, clientId: client!.id, ownerId: owner?.id ?? null });
  }
  if (!rows.length) throw new BusinessRuleError("No invoice rows were found under the headings.");
  return { preview: { rows, ready: planned.length, errors: rejected.length, skipped: rows.filter((x) => x.outcome === "skip").length, note: "Amounts received are recorded as one payment per invoice." }, planned, rejected };
}

export const previewInvoiceImport = async (ctx: AppContext, file: File) => (await analyse(ctx, file)).preview;

export async function runInvoiceImport(ctx: AppContext, file: File) {
  const { planned, rejected } = await analyse(ctx, file);
  if (!planned.length) throw new BusinessRuleError("No row is ready to import.");
  if (planned.length > 1000) throw new BusinessRuleError("Import at most 1,000 invoices at a time.");
  const today = todayDateOnly(ctx.organization.timezone);
  await prisma.$transaction(async (tx) => {
    for (const v of planned) {
      const date = v.date ? dateOnly(v.date) : today;
      const d = await tx.clientDue.create({ data: { organizationId: ctx.organization.id, clientId: v.clientId, referenceNumber: v.invoice, invoiceDate: date, dueDate: v.due ? dateOnly(v.due) : null, description: v.description ?? (v.invoice ? `Invoice ${v.invoice}` : "Professional fees"), amount: v.amount, createdById: ctx.user.id } });
      if (v.received + v.tds > 0) {
        await tx.clientDuePayment.create({ data: { organizationId: ctx.organization.id, clientDueId: d.id, paidOn: v.paidOn ? dateOnly(v.paidOn) : date, amount: v.received, tds: v.tds, mode: v.mode, reference: v.reference, receivedIn: v.account, note: "Imported from Excel", createdById: ctx.user.id } });
        await recount(tx, d.id);
      }
      if (balanceOf(v) > 0) await openDebtor(tx, ctx.organization.id, v.clientId, today, { due: d.dueDate, date }, { ownerId: v.ownerId, next: v.next ? dateOnly(v.next) : null });
    }
    await audit(tx, ctx, "client_due.imported", "organization", ctx.organization.id, { count: planned.length, rejected: rejected.length });
  }, { timeout: 180_000 });
  return { saved: planned.length, rejected };
}
