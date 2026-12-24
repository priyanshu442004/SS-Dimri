import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { addDays, isoDateInTz, todayDateOnly, zonedDateTime } from "@/lib/dates";
import { fullOrder, moveTo, type OrderItem } from "@/lib/domain/task-order";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { lineIds } from "@/lib/hierarchy";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";

// Order of work per person, P1, P2, P3 … (client, 21 and 23 Dec 2026; rules in lib/domain/task-order.ts). One order
// holds everything the person has to do today: the open tasks given to them and the other lines of today's plan
// (typed by them, old work, bills, payment follow-ups, compliance tasks of the client's team). The place of a given
// task is kept on its assignment; the place of a plan line on the line.

type Db = Prisma.TransactionClient;
const STILL_OPEN = OPEN_STATUSES.filter((s) => s !== "PENDING_REVIEW");
export const lineKey = (itemId: string) => `l:${itemId}`;

export type OrderedTask = OrderItem & {
  /** `taskId` is the key: the task's id, or `l:<plan line id>` for a line that is not a task. */
  assignmentId: string | null; itemId: string | null; employeeId: string; title: string; status: string; client: string | null; href: string | null; compliance: boolean;
};

// The time zone of a firm does not change from one minute to the next; it says which plan is today's.
const zones = new Map<string, { tz: string; at: number }>();
async function zoneOf(organizationId: string) {
  const z = zones.get(organizationId);
  if (z && Date.now() - z.at < 10 * 60_000) return z.tz;
  const { timezone } = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { timezone: true } });
  zones.set(organizationId, { tz: timezone, at: Date.now() });
  return timezone;
}

/** Everything each person still has to do, in their order of work. */
export async function ordersFor(organizationId: string, employeeIds: readonly string[], db: Db = prisma): Promise<Map<string, OrderedTask[]>> {
  if (!employeeIds.length) return new Map();
  const employee = { in: [...employeeIds] };
  const today = todayDateOnly(await zoneOf(organizationId));
  const [given, lines] = await Promise.all([
    db.taskAssignment.findMany({
      where: { employeeId: employee, removedAt: null, task: { organizationId, status: { in: STILL_OPEN } } },
      select: {
        id: true, employeeId: true, sequence: true, assignedAt: true,
        task: { select: { id: true, title: true, isAsap: true, priority: true, dueAt: true, status: true, client: { select: { tradeName: true } }, complianceEntry: { select: { id: true } } } },
      },
    }),
    db.dailyPlanItem.findMany({
      where: { plan: { employeeId: employee, organizationId, planDate: today, eodSubmittedAt: null }, OR: [{ status: null }, { status: { not: "DONE" } }] },
      select: {
        id: true, task: true, clientName: true, priority: true, expectedBy: true, createdAt: true, sequence: true, startedAt: true, taskId: true, utilityBillId: true, debtor: { select: { clientId: true } },
        plan: { select: { employeeId: true } }, linkedTask: { select: { status: true, isAsap: true, priority: true, dueAt: true, complianceEntry: { select: { id: true } } } },
      },
    }),
  ]);
  const by = new Map<string, OrderedTask[]>();
  const add = (t: OrderedTask) => by.set(t.employeeId, [...(by.get(t.employeeId) ?? []), t]);
  const have = new Set<string>();
  for (const r of given) {
    have.add(`${r.employeeId}|${r.task.id}`);
    add({
      taskId: r.task.id, assignmentId: r.id, itemId: null, employeeId: r.employeeId, sequence: r.sequence, assignedAt: r.assignedAt, title: r.task.title, isAsap: r.task.isAsap, priority: r.task.priority, dueAt: r.task.dueAt,
      status: r.task.status, client: r.task.client?.tradeName ?? null, href: `/app/tasks/${r.task.id}`, compliance: !!r.task.complianceEntry, later: !!r.task.complianceEntry,
    });
  }
  for (const i of lines) {
    const employeeId = i.plan.employeeId;
    if (i.taskId && (have.has(`${employeeId}|${i.taskId}`) || !i.linkedTask || !(STILL_OPEN as string[]).includes(i.linkedTask.status))) continue;
    const t = i.linkedTask;
    add({
      taskId: i.taskId ?? lineKey(i.id), assignmentId: null, itemId: i.id, employeeId, sequence: i.sequence, assignedAt: i.createdAt, title: i.task, isAsap: t?.isAsap ?? i.priority === "URGENT", priority: t?.priority ?? i.priority ?? "MEDIUM", dueAt: t?.dueAt ?? i.expectedBy,
      status: t?.status ?? (i.startedAt ? "IN_PROGRESS" : "ASSIGNED"), client: i.clientName, compliance: !!t?.complianceEntry, later: !!t?.complianceEntry,
      href: i.taskId ? `/app/tasks/${i.taskId}` : i.utilityBillId ? `/app/trackers/utility-bills/${i.utilityBillId}` : i.debtor ? `/app/dues/${i.debtor.clientId}` : null,
    });
  }
  return new Map([...by].map(([id, list]) => [id, fullOrder(list)]));
}

/** P number of everything these people still have to do, keyed `employeeId|taskId` or `employeeId|l:<plan line>`. */
export async function taskRanks(organizationId: string, employeeIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [id, list] of await ordersFor(organizationId, [...new Set(employeeIds)])) list.forEach((t, i) => out.set(`${id}|${t.taskId}`, i + 1));
  return out;
}

/** The P number of a line of a person's plan. */
export const rankOfLine = (ranks: ReadonlyMap<string, number>, employeeId: string, i: { id: string; taskId: string | null }) => ranks.get(`${employeeId}|${i.taskId ?? lineKey(i.id)}`);

/**
 * Give a piece of work its place in the order of each person (at = null: by its priority), and keep the places
 * 1…n. The people are locked, so two leads giving work at once do not mix the order up.
 */
export async function placeTask(tx: Db, organizationId: string, key: string, employeeIds: readonly string[], at: number | null = null) {
  if (!employeeIds.length) return;
  const ids = [...new Set(employeeIds)].sort();
  await tx.$queryRaw`SELECT id FROM employees WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
  const orders = await ordersFor(organizationId, ids, tx);
  const given: { id: string; place: number }[] = [];
  const lines: { id: string; place: number }[] = [];
  for (const list of orders.values()) {
    const by = new Map(list.map((t) => [t.taskId, t]));
    for (const { key: k, place } of moveTo(list, key, at)) {
      const t = by.get(k)!;
      if (t.assignmentId) given.push({ id: t.assignmentId, place });
      else lines.push({ id: t.itemId!, place });
    }
  }
  if (given.length) await tx.$executeRaw`UPDATE task_assignments a SET sequence = v.place FROM (SELECT unnest(${given.map((x) => x.id)}::uuid[]) AS id, unnest(${given.map((x) => x.place)}::int[]) AS place) v WHERE a.id = v.id`;
  if (lines.length) await tx.$executeRaw`UPDATE daily_plan_items i SET sequence = v.place FROM (SELECT unnest(${lines.map((x) => x.id)}::uuid[]) AS id, unnest(${lines.map((x) => x.place)}::int[]) AS place) v WHERE i.id = v.id`;
}

/** Places given on earlier days to work that comes back in today's plan (a team's compliance task, a bill, a follow-up). */
export async function earlierPlaces(employeeId: string, day: Date) {
  const rows = await prisma.dailyPlanItem.findMany({
    where: { sequence: { not: null }, plan: { employeeId, planDate: { lt: day, gte: addDays(day, -14) } } },
    orderBy: { plan: { planDate: "asc" } }, select: { id: true, taskId: true, utilityBillId: true, debtorId: true, sequence: true },
  });
  return new Map(rows.map((r) => [r.taskId ?? r.utilityBillId ?? r.debtorId ?? r.id, r.sequence!]));
}

/** May this member set the order of work of the person? Administrators for everyone, a Team Lead for the people in their line. */
export async function mayOrder(ctx: AppContext, employeeId: string): Promise<boolean> {
  if (can(ctx, "org.manage")) return true;
  if (employeeId === ctx.employee?.id && !can(ctx, "tasks.review")) return false;
  return (await lineIds(ctx)).includes(employeeId);
}

/** Has anyone's order to set: reviewers, and every Team Lead. */
export async function mayOrderSomeone(ctx: AppContext): Promise<boolean> {
  return can(ctx, "org.manage") || can(ctx, "tasks.review") || (await lineIds(ctx)).some((id) => id !== ctx.employee?.id);
}

/** Move a task or plan line to place `to` (1 = do first) in the person's order of work. */
export async function moveTask(ctx: AppContext, employeeId: string, key: string, to: number) {
  if (!(await mayOrder(ctx, employeeId))) throw new BusinessRuleError("Only the person's Team Lead or an administrator can change their order of work.");
  const today = zonedDateTime(isoDateInTz(new Date(), ctx.organization.timezone), 0, ctx.organization.timezone);
  return prisma.$transaction(async (tx) => {
    const person = await tx.employee.findFirst({ where: { id: employeeId, organizationId: ctx.organization.id }, select: { firstName: true } });
    const list = (await ordersFor(ctx.organization.id, [employeeId], tx)).get(employeeId) ?? [];
    const moved = list.find((t) => t.taskId === key);
    if (!person || !moved) throw new BusinessRuleError("This work is no longer open with that person. Reload the page.");
    await placeTask(tx, ctx.organization.id, key, [employeeId], to);
    await audit(tx, ctx, "task.reordered", moved.itemId ? "daily_plan_item" : "task", moved.itemId ?? key, { employeeId, place: to });
    // One notice a day is enough, however many times the list is rearranged.
    const member = await tx.organizationMembership.findFirst({ where: { organizationId: ctx.organization.id, employeeId, status: "ACTIVE" }, select: { userId: true } });
    if (member && member.userId !== ctx.user.id && !(await tx.notification.findFirst({ where: { userId: member.userId, type: "task.order", createdAt: { gte: today } }, select: { id: true } }))) {
      await notifyEmployees(tx, ctx.organization.id, [employeeId], { type: "task.order", title: "Your order of work was changed", body: `By ${ctx.user.name}. Do P1 first, then P2, P3 …`, link: "/app/timesheet?tab=plan" });
    }
    return { name: person.firstName, place: Math.min(to, list.length) };
  }, { timeout: 20_000 });
}
