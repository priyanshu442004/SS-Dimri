import "server-only";
import { prisma } from "@/lib/db";
import { addDays, dateOnly, isoDateInTz, todayDateOnly } from "@/lib/dates";
import { inLine } from "@/lib/hierarchy";
import { NO_EMPLOYEE } from "@/lib/ids";
import { notAClient } from "@/lib/domain/client-names";
import { saysClient } from "@/lib/domain/daily-plan";
import { onClientReport } from "@/lib/domain/tracker";
import type { AppContext } from "@/lib/session";
import { taskScope } from "./tasks";
import { pendingScope, timesheetWho, trackerWho } from "./worklog";

// Client Pending Report (client, 18 Dec 2026, S.No. 197): everything we still wait for from clients, from every
// place in the ERP where it can be recorded. Until then it read one column of the Accounting Workflow Tracker that
// nobody fills, so it was always blank.

export const CLIENT_PENDING_SOURCES = {
  EOD: "EOD report",
  TASK: "Task waiting for client",
  PENDING: "Pending tracker",
  TIMESHEET: "Daily log",
  TRACKER: "Workflow tracker",
} as const;
export type ClientPendingSource = keyof typeof CLIENT_PENDING_SOURCES;

export type ClientPendingRow = {
  key: string; client: string; refNo: string | null; branch: string | null; periodFrom: Date | null; periodTo: Date | null;
  item: string; askedOn: Date | null; dueBy: Date | null; status: string; source: ClientPendingSource; by: string | null; href: string;
};

const nameOf = (e: { firstName: string; lastName: string | null } | null | undefined) => (e ? `${e.firstName} ${e.lastName ?? ""}`.trim() : null);
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** Days an EOD line marked "Pending with: Client" is looked back for. */
const EOD_DAYS = 60;

export async function clientPendingItems(ctx: AppContext): Promise<ClientPendingRow[]> {
  const organizationId = ctx.organization.id;
  const tz = ctx.organization.timezone;
  const who = timesheetWho(ctx);
  const [lines, entries, items, tasks, eod] = await Promise.all([
    prisma.trackerLine.findMany({
      where: { organizationId, AND: [trackerWho(ctx)], clientPendingItem: { not: null }, OR: [{ clientPendingStatus: null }, { clientPendingStatus: { not: "Cleared" } }] },
      take: 3000, include: { maker: { select: { firstName: true, lastName: true } } },
    }),
    prisma.timesheetEntry.findMany({
      where: { organizationId, ...who, trackerLineId: null, clientPendingItem: { not: null } },
      orderBy: [{ workDate: "desc" }, { createdAt: "desc" }], take: 3000,
      select: { id: true, clientNameText: true, branch: true, periodFrom: true, periodTo: true, workDate: true, clientPendingItem: true, clientRaisedOn: true, clientDueBy: true, clientPendingStatus: true, employee: { select: { firstName: true, lastName: true } } },
    }),
    prisma.pendingItem.findMany({
      where: { AND: [pendingScope(ctx), { pendingWith: "CLIENT", status: { not: "CLOSED" } }] },
      take: 2000, include: { client: { select: { tradeName: true } }, raisedByEmployee: { select: { firstName: true, lastName: true } } },
    }),
    prisma.task.findMany({
      where: { AND: [taskScope(ctx), { status: "AWAITING_CLIENT", clientId: { not: null } }] },
      take: 2000,
      select: {
        id: true, title: true, dueAt: true, updatedAt: true, client: { select: { tradeName: true } }, maker: { select: { firstName: true, lastName: true } },
        activities: { where: { type: "STATUS_CHANGED", toValue: "AWAITING_CLIENT" }, orderBy: { createdAt: "desc" }, take: 1, select: { note: true, createdAt: true } },
      },
    }),
    // Every answered line since, newest first: the latest answer about a piece of work decides whether it still waits.
    prisma.dailyPlanItem.findMany({
      where: { status: { not: null }, clientName: { not: null }, plan: { organizationId, planDate: { gte: addDays(todayDateOnly(tz), -EOD_DAYS) }, eodSubmittedAt: { not: null }, ...(who.employeeId ? { employeeId: NO_EMPLOYEE } : {}), ...(who.employee ? { employee: inLine(ctx) } : {}) } },
      orderBy: [{ plan: { planDate: "desc" } }, { updatedAt: "desc" }], take: 20_000,
      select: { id: true, taskId: true, clientName: true, task: true, reason: true, status: true, pendingWith: true, expectedBy: true, linkedTask: { select: { status: true } }, plan: { select: { planDate: true, employee: { select: { firstName: true, lastName: true } } } } },
    }),
  ]);
  const out: ClientPendingRow[] = [];
  for (const l of lines.filter(onClientReport)) {
    out.push({ key: `l${l.id}`, client: l.clientName, refNo: l.refNo, branch: l.branch, periodFrom: l.periodFrom, periodTo: l.periodTo, item: l.clientPendingItem!, askedOn: l.clientRaisedOn, dueBy: l.clientDueBy, status: l.clientPendingStatus ?? "Open", source: "TRACKER", by: nameOf(l.maker), href: `/app/timesheet?tab=tracker&client=${encodeURIComponent(l.clientName)}` });
  }
  const seen = new Set<string>();
  for (const e of entries) {
    const key = `${norm(e.clientNameText)}|${norm(e.clientPendingItem)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.clientPendingStatus === "Cleared") continue;
    out.push({ key: `t${e.id}`, client: e.clientNameText ?? "Client not given", refNo: null, branch: e.branch, periodFrom: e.periodFrom, periodTo: e.periodTo, item: e.clientPendingItem!, askedOn: e.clientRaisedOn ?? e.workDate, dueBy: e.clientDueBy, status: e.clientPendingStatus ?? "Open", source: "TIMESHEET", by: nameOf(e.employee), href: `/app/timesheet/${e.id}` });
  }
  for (const p of items) {
    out.push({ key: `p${p.id}`, client: p.client?.tradeName ?? "Client not given", refNo: null, branch: null, periodFrom: null, periodTo: null, item: p.requestDescription, askedOn: p.requestedOn, dueBy: p.dueBy, status: p.status === "AWAITING_RESPONSE" ? "Awaiting response" : p.status === "IN_PROGRESS" ? "In progress" : "Open", source: "PENDING", by: nameOf(p.raisedByEmployee), href: `/app/pending?tab=${p.category === "DAILY" ? "daily" : "communication"}&with=CLIENT` });
  }
  for (const t of tasks) {
    const since = t.activities[0];
    out.push({ key: `k${t.id}`, client: t.client!.tradeName, refNo: null, branch: null, periodFrom: null, periodTo: null, item: since?.note ? `${t.title}: ${since.note}` : `Information / documents for: ${t.title}`, askedOn: dateOnly(isoDateInTz(since?.createdAt ?? t.updatedAt, tz)), dueBy: t.dueAt ? dateOnly(isoDateInTz(t.dueAt, tz)) : null, status: "Open", source: "TASK", by: nameOf(t.maker), href: `/app/tasks/${t.id}` });
  }
  const waitingTasks = new Set(tasks.map((t) => t.id));
  const answered = new Set<string>();
  for (const i of eod) {
    // Without a choice (reports from before the list): a reason that says the client's data is awaited counts too.
    const client = i.pendingWith === "CLIENT" || (i.pendingWith === null && saysClient(i.reason));
    const key = i.taskId ?? `${norm(i.clientName)}|${norm(i.task)}`;
    if (answered.has(key)) continue;
    answered.add(key);
    if (i.status === "DONE" || !client || notAClient(i.clientName) || (i.taskId && (waitingTasks.has(i.taskId) || ["COMPLETED", "CANCELLED", "PENDING_REVIEW"].includes(i.linkedTask?.status ?? "")))) continue;
    out.push({ key: `e${i.id}`, client: i.clientName!, refNo: null, branch: null, periodFrom: null, periodTo: null, item: i.reason ? `${i.task}: ${i.reason}` : i.task, askedOn: i.plan.planDate, dueBy: i.expectedBy, status: "Open", source: "EOD", by: nameOf(i.plan.employee), href: i.taskId ? `/app/tasks/${i.taskId}` : `/app/timesheet?tab=team-plans&date=${i.plan.planDate.toISOString().slice(0, 10)}` });
  }
  // One client under one name: a typed name that differs only in capitals or spaces joins the registered client.
  const names = new Map<string, string>();
  for (const r of out) if (!names.has(norm(r.client)) || r.source === "TASK" || r.source === "PENDING") names.set(norm(r.client), r.client);
  for (const r of out) r.client = names.get(norm(r.client))!;
  return out.sort((a, b) => a.client.localeCompare(b.client) || (a.askedOn?.getTime() ?? 0) - (b.askedOn?.getTime() ?? 0));
}
