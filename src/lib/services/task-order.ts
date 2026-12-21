import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { isoDateInTz, zonedDateTime } from "@/lib/dates";
import { inOrder, placeIn, type OrderItem } from "@/lib/domain/task-order";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { lineIds } from "@/lib/hierarchy";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";

// Order of work per person, P1, P2, P3 … (client, 21 Dec 2026; rules in lib/domain/task-order.ts).

type Db = Prisma.TransactionClient;

/** Work with a place: open and still with the person. Compliance tasks come by the hundred with their own due
 * dates, so they get a number only when a lead places one by hand. */
const numbered = (employeeIds: readonly string[]) => ({
  employeeId: { in: [...employeeIds] },
  removedAt: null,
  task: { status: { in: OPEN_STATUSES.filter((s) => s !== "PENDING_REVIEW") } },
  OR: [{ task: { complianceEntry: null } }, { sequence: { not: null } }],
}) satisfies Prisma.TaskAssignmentWhereInput;

const select = {
  id: true, employeeId: true, sequence: true, assignedAt: true,
  task: { select: { id: true, title: true, isAsap: true, priority: true, dueAt: true, status: true, client: { select: { tradeName: true } } } },
} satisfies Prisma.TaskAssignmentSelect;

export type OrderedTask = OrderItem & { assignmentId: string; employeeId: string; title: string; status: string; client: string | null };

/** The open tasks of each person in their order of work. */
export async function ordersFor(organizationId: string, employeeIds: readonly string[], db: Db = prisma): Promise<Map<string, OrderedTask[]>> {
  if (!employeeIds.length) return new Map();
  const rows = await db.taskAssignment.findMany({ where: { AND: [numbered(employeeIds), { task: { organizationId } }] }, select });
  const by = new Map<string, OrderedTask[]>();
  for (const r of rows) {
    const t: OrderedTask = { assignmentId: r.id, employeeId: r.employeeId, sequence: r.sequence, assignedAt: r.assignedAt, taskId: r.task.id, title: r.task.title, isAsap: r.task.isAsap, priority: r.task.priority, dueAt: r.task.dueAt, status: r.task.status, client: r.task.client?.tradeName ?? null };
    by.set(r.employeeId, [...(by.get(r.employeeId) ?? []), t]);
  }
  return new Map([...by].map(([id, list]) => [id, inOrder(list)]));
}

/** P number of every open task of these people, keyed `employeeId|taskId`. */
export async function taskRanks(organizationId: string, employeeIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [id, list] of await ordersFor(organizationId, [...new Set(employeeIds)])) list.forEach((t, i) => out.set(`${id}|${t.taskId}`, i + 1));
  return out;
}

/**
 * Give a task its place in the order of each person just put on it (at = null: by its priority), and keep
 * everyone's places 1…n. The people are locked, so two leads giving work at once do not mix the order up.
 */
export async function placeTask(tx: Db, organizationId: string, taskId: string, employeeIds: readonly string[], at: number | null = null) {
  if (!employeeIds.length) return;
  const ids = [...new Set(employeeIds)].sort();
  await tx.$queryRaw`SELECT id FROM employees WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
  const orders = await ordersFor(organizationId, ids, tx);
  const assignmentIds: string[] = [];
  const places: number[] = [];
  for (const list of orders.values()) {
    const next = placeIn(list, taskId, at);
    const by = new Map(list.map((t) => [t.taskId, t]));
    next.forEach((id, i) => {
      const t = by.get(id)!;
      if (t.sequence === i + 1) return;
      assignmentIds.push(t.assignmentId);
      places.push(i + 1);
    });
  }
  if (assignmentIds.length) {
    await tx.$executeRaw`UPDATE task_assignments a SET sequence = v.place FROM (SELECT unnest(${assignmentIds}::uuid[]) AS id, unnest(${places}::int[]) AS place) v WHERE a.id = v.id`;
  }
}

/** May this member set the order of work of the person? Administrators for everyone, a lead for their line (and themselves). */
export async function mayOrder(ctx: AppContext, employeeId: string): Promise<boolean> {
  if (can(ctx, "org.manage")) return true;
  return can(ctx, "tasks.review") && (await lineIds(ctx)).includes(employeeId);
}

/** Move a task to place `to` (1 = do first) in the person's order of work. */
export async function moveTask(ctx: AppContext, employeeId: string, taskId: string, to: number) {
  if (!(await mayOrder(ctx, employeeId))) throw new BusinessRuleError("Only the person's Team Lead or an administrator can change their order of work.");
  const today = zonedDateTime(isoDateInTz(new Date(), ctx.organization.timezone), 0, ctx.organization.timezone);
  return prisma.$transaction(async (tx) => {
    // Also a compliance task, which has no number until a lead places it.
    const a = await tx.taskAssignment.findFirst({
      where: { taskId, employeeId, removedAt: null, task: { organizationId: ctx.organization.id, status: { in: OPEN_STATUSES.filter((s) => s !== "PENDING_REVIEW") } } },
      select: { id: true, sequence: true, employee: { select: { firstName: true } }, task: { select: { title: true, complianceEntry: { select: { id: true } } } } },
    });
    if (!a) throw new BusinessRuleError("This task is no longer open with that person. Reload the page.");
    if (a.sequence === null && a.task.complianceEntry) await tx.taskAssignment.update({ where: { id: a.id }, data: { sequence: 1_000_000 } });
    await placeTask(tx, ctx.organization.id, taskId, [employeeId], to);
    await audit(tx, ctx, "task.reordered", "task", taskId, { employeeId, place: to });
    // One notice a day is enough, however many times the list is rearranged.
    const member = await tx.organizationMembership.findFirst({ where: { organizationId: ctx.organization.id, employeeId, status: "ACTIVE" }, select: { userId: true } });
    if (member && member.userId !== ctx.user.id && !(await tx.notification.findFirst({ where: { userId: member.userId, type: "task.order", createdAt: { gte: today } }, select: { id: true } }))) {
      await notifyEmployees(tx, ctx.organization.id, [employeeId], { type: "task.order", title: "Your order of work was changed", body: `By ${ctx.user.name}. Do P1 first, then P2, P3 …`, link: "/app/tasks" });
    }
    return a.employee.firstName;
  }, { timeout: 15_000 });
}
