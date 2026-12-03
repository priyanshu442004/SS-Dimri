import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { addDays, todayDateOnly, toIsoDate } from "@/lib/dates";
import { planOccurrences } from "@/lib/domain/compliance-schedule";
import { stageProgress } from "@/lib/domain/compliance-workflows";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { clientScope } from "./clients";
import { complianceScope } from "./compliance";
import { extensionMap, holidaySet, loadRules, stateCodeOf } from "./compliance-rules";

// Due-date agenda (client's home screen, Dec 2026): every compliance due date of the clients a person may see
// — filings already created (with their task and step) and the ones still to come from the compliance rules
// — plus notice replies and the office's utility bills. Feeds the dashboard calendar, its "next 7 days /
// overdue / upcoming" tabs and the Compliance due dates page.

export type AgendaKind = "compliance" | "notice" | "utility";
/**
 * done      — filed (task approved / marked done) or notice replied
 * overdue   — created, not done, internal due date passed (notice: reply date passed)
 * open      — created (task running), not yet overdue
 * upcoming  — date entered: its task is created on the task date
 * no_date   — no date entered for this client's compliance: no automatic task
 */
export type AgendaStatus = "done" | "overdue" | "open" | "upcoming" | "no_date";
export const AGENDA_STATUS_LABELS: Record<AgendaStatus, string> = { done: "Done", overdue: "Overdue", open: "In progress", upcoming: "Task on its date", no_date: "No date set" };

export type AgendaItem = {
  key: string;
  kind: AgendaKind;
  /** Statutory due date / reply due date / bill due date ("YYYY-MM-DD"). */
  due: string;
  internalDue: string | null;
  taskDate: string | null;
  itemId: string | null;
  title: string;
  form: string | null;
  period: string | null;
  department: string;
  clientId: string | null;
  client: string | null;
  status: AgendaStatus;
  maker: string | null;
  taskId: string | null;
  step: string | null;
  unallocated: boolean;
  /** Where the line opens (utility bills: the bill), when not the task / client. */
  href?: string | null;
};

export type AgendaFilters = { clientId?: string; department?: string; itemId?: string; q?: string };

const person = (e: { firstName: string; lastName: string | null } | null) => (e ? `${e.firstName} ${e.lastName ?? ""}`.trim() : null);
const NOBODY = "00000000-0000-0000-0000-000000000000";

function noticeScope(ctx: AppContext): Prisma.ClientNoticeWhereInput {
  if (can(ctx, "compliance.manage")) return { organizationId: ctx.organization.id };
  return { organizationId: ctx.organization.id, OR: [{ responsibleEmployeeId: ctx.employee?.id ?? NOBODY }, { client: clientScope(ctx) }] };
}

function clientWhere(ctx: AppContext, f: AgendaFilters): Prisma.ClientWhereInput {
  return {
    AND: [
      clientScope(ctx),
      f.clientId ? { id: f.clientId } : {},
      f.q ? { OR: [{ tradeName: { contains: f.q, mode: "insensitive" } }, { clientCode: { contains: f.q, mode: "insensitive" } }] } : {},
    ],
  };
}

const entrySelect = {
  id: true, clientId: true, complianceItemId: true, complianceType: true, department: true, periodKey: true, periodLabel: true, dueDate: true, internalDueDate: true, taskDate: true,
  actionTaken: true, taskId: true, unallocated: true, registrationNumber: true,
  client: { select: { tradeName: true } }, responsible: { select: { firstName: true, lastName: true } },
  item: { select: { name: true, form: true, isFirmOnly: true } }, task: { select: { workflowCode: true, stageNo: true } },
} satisfies Prisma.ComplianceEntrySelect;
type EntryRow = Prisma.ComplianceEntryGetPayload<{ select: typeof entrySelect }>;

const noticeSelect = {
  id: true, clientId: true, department: true, section: true, reference: true, replyDueDate: true, status: true, taskId: true,
  client: { select: { tradeName: true } }, responsible: { select: { firstName: true, lastName: true } }, task: { select: { workflowCode: true, stageNo: true } },
} satisfies Prisma.ClientNoticeSelect;
type NoticeRow = Prisma.ClientNoticeGetPayload<{ select: typeof noticeSelect }>;

function entryItem(e: EntryRow, today: Date): AgendaItem {
  const internal = e.internalDueDate ?? e.dueDate;
  const status: AgendaStatus = e.actionTaken ? "done" : internal < today ? "overdue" : "open";
  const utility = !e.clientId && (!!e.item?.isFirmOnly || e.department === "Office");
  const step = e.task ? stageProgress(e.task.workflowCode, e.task.stageNo) : null;
  return {
    key: `e-${e.id}`, kind: utility ? "utility" : "compliance", due: toIsoDate(e.dueDate), internalDue: e.internalDueDate ? toIsoDate(e.internalDueDate) : null, taskDate: e.taskDate ? toIsoDate(e.taskDate) : null,
    itemId: e.complianceItemId,
    // Rows of the rules carry the period separately; a row added by hand has it in its name.
    title: e.periodLabel && e.item ? e.item.name : e.complianceType,
    form: utility ? e.registrationNumber : e.item?.form ?? null, period: e.periodLabel,
    department: e.department, clientId: e.clientId, client: e.client?.tradeName ?? null, status, maker: person(e.responsible), taskId: e.taskId,
    step: step && status !== "done" ? (step.stageNo ? `Step ${step.stageNo}/${step.total} · ${step.stage!.name}` : "Not started") : null, unallocated: e.unallocated,
  };
}

function noticeItem(n: NoticeRow, today: Date): AgendaItem {
  const step = n.task ? stageProgress(n.task.workflowCode, n.task.stageNo) : null;
  return {
    key: `n-${n.id}`, kind: "notice", due: toIsoDate(n.replyDueDate), internalDue: null, taskDate: null, itemId: null,
    title: `Reply to ${n.section ? `${n.section} ` : ""}notice`, form: n.reference, period: null, department: n.department,
    clientId: n.clientId, client: n.client.tradeName, status: n.status !== "OPEN" ? "done" : n.replyDueDate < today ? "overdue" : "open",
    maker: person(n.responsible), taskId: n.taskId, step: step && n.status === "OPEN" ? (step.stageNo ? `Step ${step.stageNo}/${step.total}` : "Not started") : null, unallocated: false,
  };
}

const sortItems = (a: AgendaItem, b: AgendaItem) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title) || (a.client ?? "").localeCompare(b.client ?? "");

/** Everything due between `from` and `to` (inclusive) the person may see. */
export async function agendaBetween(ctx: AppContext, from: Date, to: Date, f: AgendaFilters = {}): Promise<AgendaItem[]> {
  const organizationId = ctx.organization.id;
  const today = todayDateOnly(ctx.organization.timezone);
  const [rules, holidays, extensions] = await Promise.all([loadRules(organizationId), holidaySet(organizationId), extensionMap(organizationId)]);
  const futureFrom = from > today ? from : today;

  const [entries, links, notices] = await Promise.all([
    prisma.complianceEntry.findMany({
      where: {
        AND: [
          complianceScope(ctx), { dueDate: { gte: from, lte: to } },
          f.department ? { department: f.department } : {}, f.itemId ? { complianceItemId: f.itemId } : {},
          f.clientId || f.q ? { client: clientWhere(ctx, f) } : {},
        ],
      },
      take: 20_000,
      select: entrySelect,
    }),
    // Compliances chosen for the clients: their coming due dates whether or not a task exists yet. Team
    // members see the clients they work on; the filings they make / check / review come from the rows above.
    futureFrom > to ? Promise.resolve([]) : prisma.clientCompliance.findMany({
      where: {
        client: { AND: [clientWhere(ctx, f), { status: "ACTIVE" }] },
        item: { schedule: { not: Prisma.DbNull }, isFirmOnly: false, isActive: true, ...(f.department ? { department: f.department } : {}) },
        ...(f.itemId ? { complianceItemId: f.itemId } : {}),
      },
      take: 50_000,
      select: { clientId: true, complianceItemId: true, startDate: true, client: { select: { tradeName: true, gstRegistrations: { orderBy: { createdAt: "asc" }, take: 1, select: { gstin: true } } } } },
    }),
    f.itemId ? Promise.resolve([]) : prisma.clientNotice.findMany({
      where: { AND: [noticeScope(ctx), { replyDueDate: { gte: from, lte: to }, status: { not: "CLOSED" } }, f.department ? { department: f.department } : {}, f.clientId || f.q ? { client: clientWhere(ctx, f) } : {}] },
      take: 2000,
      select: noticeSelect,
    }),
  ]);

  const out: AgendaItem[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.clientId && e.complianceItemId) {
      if (e.periodKey) seen.add(`${e.clientId}|${e.complianceItemId}|${e.periodKey}`);
      seen.add(`${e.clientId}|${e.complianceItemId}|due:${toIsoDate(e.dueDate)}`);
    }
    out.push(entryItem(e, today));
  }
  // Still to come (today on): a past period with no row is not known about, so it is not shown.
  for (const l of links) {
    const rule = rules.get(l.complianceItemId);
    if (!rule?.schedule) continue;
    const occ = planOccurrences({ schedule: rule.schedule, startDate: l.startDate, leadDays: rule.leadDays, internalDays: rule.internalDays, holidays, stateCode: stateCodeOf(l.client), extensions: extensions.get(rule.itemId) }, futureFrom, to);
    for (const o of occ) {
      if (seen.has(`${l.clientId}|${rule.itemId}|${o.key}`) || seen.has(`${l.clientId}|${rule.itemId}|due:${toIsoDate(o.due)}`) || seen.has(`${l.clientId}|${rule.itemId}|due:${toIsoDate(o.originalDue)}`)) continue;
      out.push({
        key: `o-${l.clientId}-${rule.itemId}-${o.key}`, kind: "compliance", due: toIsoDate(o.due), internalDue: toIsoDate(o.internalDue), taskDate: o.scheduled ? toIsoDate(o.taskDate) : null,
        itemId: rule.itemId, title: rule.name, form: rule.form, period: o.label, department: rule.department, clientId: l.clientId, client: l.client.tradeName,
        status: o.scheduled && rule.autoTasks ? "upcoming" : "no_date", maker: null, taskId: null, step: null, unallocated: false,
      });
    }
  }
  for (const n of notices) out.push(noticeItem(n, today));
  if (!f.itemId && !f.clientId && !f.q && (!f.department || f.department === "Office")) out.push(...(await billItems(ctx, from, to, today)));
  return out.sort(sortItems);
}

/** Utility bills (tracker, 3 Dec 2026) on the calendar: this cycle and later ones, and cycles paid in the window. */
async function billItems(ctx: AppContext, from: Date, to: Date, today: Date): Promise<AgendaItem[]> {
  const { billAgenda, billScope } = await import("./utility-bills");
  const [cycles, paid] = await Promise.all([
    billAgenda(ctx, from, to),
    prisma.utilityBillPayment.findMany({ where: { organizationId: ctx.organization.id, bill: billScope(ctx), dueDate: { gte: from, lte: to } }, select: { id: true, dueDate: true, billId: true, bill: { select: { name: true, accountNumber: true, leadDays: true } } } }),
  ]);
  const bills = await prisma.utilityBill.findMany({ where: { id: { in: [...new Set(cycles.map((c) => c.billId))] } }, select: { id: true, leadDays: true, accountNumber: true, maker: { select: { firstName: true, lastName: true } } } });
  const byId = new Map(bills.map((b) => [b.id, b]));
  const out: AgendaItem[] = cycles.map((c) => {
    const b = byId.get(c.billId);
    const internal = addDays(c.dueDate, -(b?.leadDays ?? 2));
    return {
      key: `u-${c.billId}-${toIsoDate(c.dueDate)}`, kind: "utility", due: toIsoDate(c.dueDate), internalDue: toIsoDate(internal), taskDate: null, itemId: null,
      title: c.name, form: b?.accountNumber ?? null, period: null, department: "Office", clientId: null, client: null,
      status: !c.current ? "upcoming" : c.dueDate < today ? "overdue" : internal <= today ? "open" : "upcoming",
      maker: b?.maker ? `${b.maker.firstName} ${b.maker.lastName ?? ""}`.trim() : null, taskId: null, step: null, unallocated: false, href: `/app/utility-bills/${c.billId}`,
    };
  });
  for (const p of paid) {
    out.push({
      key: `up-${p.id}`, kind: "utility", due: toIsoDate(p.dueDate), internalDue: toIsoDate(addDays(p.dueDate, -p.bill.leadDays)), taskDate: null, itemId: null,
      title: p.bill.name, form: p.bill.accountNumber, period: null, department: "Office", clientId: null, client: null, status: "done",
      maker: null, taskId: null, step: null, unallocated: false, href: `/app/utility-bills/${p.billId}#payments`,
    });
  }
  return out;
}

/** Filings not done whose internal due date has passed (however old), and unanswered notices past their date. */
export async function agendaOverdue(ctx: AppContext, f: AgendaFilters = {}): Promise<AgendaItem[]> {
  const today = todayDateOnly(ctx.organization.timezone);
  const [entries, notices] = await Promise.all([
    prisma.complianceEntry.findMany({
      where: {
        AND: [
          complianceScope(ctx), { actionTaken: false },
          { OR: [{ internalDueDate: { lt: today } }, { internalDueDate: null, dueDate: { lt: today } }] },
          f.department ? { department: f.department } : {}, f.itemId ? { complianceItemId: f.itemId } : {},
          f.clientId || f.q ? { client: clientWhere(ctx, f) } : {},
        ],
      },
      take: 5000,
      select: entrySelect,
    }),
    f.itemId ? Promise.resolve([]) : prisma.clientNotice.findMany({
      where: { AND: [noticeScope(ctx), { status: "OPEN", replyDueDate: { lt: today } }, f.department ? { department: f.department } : {}, f.clientId || f.q ? { client: clientWhere(ctx, f) } : {}] },
      take: 1000,
      select: noticeSelect,
    }),
  ]);
  const bills = !f.itemId && !f.clientId && !f.q && (!f.department || f.department === "Office")
    ? (await billItems(ctx, addDays(today, -400), addDays(today, -1), today)).filter((i) => i.status === "overdue")
    : [];
  return [...entries.map((e) => entryItem(e, today)), ...notices.map((n) => noticeItem(n, today)), ...bills].sort(sortItems);
}

export type AgendaGroup = {
  key: string;
  kind: AgendaKind;
  due: string;
  title: string;
  form: string | null;
  period: string | null;
  department: string;
  items: AgendaItem[];
  counts: Record<AgendaStatus, number>;
};

/** One line per compliance + period + due date (with its clients); one per notice / bill. */
export function groupAgenda(items: AgendaItem[]): AgendaGroup[] {
  const map = new Map<string, AgendaGroup>();
  for (const i of items) {
    const key = i.kind === "compliance" && i.itemId ? `${i.due}|${i.itemId}|${i.period ?? ""}` : i.key;
    const g = map.get(key) ?? { key, kind: i.kind, due: i.due, title: i.title, form: i.form, period: i.period, department: i.department, items: [], counts: { done: 0, overdue: 0, open: 0, upcoming: 0, no_date: 0 } };
    g.items.push(i);
    g.counts[i.status]++;
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
}

/** The dashboard's calendar month and its three lists (next 7 days, overdue, next 30 days). */
export async function dashboardAgenda(ctx: AppContext, month: string | undefined) {
  const today = todayDateOnly(ctx.organization.timezone);
  const m = /^\d{4}-\d{2}$/.test(month ?? "") ? month! : toIsoDate(today).slice(0, 7);
  const [y, mo] = m.split("-").map(Number);
  const first = new Date(Date.UTC(y, mo - 1, 1));
  const last = new Date(Date.UTC(y, mo, 0));
  // The grid shows whole weeks: from the Sunday before the 1st to the Saturday after the last day.
  const gridFrom = addDays(first, -first.getUTCDay());
  const gridTo = addDays(last, 6 - last.getUTCDay());
  const soonTo = addDays(today, 30);
  const from = gridFrom < today ? gridFrom : today;
  const to = gridTo > soonTo ? gridTo : soonTo;
  const [items, overdue] = await Promise.all([agendaBetween(ctx, from, to), agendaOverdue(ctx)]);
  const t = toIsoDate(today);
  const in7 = toIsoDate(addDays(today, 7));
  const in30 = toIsoDate(soonTo);
  const grid = items.filter((i) => i.due >= toIsoDate(gridFrom) && i.due <= toIsoDate(gridTo));
  const notDone = (i: AgendaItem) => i.status !== "done";
  return {
    month: m,
    today: t,
    gridFrom: toIsoDate(gridFrom),
    gridTo: toIsoDate(gridTo),
    days: groupByDay(grid),
    next7: groupAgenda(items.filter((i) => i.due >= t && i.due <= in7 && notDone(i))),
    overdue: groupAgenda(overdue),
    upcoming: groupAgenda(items.filter((i) => i.due > in7 && i.due <= in30 && notDone(i))),
    overdueCount: overdue.length,
  };
}

export type DayGroups = Record<string, AgendaGroup[]>;

function groupByDay(items: AgendaItem[]): DayGroups {
  const out: DayGroups = {};
  for (const g of groupAgenda(items)) (out[g.due] ??= []).push(g);
  return out;
}

/** Trims each group's client list for sending to the browser (the full list is on the due-dates page). */
export function trimGroups<T extends AgendaGroup>(groups: T[], perGroup = 25): T[] {
  return groups.map((g) => ({ ...g, items: g.items.slice(0, perGroup) }));
}
