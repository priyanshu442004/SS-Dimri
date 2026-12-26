import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate, zOptionalText, zRequiredText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, isoDateInTz, minutesOfDayInTz, todayDateOnly, toIsoDate } from "@/lib/dates";
import { NO_EMPLOYEE } from "@/lib/ids";
import {
  BILL_FREQUENCIES, BILL_FREQUENCY_KEYS, BILL_STATE_LABELS, billKey, cyclesBetween, billState, daysOverdue, internalDueOf, mapBillHeaders, needsAction,
  nextCycleDue, ownerInvolved, readBillRow, type BillFrequency, type BillRowInput, type BillState,
} from "@/lib/domain/utility-bills";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { readTableFile, TableFileError } from "@/lib/table-file";
import type { SheetPreview, SheetRowCheck } from "@/components/sheet-import";
import { maskBill } from "@/lib/domain/card-mask";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";

// Utility Bill Tracker (client, 3 Dec 2026).
// · Who sees what: "utilities.manage" (Owner / Admin, or someone given the right) sees and edits every bill;
//   everyone else sees only the bills they are Maker, Checker or Owner of.
// · From the internal due date the Maker and the Checker get a reminder every day, and the bill is in their
//   Morning Plan, until it is marked Paid; from the last due date the Owner is reminded too (overdue in red).
// · Marking Paid (date, amount, reference) stops the reminders and moves the bill to its next cycle; the
//   Checker then verifies the payment.

type Tx = Prisma.TransactionClient;
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const nm = (e: { firstName: string; lastName: string | null } | null | undefined) => (e ? `${e.firstName} ${e.lastName ?? ""}`.trim() : "");
const person = { select: { id: true, firstName: true, lastName: true } } as const;

export const canManageBills = (ctx: AppContext) => can(ctx, "utilities.manage");

/** Bills the person may see. */
export function billScope(ctx: AppContext): Prisma.UtilityBillWhereInput {
  if (canManageBills(ctx)) return { organizationId: ctx.organization.id };
  const me = ctx.employee?.id ?? NO_EMPLOYEE;
  return { organizationId: ctx.organization.id, OR: [{ makerId: me }, { checkerId: me }, { ownerId: me }] };
}

/** Whether the person can open the tracker at all (the menu shows it only then). */
export async function hasBillAccess(ctx: AppContext): Promise<boolean> {
  if (canManageBills(ctx)) return true;
  if (!ctx.employee) return false;
  return (await prisma.utilityBill.count({ where: { ...billScope(ctx), isActive: true } })) > 0;
}

// ---------------------------------------------------------------- add / edit

const optUuid = z.preprocess((v) => (v === "" ? undefined : v), z.uuid().optional());
const optInt = (min: number, max: number) => z.preprocess((v) => (v === "" || v === undefined ? undefined : v), z.coerce.number().int().min(min).max(max).optional());
const optMoney = z.preprocess((v) => (v === "" || v === undefined ? undefined : String(v).replace(/[₹,\s]/g, "")), z.coerce.number().min(0).max(99_999_999).optional());

export const billSchema = z.object({
  name: zRequiredText(200),
  provider: zOptionalText(200),
  accountNumber: zOptionalText(100),
  location: zOptionalText(200),
  frequency: z.enum(BILL_FREQUENCY_KEYS as [BillFrequency, ...BillFrequency[]]),
  everyNDays: optInt(1, 400),
  lastDueDate: zIsoDate,
  internalDueDate: z.preprocess((v) => (v === "" ? undefined : v), zIsoDate.optional()),
  usualAmount: optMoney,
  makerId: z.uuid("Choose the Maker"),
  checkerId: z.uuid("Choose the Checker"),
  ownerId: optUuid,
  remark: zOptionalText(1000),
});
export type BillInput = z.infer<typeof billSchema>;

async function checkPeople(ctx: AppContext, ids: (string | undefined | null)[]) {
  const want = [...new Set(ids.filter((x): x is string => !!x))];
  const found = await prisma.employee.count({ where: { id: { in: want }, organizationId: ctx.organization.id, employmentStatus: { not: "EXITED" } } });
  if (found !== want.length) throw new BusinessRuleError("Choose current team members as Maker, Checker and Owner.");
}

function billData(v: BillInput) {
  const last = dateOnly(v.lastDueDate);
  let leadDays = 2;
  if (v.internalDueDate) {
    const internal = dateOnly(v.internalDueDate);
    if (internal > last) throw new BusinessRuleError("The internal due date must be on or before the last due date.");
    leadDays = Math.round((last.getTime() - internal.getTime()) / 86_400_000);
    if (leadDays > 60) throw new BusinessRuleError("The internal due date can be at most 60 days before the last due date.");
  }
  if (v.frequency === "EVERY_N_DAYS" && !v.everyNDays) throw new BusinessRuleError("Enter every how many days the bill comes.");
  if (v.makerId === v.checkerId) throw new BusinessRuleError("The Maker and the Checker must be two different people.");
  const monthly = v.frequency === "MONTHLY" || v.frequency === "QUARTERLY" || v.frequency === "HALF_YEARLY" || v.frequency === "YEARLY";
  return maskBill({
    name: v.name.trim(), provider: v.provider?.trim() || null, accountNumber: v.accountNumber?.trim() || null, location: v.location?.trim() || null,
    frequency: v.frequency, everyNDays: v.frequency === "EVERY_N_DAYS" ? v.everyNDays! : null, dueDay: monthly ? last.getUTCDate() : null,
    nextDueDate: last, leadDays, usualAmount: v.usualAmount ?? null, makerId: v.makerId, checkerId: v.checkerId, ownerId: v.ownerId ?? null, remark: v.remark?.trim() || null,
  });
}

async function sameBill(ctx: AppContext, name: string, account: string | null, exceptId?: string) {
  const all = await prisma.utilityBill.findMany({ where: { organizationId: ctx.organization.id, isActive: true, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true, accountNumber: true } });
  const key = billKey(name, account);
  return all.some((b) => billKey(b.name, b.accountNumber) === key);
}

export async function createBill(ctx: AppContext, v: BillInput) {
  if (!canManageBills(ctx)) throw new BusinessRuleError("Only an administrator can add utility bills.");
  await checkPeople(ctx, [v.makerId, v.checkerId, v.ownerId]);
  const data = billData(v);
  if (await sameBill(ctx, data.name, data.accountNumber)) throw new BusinessRuleError("This bill is already in the tracker (same name and account number).");
  return prisma.$transaction(async (tx) => {
    const bill = await tx.utilityBill.create({ data: { ...data, organizationId: ctx.organization.id, createdById: ctx.user.id } });
    await audit(tx, ctx, "utility.created", "utility_bill", bill.id, { name: bill.name });
    await tellNewPeople(tx, ctx, bill, [data.makerId, data.checkerId, data.ownerId]);
    return bill;
  });
}

export async function updateBill(ctx: AppContext, id: string, v: BillInput) {
  if (!canManageBills(ctx)) throw new BusinessRuleError("Only an administrator can change utility bills.");
  const before = await prisma.utilityBill.findFirst({ where: { id, organizationId: ctx.organization.id } });
  if (!before) throw new BusinessRuleError("Bill not found.");
  await checkPeople(ctx, [v.makerId, v.checkerId, v.ownerId]);
  const data = billData(v);
  if (await sameBill(ctx, data.name, data.accountNumber, id)) throw new BusinessRuleError("Another bill has the same name and account number.");
  await prisma.$transaction(async (tx) => {
    const changedDate = before.nextDueDate?.getTime() !== data.nextDueDate.getTime() || before.leadDays !== data.leadDays;
    const bill = await tx.utilityBill.update({ where: { id }, data: { ...data, isActive: true, ...(changedDate ? { lastReminderOn: null } : {}) } });
    await audit(tx, ctx, "utility.updated", "utility_bill", id, { name: bill.name, nextDue: toIsoDate(data.nextDueDate) });
    const added = [data.makerId, data.checkerId, data.ownerId].filter((p) => p && ![before.makerId, before.checkerId, before.ownerId].includes(p));
    await tellNewPeople(tx, ctx, bill, added);
  });
}

async function tellNewPeople(tx: Tx, ctx: AppContext, bill: { id: string; name: string; makerId: string | null; checkerId: string | null; ownerId: string | null; nextDueDate: Date | null }, ids: (string | null)[]) {
  for (const id of new Set(ids.filter((x): x is string => !!x && x !== ctx.employee?.id))) {
    const role = id === bill.makerId ? "Maker (pays it)" : id === bill.checkerId ? "Checker (verifies the payment)" : "Owner";
    await notifyEmployees(tx, ctx.organization.id, [id], {
      type: "utility.assigned",
      title: `Utility bill: you are the ${role} of ${bill.name}`,
      body: bill.nextDueDate ? `Next last date to pay: ${formatDate(bill.nextDueDate)}. It comes into your Morning Plan from the internal due date.` : undefined,
      link: `/app/trackers/utility-bills/${bill.id}`,
    });
  }
}

export async function setBillActive(ctx: AppContext, id: string, active: boolean) {
  if (!canManageBills(ctx)) throw new BusinessRuleError("Only an administrator can stop or restart a bill.");
  const bill = await prisma.utilityBill.findFirst({ where: { id, organizationId: ctx.organization.id } });
  if (!bill) throw new BusinessRuleError("Bill not found.");
  if (active && !bill.nextDueDate) throw new BusinessRuleError("Enter the next last due date first (Edit).");
  await prisma.$transaction(async (tx) => {
    await tx.utilityBill.update({ where: { id }, data: { isActive: active, lastReminderOn: null } });
    await audit(tx, ctx, active ? "utility.restarted" : "utility.stopped", "utility_bill", id, { name: bill.name });
  });
}

// ---------------------------------------------------------------- pay / verify

export const paySchema = z.object({
  billId: z.uuid(),
  paidOn: zIsoDate,
  // ₹0 is accepted (client, 8 Dec 2026): a nil bill (no use, or covered by credit) still closes its cycle.
  amount: z.preprocess((v) => { const t = String(v ?? "").replace(/[₹,\s]/g, ""); return t === "" ? undefined : t; }, z.coerce.number({ error: "Enter the amount paid (0 for a nil bill)" }).min(0, "The amount cannot be negative").max(99_999_999)),
  /** Payment reference; not needed for a ₹0 (nil) bill. */
  reference: zOptionalText(200),
  note: zOptionalText(1000),
});

export async function markBillPaid(ctx: AppContext, v: z.infer<typeof paySchema>) {
  const bill = await prisma.utilityBill.findFirst({ where: { ...billScope(ctx), id: v.billId } });
  if (!bill) throw new BusinessRuleError("Bill not found.");
  if (!bill.nextDueDate) throw new BusinessRuleError("This bill has no due date to pay. Edit it and enter the last due date.");
  const tz = ctx.organization.timezone;
  const paidOn = dateOnly(v.paidOn);
  const today = todayDateOnly(tz);
  if (paidOn > today) throw new BusinessRuleError("The payment date cannot be in the future.");
  if (paidOn < addDays(bill.nextDueDate, -120)) throw new BusinessRuleError("The payment date is too long before this cycle's due date.");
  const reference = v.reference?.trim() || (v.amount === 0 ? "Nil bill" : "");
  if (!reference) throw new BusinessRuleError("Enter the payment reference (UTR / transaction no.). It is needed unless the bill is ₹0.");
  const due = bill.nextDueDate;
  const next = nextCycleDue(bill, due);
  const late = paidOn > due;
  await prisma.$transaction(async (tx) => {
    const exists = await tx.utilityBillPayment.findUnique({ where: { billId_dueDate: { billId: bill.id, dueDate: due } } });
    if (exists) throw new BusinessRuleError("This cycle is already marked paid.");
    const pay = await tx.utilityBillPayment.create({
      data: { organizationId: ctx.organization.id, billId: bill.id, dueDate: due, paidOn, amount: v.amount, reference, note: v.note?.trim() || null, paidById: ctx.user.id },
    });
    // The cycle is done: the reminders stop and the bill moves on (a one-time bill ends here).
    await tx.utilityBill.update({ where: { id: bill.id }, data: { nextDueDate: next, lastReminderOn: null, ...(next ? {} : { isActive: false }) } });
    // The bill's line in today's morning plan (not yet reported in an EOD) is done.
    await tx.dailyPlanItem.updateMany({ where: { utilityBillId: bill.id, billDueDate: due, status: null, plan: { eodSubmittedAt: null } }, data: { status: "DONE", reason: null } });
    await audit(tx, ctx, "utility.paid", "utility_bill", bill.id, { name: bill.name, due: toIsoDate(due), paidOn: v.paidOn, amount: v.amount, reference });
    const tell = [bill.checkerId, bill.makerId, ...(late ? [bill.ownerId] : [])].filter((x): x is string => !!x && x !== ctx.employee?.id);
    if (tell.length) {
      await notifyEmployees(tx, ctx.organization.id, [...new Set(tell)], {
        type: "utility.paid",
        title: `Paid: ${bill.name} — ${inr(v.amount)} on ${formatDate(paidOn)}${late ? " (after the last date)" : ""}`,
        body: `Ref ${reference}, by ${ctx.user.name}. ${bill.checkerId && bill.checkerId !== ctx.employee?.id ? "Checker: please verify the payment." : ""}${next ? ` Next last date: ${formatDate(next)}.` : ""}`,
        link: `/app/trackers/utility-bills/${bill.id}#payments`,
      });
    }
    return pay;
  });
  return { next };
}

export async function verifyBillPayment(ctx: AppContext, paymentId: string, ok: boolean, remark?: string) {
  const pay = await prisma.utilityBillPayment.findFirst({ where: { id: paymentId, organizationId: ctx.organization.id }, include: { bill: true } });
  if (!pay) throw new BusinessRuleError("Payment not found.");
  const mine = ctx.employee && pay.bill.checkerId === ctx.employee.id;
  if (!mine && !canManageBills(ctx)) throw new BusinessRuleError("Only the Checker of this bill (or an administrator) can verify the payment.");
  if (pay.verifiedAt) throw new BusinessRuleError("Already verified.");
  if (!ok && !remark?.trim()) throw new BusinessRuleError("Write what is wrong with the payment.");
  await prisma.$transaction(async (tx) => {
    await tx.utilityBillPayment.update({
      where: { id: pay.id },
      data: ok ? { verifiedAt: new Date(), verifiedById: ctx.user.id, checkerRemark: remark?.trim() || null } : { checkerRemark: remark!.trim() },
    });
    await audit(tx, ctx, ok ? "utility.verified" : "utility.queried", "utility_bill", pay.billId, { due: toIsoDate(pay.dueDate), remark: remark?.trim() || null });
    if (pay.bill.makerId && pay.bill.makerId !== ctx.employee?.id) {
      await notifyEmployees(tx, ctx.organization.id, [pay.bill.makerId], {
        type: "utility.verified",
        title: ok ? `Verified: ${pay.bill.name} (${formatDate(pay.dueDate)})` : `Payment queried: ${pay.bill.name} (${formatDate(pay.dueDate)})`,
        body: remark?.trim() || undefined,
        link: `/app/trackers/utility-bills/${pay.billId}#payments`,
      });
    }
  });
}

// ---------------------------------------------------------------- reading

export type BillRow = Awaited<ReturnType<typeof listBills>>[number];

export async function listBills(ctx: AppContext, opts: { includeStopped?: boolean } = {}) {
  const today = todayDateOnly(ctx.organization.timezone);
  const bills = await prisma.utilityBill.findMany({
    where: { ...billScope(ctx), ...(opts.includeStopped ? {} : { isActive: true }) },
    include: {
      maker: person, checker: person, owner: person,
      payments: { orderBy: { dueDate: "desc" }, take: 1, select: { id: true, paidOn: true, amount: true, reference: true, verifiedAt: true, dueDate: true } },
    },
    orderBy: [{ nextDueDate: { sort: "asc", nulls: "first" } }, { name: "asc" }],
  });
  return bills.map((b) => {
    const state: BillState = b.isActive ? billState(b, today) : "SCHEDULED";
    return {
      ...b,
      state, stateLabel: b.isActive ? BILL_STATE_LABELS[state] : "Stopped",
      internalDue: b.nextDueDate ? internalDueOf(b.nextDueDate, b.leadDays) : null,
      overdueDays: state === "OVERDUE" && b.nextDueDate ? daysOverdue(b.nextDueDate, today) : 0,
      frequencyLabel: b.frequency === "EVERY_N_DAYS" ? `Every ${b.everyNDays} days` : BILL_FREQUENCIES[b.frequency as BillFrequency] ?? b.frequency,
      makerName: nm(b.maker), checkerName: nm(b.checker), ownerName: nm(b.owner),
      lastPayment: b.payments[0] ?? null,
    };
  });
}

export async function getBill(ctx: AppContext, id: string) {
  const bill = await prisma.utilityBill.findFirst({
    where: { ...billScope(ctx), id },
    include: {
      maker: person, checker: person, owner: person,
      payments: { orderBy: { dueDate: "desc" }, take: 36, include: { paidBy: { select: { name: true } }, verifiedBy: { select: { name: true } } } },
    },
  });
  if (!bill) return null;
  const today = todayDateOnly(ctx.organization.timezone);
  const state = billState(bill, today);
  return {
    ...bill, state, stateLabel: bill.isActive ? BILL_STATE_LABELS[state] : "Stopped",
    internalDue: bill.nextDueDate ? internalDueOf(bill.nextDueDate, bill.leadDays) : null,
    overdueDays: state === "OVERDUE" && bill.nextDueDate ? daysOverdue(bill.nextDueDate, today) : 0,
    frequencyLabel: bill.frequency === "EVERY_N_DAYS" ? `Every ${bill.everyNDays} days` : BILL_FREQUENCIES[bill.frequency as BillFrequency] ?? bill.frequency,
    makerName: nm(bill.maker), checkerName: nm(bill.checker), ownerName: nm(bill.owner),
  };
}

/** Payments across bills (the payment log), newest first. */
export async function billPayments(ctx: AppContext, opts: { unverifiedOnly?: boolean; take?: number } = {}) {
  return prisma.utilityBillPayment.findMany({
    where: { organizationId: ctx.organization.id, bill: billScope(ctx), ...(opts.unverifiedOnly ? { verifiedAt: null } : {}) },
    orderBy: [{ paidOn: "desc" }, { createdAt: "desc" }],
    take: opts.take ?? 100,
    include: { bill: { select: { id: true, name: true, checkerId: true } }, paidBy: { select: { name: true } }, verifiedBy: { select: { name: true } } },
  });
}

export type MyBillItem = {
  billId: string; name: string; dueDate: Date; internalDue: Date; amount: number | null; state: BillState; overdueDays: number;
  roles: ("Maker" | "Checker" | "Owner")[];
};

/**
 * The person's bills for the Morning Plan: every bill they are Maker / Checker of whose internal due date
 * has come (and, as Owner, from the last date), until it is paid; plus payments waiting for them to verify.
 */
export async function myBillsToday(ctx: AppContext): Promise<{ toPay: MyBillItem[]; toVerify: { id: string; billId: string; name: string; dueDate: Date; paidOn: Date; amount: number; reference: string; paidBy: string }[] }> {
  if (!ctx.employee) return { toPay: [], toVerify: [] };
  const me = ctx.employee.id;
  const today = todayDateOnly(ctx.organization.timezone);
  const [bills, toVerify] = await Promise.all([
    prisma.utilityBill.findMany({
      where: { organizationId: ctx.organization.id, isActive: true, nextDueDate: { not: null, lte: addDays(today, 60) }, OR: [{ makerId: me }, { checkerId: me }, { ownerId: me }] },
      select: { id: true, name: true, nextDueDate: true, leadDays: true, usualAmount: true, makerId: true, checkerId: true, ownerId: true },
    }),
    prisma.utilityBillPayment.findMany({
      where: { organizationId: ctx.organization.id, verifiedAt: null, bill: { checkerId: me } },
      orderBy: { paidOn: "asc" },
      include: { bill: { select: { name: true } }, paidBy: { select: { name: true } } },
    }),
  ]);
  const toPay: MyBillItem[] = [];
  for (const b of bills) {
    const state = billState(b, today);
    if (!needsAction(state)) continue;
    const roles: MyBillItem["roles"] = [];
    if (b.makerId === me) roles.push("Maker");
    if (b.checkerId === me) roles.push("Checker");
    if (b.ownerId === me && ownerInvolved(state)) roles.push("Owner");
    if (!roles.length) continue;
    toPay.push({ billId: b.id, name: b.name, dueDate: b.nextDueDate!, internalDue: internalDueOf(b.nextDueDate!, b.leadDays), amount: b.usualAmount ? Number(b.usualAmount) : null, state, overdueDays: daysOverdue(b.nextDueDate!, today), roles });
  }
  toPay.sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());
  return {
    toPay,
    toVerify: toVerify.map((p) => ({ id: p.id, billId: p.billId, name: p.bill.name, dueDate: p.dueDate, paidOn: p.paidOn, amount: Number(p.amount), reference: p.reference, paidBy: p.paidBy?.name ?? "—" })),
  };
}

/** Counts for the tracker's tiles and the dashboard notice (in the person's scope). */
export async function billCounts(ctx: AppContext) {
  const rows = await listBills(ctx);
  const unverified = await prisma.utilityBillPayment.count({ where: { organizationId: ctx.organization.id, verifiedAt: null, bill: billScope(ctx) } });
  return {
    total: rows.length,
    overdue: rows.filter((r) => r.state === "OVERDUE").length,
    dueNow: rows.filter((r) => r.state === "DUE" || r.state === "FINAL_DAY").length,
    upcoming: rows.filter((r) => r.state === "UPCOMING").length,
    noDate: rows.filter((r) => r.state === "NO_DATE").length,
    unverified,
  };
}

/** Bill due dates between two days (for the due-date calendar), in the person's scope. */
export async function billAgenda(ctx: AppContext, from: Date, to: Date) {
  const bills = await prisma.utilityBill.findMany({
    where: { ...billScope(ctx), isActive: true, nextDueDate: { not: null, lte: to } },
    select: { id: true, name: true, nextDueDate: true, frequency: true, dueDay: true, everyNDays: true, leadDays: true },
  });
  const out: { billId: string; name: string; dueDate: Date; current: boolean }[] = [];
  for (const b of bills) {
    for (const d of cyclesBetween(b, b.nextDueDate!, from, to)) out.push({ billId: b.id, name: b.name, dueDate: d, current: d.getTime() === b.nextDueDate!.getTime() });
  }
  return out;
}

// ---------------------------------------------------------------- daily reminders (15-minute cron)

/** Reminders go out once a day per bill, from 09:00 in the firm's time zone. */
export async function sweepBillReminders(organizationId: string, tz: string, now = new Date()): Promise<number> {
  if (minutesOfDayInTz(now, tz) < 9 * 60) return 0;
  const today = dateOnly(isoDateInTz(now, tz));
  const bills = await prisma.utilityBill.findMany({
    where: { organizationId, isActive: true, nextDueDate: { not: null, lte: addDays(today, 60) }, OR: [{ lastReminderOn: null }, { lastReminderOn: { lt: today } }] },
    select: { id: true, name: true, nextDueDate: true, leadDays: true, usualAmount: true, makerId: true, checkerId: true, ownerId: true },
  });
  let sent = 0;
  for (const b of bills) {
    const state = billState(b, today);
    if (!needsAction(state)) continue;
    const due = b.nextDueDate!;
    const people = [b.makerId, b.checkerId, ...(ownerInvolved(state) ? [b.ownerId] : [])].filter((x): x is string => !!x);
    const late = state === "OVERDUE" ? daysOverdue(due, today) : 0;
    await prisma.$transaction(async (tx) => {
      // Claim the day first so two sweeps never send twice.
      const claimed = await tx.utilityBill.updateMany({ where: { id: b.id, OR: [{ lastReminderOn: null }, { lastReminderOn: { lt: today } }] }, data: { lastReminderOn: today } });
      if (!claimed.count || !people.length) return;
      await notifyEmployees(tx, organizationId, [...new Set(people)], {
        type: state === "OVERDUE" ? "utility.overdue" : "utility.reminder",
        title: state === "OVERDUE"
          ? `Overdue ${late} day${late === 1 ? "" : "s"}: ${b.name} (last date ${formatDate(due)})`
          : state === "FINAL_DAY" ? `Last day today: pay ${b.name}` : `Pay ${b.name} — last date ${formatDate(due)}`,
        body: `${b.usualAmount ? `Usually ${inr(Number(b.usualAmount))}. ` : ""}Mark it Paid (date, amount, reference) to stop these reminders.`,
        link: `/app/trackers/utility-bills/${b.id}`,
      });
      sent++;
    });
  }
  return sent;
}

// ---------------------------------------------------------------- Excel import

export const BILL_IMPORT_HELP = "Our template, or the client's own 'Bills Master' sheet. Required: name, frequency, last due date (or due day), Maker, Checker.";

type PlannedBill = BillRowInput & { makerId: string; checkerId: string; ownerId: string | null };

async function analyseBillFile(ctx: AppContext, file: File, opts: { allowNoDate?: boolean } = {}): Promise<{ preview: SheetPreview; planned: PlannedBill[]; rejected: { row: number; name: string; errors: string[] }[] }> {
  let raw;
  try {
    raw = await readTableFile(file, { what: "utility bills", preferSheet: /bills master|utilit|bills/i });
  } catch (e) {
    if (e instanceof TableFileError) throw new BusinessRuleError(e.message);
    throw e;
  }
  let h = -1;
  let map: Record<string, number> | null = null;
  for (let i = 0; i < Math.min(raw.length, 15) && !map; i++) { map = mapBillHeaders(raw[i].cells); if (map) h = i; }
  if (!map) throw new BusinessRuleError("The headings were not found. Use the template (Utility / bill name, Frequency, Last due date, Maker, Checker …).");
  const today = todayDateOnly(ctx.organization.timezone);
  const [employees, existing, firm] = await Promise.all([
    prisma.employee.findMany({ where: { organizationId: ctx.organization.id, employmentStatus: { not: "EXITED" } }, select: { id: true, firstName: true, lastName: true, permanentEmployeeCode: true } }),
    prisma.utilityBill.findMany({ where: { organizationId: ctx.organization.id, isActive: true }, select: { name: true, accountNumber: true } }),
    prisma.organizationMembership.findFirst({ where: { organizationId: ctx.organization.id, role: "OWNER", status: "ACTIVE", employeeId: { not: null } }, select: { employeeId: true } }),
  ]);
  const findPerson = (text: string): { id: string } | { error: string } => {
    const t = text.trim().toLowerCase().replace(/\s+/g, " ");
    const full = employees.filter((e) => nm(e).toLowerCase() === t || e.permanentEmployeeCode?.toLowerCase() === t);
    if (full.length === 1) return { id: full[0].id };
    const first = employees.filter((e) => e.firstName.trim().toLowerCase() === t || nm(e).toLowerCase().startsWith(`${t} `));
    if (first.length === 1) return { id: first[0].id };
    if (first.length > 1 || full.length > 1) return { error: `"${text}" matches more than one person — write the full name` };
    return { error: `No current team member named "${text}"` };
  };
  const taken = new Set(existing.map((b) => billKey(b.name, b.accountNumber)));
  const inFile = new Set<string>();
  const rows: SheetRowCheck[] = [];
  const planned: PlannedBill[] = [];
  const rejected: { row: number; name: string; errors: string[] }[] = [];
  for (const r of raw.slice(h + 1)) {
    const res = readBillRow(r.cells, map, r.n, today, { leadDays: 2 }, opts);
    if ("skip" in res) continue;
    const nameCell = map.name !== undefined ? (r.cells[map.name] ?? "").trim() : "";
    if (/^example\b|delete this row/i.test(`${nameCell} ${map.remark !== undefined ? r.cells[map.remark] ?? "" : ""}`)) { rows.push({ row: r.n, who: nameCell, detail: "", outcome: "skip", message: "Example row" }); continue; }
    const fail = (errors: string[]) => { rejected.push({ row: r.n, name: nameCell, errors }); rows.push({ row: r.n, who: nameCell, detail: "", outcome: "error", message: errors.join("; ") }); };
    if ("errors" in res) { fail(res.errors); continue; }
    const b = res.bill;
    const errors: string[] = [];
    const maker = findPerson(b.maker);
    const checker = findPerson(b.checker);
    const owner = b.owner ? findPerson(b.owner) : firm?.employeeId ? { id: firm.employeeId } : null;
    if ("error" in maker) errors.push(`Maker: ${maker.error}`);
    if ("error" in checker) errors.push(`Checker: ${checker.error}`);
    if (owner && "error" in owner) errors.push(`Owner: ${owner.error}`);
    if ("id" in maker && "id" in checker && maker.id === checker.id) errors.push("Maker and Checker are the same person");
    const key = billKey(b.name, b.accountNumber);
    if (taken.has(key)) errors.push("Duplicate: this bill is already in the tracker");
    else if (inFile.has(key)) errors.push("Duplicate: the same bill is on an earlier row of this file");
    if (errors.length) { fail(errors); continue; }
    inFile.add(key);
    const detail = `${b.frequency === "EVERY_N_DAYS" ? `Every ${b.everyNDays} days` : BILL_FREQUENCIES[b.frequency]} · ${b.nextDueDate ? `last date ${formatDate(b.nextDueDate)} (internal ${formatDate(internalDueOf(b.nextDueDate, b.leadDays))})` : "date needed"} · ${b.maker} / ${b.checker}`;
    rows.push({ row: r.n, who: b.name, detail, outcome: "ready", message: b.nextDueDate ? undefined : "Ready — enter the last due date later (no reminders until then)" });
    planned.push({ ...b, makerId: (maker as { id: string }).id, checkerId: (checker as { id: string }).id, ownerId: owner && "id" in owner ? owner.id : null });
  }
  if (!rows.length) throw new BusinessRuleError("No bill rows were found under the headings.");
  return {
    preview: { rows, ready: planned.length, errors: rows.filter((x) => x.outcome === "error").length, skipped: rows.filter((x) => x.outcome === "skip").length, note: owner0Note(firm?.employeeId) },
    planned, rejected,
  };
}
const owner0Note = (ownerId: string | null | undefined) => (ownerId ? "Rows without an Owner get the firm's owner as Owner (reminded from the last date)." : undefined);

export async function previewBillImport(ctx: AppContext, file: File) {
  if (!canManageBills(ctx)) throw new BusinessRuleError("Only an administrator can import utility bills.");
  return (await analyseBillFile(ctx, file)).preview;
}

/** The rejected rows with their reasons (the error report). */
export async function billImportErrors(ctx: AppContext, file: File) {
  if (!canManageBills(ctx)) throw new BusinessRuleError("Only an administrator can import utility bills.");
  return (await analyseBillFile(ctx, file)).rejected;
}

export async function runBillImport(ctx: AppContext, file: File, opts: { allowNoDate?: boolean } = {}) {
  if (!canManageBills(ctx)) throw new BusinessRuleError("Only an administrator can import utility bills.");
  const { planned, rejected } = await analyseBillFile(ctx, file, opts);
  if (!planned.length) throw new BusinessRuleError("No row is ready to import.");
  await saveImportedBills(ctx.organization.id, ctx.user.id, planned, async (tx, ids) => {
    await audit(tx, ctx, "utility.imported", "organization", ctx.organization.id, { count: ids.length, rejected: rejected.length });
  });
  return { saved: planned.length, rejected };
}

/** Saves analysed rows (also used by the opening-list script). */
export async function saveImportedBills(organizationId: string, userId: string | null, planned: PlannedBill[], after?: (tx: Tx, ids: string[]) => Promise<void>) {
  return prisma.$transaction(async (tx) => {
    const ids: string[] = [];
    for (const b of planned) {
      const bill = await tx.utilityBill.create({
        data: {
          organizationId, name: b.name, provider: b.provider, accountNumber: b.accountNumber, location: b.location, frequency: b.frequency,
          everyNDays: b.everyNDays, dueDay: b.dueDay, nextDueDate: b.nextDueDate, leadDays: b.leadDays, usualAmount: b.usualAmount,
          makerId: b.makerId, checkerId: b.checkerId, ownerId: b.ownerId, remark: b.remark, createdById: userId,
        },
      });
      ids.push(bill.id);
    }
    if (after) await after(tx, ids);
    return ids;
  }, { timeout: 30_000 });
}

export { analyseBillFile as analyseBillFileForScript };
