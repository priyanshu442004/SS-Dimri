import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zOptionalText } from "@/lib/actions";
import { formatDateTime, isoDateInTz, dateOnly, todayDateOnly, zonedDateTime } from "@/lib/dates";
import { DECISIONS, decisionProblem, MIN_REASON, type Decision } from "@/lib/domain/task-escalation";
import { OPEN_STATUSES, type TaskStatus } from "@/lib/domain/task-workflow";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees, notifyRoles, notifyUsers } from "./notifications";
import { actsAsLeadFor, leadsOf, leadScopeIds } from "./office-rules";
import { placeTask } from "./task-order";
import { closeEscalations, loadTaskForCtx, localDateTimeToUtc } from "./tasks";

// Escalating a task (client, 21 Dec 2026): the person says why they can't do it; whoever gave the task decides —
// give it to someone else, add help, give more time, keep it with them (with the reason) or call it off. The
// person's Team Lead and the administrators can decide too, so nothing waits for someone on leave.

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
const INBOX = "/app/notifications?tab=requests";

export const escalateSchema = z.object({
  reason: z.string().trim().min(MIN_REASON, `Write the reason: at least ${MIN_REASON} characters.`).max(2000),
  suggestedEmployeeId: z.uuid().optional(),
});

export const decideEscalationSchema = z.object({
  decision: z.enum(DECISIONS, { message: "Choose what should happen" }),
  employeeId: z.uuid().optional(),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter date and time").optional(),
  note: zOptionalText(2000),
});

const include = {
  employee: { select: { id: true, firstName: true, lastName: true } },
  suggested: { select: { id: true, firstName: true, lastName: true } },
  sentTo: { select: { id: true, name: true } },
  decidedBy: { select: { name: true } },
  task: { select: { id: true, title: true, status: true, dueAt: true, isAsap: true, priority: true, client: { select: { tradeName: true } }, complianceEntry: { select: { dueDate: true } }, createdById: true } },
} satisfies Prisma.TaskEscalationInclude;
export type EscalationRow = Prisma.TaskEscalationGetPayload<{ include: typeof include }>;

const openTask = { status: { in: OPEN_STATUSES.filter((s) => s !== "PENDING_REVIEW") } } satisfies Prisma.TaskWhereInput;

/** Is the task this person's to do (assignee or maker) and still open, so it can be sent back? */
export function mayEscalate(ctx: AppContext, task: { status: string; makerEmployeeId: string | null; assignments: { employeeId: string }[] }) {
  const me = ctx.employee?.id;
  return !!me && !ctx.viewOnly && OPEN_STATUSES.includes(task.status as TaskStatus) && task.status !== "PENDING_REVIEW"
    && (task.makerEmployeeId === me || task.assignments.some((a) => a.employeeId === me));
}

export async function escalateTask(ctx: AppContext, taskId: string, v: z.infer<typeof escalateSchema>) {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task || !ctx.employee) throw new BusinessRuleError("Task not found.");
  const me = ctx.employee.id;
  if (!mayEscalate(ctx, task)) throw new BusinessRuleError(task.status === "PENDING_REVIEW" ? "The task is already sent for review." : "You can escalate only an open task that is given to you.");
  if (v.suggestedEmployeeId === me) throw new BusinessRuleError("Suggest someone else, or leave it empty.");
  if (v.suggestedEmployeeId && !(await prisma.employee.count({ where: { id: v.suggestedEmployeeId, organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } } }))) throw new BusinessRuleError("Choose an employee of the firm.");
  // It goes to whoever gave the task; when that was the ERP or the person themself, to their Team Lead.
  const giver = task.assignments.find((a) => a.employeeId === me)?.assignedById ?? task.createdById;
  const sentTo = giver && giver !== ctx.user.id
    ? await prisma.organizationMembership.findFirst({ where: { organizationId: ctx.organization.id, userId: giver, status: "ACTIVE", viewOnly: false }, select: { userId: true, user: { select: { name: true } } } })
    : null;
  const leads = (await leadsOf([me])).get(me) ?? [];
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${task.id}::uuid FOR UPDATE`;
    if (await tx.taskEscalation.count({ where: { taskId: task.id, employeeId: me, status: "PENDING" } })) throw new BusinessRuleError("You have already escalated this task. It is waiting for a decision.");
    const e = await tx.taskEscalation.create({ data: { organizationId: ctx.organization.id, taskId: task.id, employeeId: me, reason: v.reason, suggestedEmployeeId: v.suggestedEmployeeId, sentToUserId: sentTo?.userId } });
    await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "UPDATED", note: `Escalated: "I can't do this task" — ${v.reason}` } });
    await audit(tx, ctx, "task.escalated", "task", task.id, { escalationId: e.id });
    const note = { type: "task.escalated", title: `${nameOf(ctx.employee!)} can't do: ${task.title}`, body: `Reason: ${v.reason.slice(0, 300)}`, link: INBOX };
    if (sentTo) await notifyUsers(tx, ctx.organization.id, [sentTo.userId], note);
    else if (leads.length) await notifyEmployees(tx, ctx.organization.id, leads, note);
    else await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], note, ctx.user.id);
    return sentTo?.user.name ?? null;
  });
}

/** Taken back by the person: they do the task after all. */
export async function withdrawEscalation(ctx: AppContext, id: string) {
  const e = await prisma.taskEscalation.findFirst({ where: { id, organizationId: ctx.organization.id, employeeId: ctx.employee?.id ?? "00000000-0000-0000-0000-000000000000" }, include });
  if (!e) throw new BusinessRuleError("Request not found.");
  await prisma.$transaction(async (tx) => {
    const res = await tx.taskEscalation.updateMany({ where: { id, status: "PENDING" }, data: { status: "WITHDRAWN", decidedAt: new Date(), decidedById: ctx.user.id } });
    if (!res.count) throw new BusinessRuleError("It was already decided. Reload the page.");
    await tx.taskActivity.create({ data: { taskId: e.taskId, actorUserId: ctx.user.id, type: "UPDATED", note: "Escalation taken back" } });
    if (e.sentToUserId) await notifyUsers(tx, ctx.organization.id, [e.sentToUserId], { type: "task.escalation_decided", title: `${nameOf(e.employee)} will do it after all: ${e.task.title}`, link: `/app/tasks/${e.taskId}` });
  });
}

/** The giver of the task, the person's Team Lead or an administrator; never the person themself. */
export async function mayDecide(ctx: AppContext, e: { employeeId: string; sentToUserId: string | null }) {
  if (ctx.viewOnly || e.employeeId === ctx.employee?.id) return false;
  return e.sentToUserId === ctx.user.id || (await actsAsLeadFor(ctx, e.employeeId));
}

/** A task may be called off by those who may cancel tasks, or by whoever created it (never a statutory return). */
export const mayCallOff = (ctx: AppContext, task: { createdById: string | null; complianceEntry: unknown }) => can(ctx, "tasks.cancel") || (task.createdById === ctx.user.id && !task.complianceEntry);

/** The person's untouched to-do lines of the task today go away; a line already worked on stays with its time. */
async function dropPlanLines(tx: Prisma.TransactionClient, taskId: string, today: Date, employeeId?: string) {
  await tx.dailyPlanItem.deleteMany({ where: { taskId, startedAt: null, workedMinutes: 0, status: null, plan: { planDate: { gte: today }, eodSubmittedAt: null, ...(employeeId ? { employeeId } : {}) } } });
}

export async function decideEscalation(ctx: AppContext, id: string, v: z.infer<typeof decideEscalationSchema>): Promise<string> {
  const e = await prisma.taskEscalation.findFirst({ where: { id, organizationId: ctx.organization.id }, include });
  if (!e) throw new BusinessRuleError("Request not found.");
  if (!(await mayDecide(ctx, e))) throw new BusinessRuleError("Only the person who gave this task, their Team Lead or an administrator can decide.");
  const decision: Decision = v.decision;
  const now = new Date();
  const dueAt = v.dueAt ? localDateTimeToUtc(v.dueAt) : null;
  const tz = ctx.organization.timezone;
  const statutory = e.task.complianceEntry?.dueDate;
  const problem = decisionProblem({ decision, employeeId: v.employeeId, dueAt, note: v.note }, { raiserId: e.employeeId, now, latestDue: statutory ? zonedDateTime(statutory.toISOString().slice(0, 10), 24 * 60, tz) : null });
  if (problem) throw new BusinessRuleError(problem.message);
  if (decision === "CALLED_OFF" && !mayCallOff(ctx, e.task)) throw new BusinessRuleError("Only a manager can call off this task. Choose another decision.");
  const other = v.employeeId && (decision === "REASSIGNED" || decision === "HELP_ADDED")
    ? await prisma.employee.findFirst({ where: { id: v.employeeId, organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, select: { id: true, firstName: true, lastName: true } })
    : null;
  if ((decision === "REASSIGNED" || decision === "HELP_ADDED") && !other) throw new BusinessRuleError("Choose an employee of the firm.");
  const raiser = nameOf(e.employee);
  const today = todayDateOnly(tz);
  const by = ctx.user.name;

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.taskEscalation.updateMany({ where: { id, status: "PENDING" }, data: { status: decision, decisionNote: v.note, decidedById: ctx.user.id, decidedAt: now } });
    if (claimed.count !== 1) throw new BusinessRuleError("This was already decided. Reload the page.");
    const task = await tx.task.findUniqueOrThrow({ where: { id: e.taskId }, select: { id: true, title: true, status: true, makerEmployeeId: true, assignments: { where: { removedAt: null }, select: { employeeId: true } } } });
    if (!OPEN_STATUSES.includes(task.status as TaskStatus) || task.status === "PENDING_REVIEW") throw new BusinessRuleError("The task is no longer open, so there is nothing to decide.");
    const history = (note: string) => tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "UPDATED", note: v.note ? `${note} — ${v.note}` : note } });
    const tell = (title: string) => notifyEmployees(tx, ctx.organization.id, [e.employeeId], { type: "task.escalation_decided", title, body: v.note ? `${by}: ${v.note}` : `Decided by ${by}.`, link: `/app/tasks/${task.id}` });
    const add = async (employeeId: string) => {
      await tx.taskAssignment.upsert({
        where: { taskId_employeeId: { taskId: task.id, employeeId } },
        update: { removedAt: null, assignedAt: now, assignedById: ctx.user.id, sequence: null },
        create: { taskId: task.id, employeeId, assignedById: ctx.user.id },
      });
      await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "ASSIGNED", toValue: employeeId } });
      await placeTask(tx, ctx.organization.id, task.id, [employeeId]);
    };
    await audit(tx, ctx, "task.escalation_decided", "task", task.id, { escalationId: id, decision });

    if (decision === "REASSIGNED") {
      const alone = task.assignments.every((a) => a.employeeId === e.employeeId || a.employeeId === other!.id);
      await tx.taskAssignment.updateMany({ where: { taskId: task.id, employeeId: e.employeeId, removedAt: null }, data: { removedAt: now, sequence: null } });
      await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "UNASSIGNED", fromValue: e.employeeId } });
      await add(other!.id);
      // The new person starts afresh; when others are on the task too, their progress stays.
      const restart = alone && task.status !== "ASSIGNED";
      await tx.task.update({
        where: { id: task.id },
        data: { ...(task.makerEmployeeId === e.employeeId || !task.makerEmployeeId ? { makerEmployeeId: other!.id, makerStatus: "NOT_STARTED" as const } : {}), ...(restart ? { status: "ASSIGNED" as const } : {}) },
      });
      if (restart) await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "STATUS_CHANGED", fromValue: task.status, toValue: "ASSIGNED", note: `Starts again with ${nameOf(other!)}` } });
      await dropPlanLines(tx, task.id, today, e.employeeId);
      await history(`Given to ${nameOf(other!)} instead of ${raiser}`);
      await notifyEmployees(tx, ctx.organization.id, [other!.id], { type: "task.assigned", title: `New task: ${task.title}`, body: `Given to you by ${by}, in place of ${raiser}.`, link: `/app/tasks/${task.id}` });
      await tell(`Taken off you: ${task.title}`);
      return `Given to ${nameOf(other!)}. Both were told.`;
    }
    if (decision === "HELP_ADDED") {
      if (task.assignments.some((a) => a.employeeId === other!.id)) throw new BusinessRuleError(`${nameOf(other!)} is already on this task.`);
      await add(other!.id);
      if (!task.makerEmployeeId) await tx.task.update({ where: { id: task.id }, data: { makerEmployeeId: e.employeeId } });
      await history(`${nameOf(other!)} helps ${raiser}`);
      await notifyEmployees(tx, ctx.organization.id, [other!.id], { type: "task.assigned", title: `New task: ${task.title}`, body: `Help ${raiser} with it (from ${by}).`, link: `/app/tasks/${task.id}` });
      await tell(`${nameOf(other!)} will help you: ${task.title}`);
      return `${nameOf(other!)} was added to help ${raiser}. Both were told.`;
    }
    if (decision === "MORE_TIME") {
      // The overdue notice may go out again for the new date.
      await tx.task.update({ where: { id: task.id }, data: { dueAt: dueAt!, overdueNotifiedAt: null } });
      await tx.dailyPlanItem.updateMany({ where: { taskId: task.id, plan: { planDate: { gte: today }, eodSubmittedAt: null } }, data: { expectedBy: dateOnly(isoDateInTz(dueAt!, tz)) } });
      await history(`New due date: ${formatDateTime(dueAt, tz)}`);
      await tell(`More time, till ${formatDateTime(dueAt, tz)}: ${task.title}`);
      return `New due date saved. ${raiser} was told.`;
    }
    if (decision === "CALLED_OFF") {
      await tx.task.update({ where: { id: task.id }, data: { status: "CANCELLED" } });
      await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "STATUS_CHANGED", fromValue: task.status, toValue: "CANCELLED", note: v.note ?? "Called off after an escalation" } });
      await closeEscalations(tx, task.id, "The task was called off");
      await dropPlanLines(tx, task.id, today);
      await notifyEmployees(tx, ctx.organization.id, task.assignments.map((a) => a.employeeId).filter((x) => x !== e.employeeId), { type: "task.escalation_decided", title: `Task called off: ${task.title}`, body: v.note ?? undefined, link: `/app/tasks/${task.id}` });
      await tell(`Task called off: ${task.title}`);
      return "The task was called off. Everyone on it was told.";
    }
    await history(`Stays with ${raiser}`);
    await tell(`The task stays with you: ${task.title}`);
    return `The task stays with ${raiser}, who was told why.`;
  }, { timeout: 20_000 });
}

// ---------------------------------------------------------------- lists

/** Escalations waiting for this member: tasks they gave, and those of the people reporting to them (administrators: all). */
async function waitingWhere(ctx: AppContext): Promise<Prisma.TaskEscalationWhereInput> {
  const scope = await leadScopeIds(ctx);
  return {
    organizationId: ctx.organization.id, status: "PENDING", task: openTask,
    AND: [scope === "ALL" ? {} : { OR: [{ sentToUserId: ctx.user.id }, { employeeId: { in: scope } }] }, ctx.employee ? { employeeId: { not: ctx.employee.id } } : {}],
  };
}

export async function escalationsToDecide(ctx: AppContext): Promise<EscalationRow[]> {
  return prisma.taskEscalation.findMany({ where: await waitingWhere(ctx), orderBy: { createdAt: "asc" }, take: 100, include });
}

export async function escalationsWaitingCount(ctx: AppContext): Promise<number> {
  return prisma.taskEscalation.count({ where: await waitingWhere(ctx) });
}

/** Requests about one task, newest first (its page). */
export function escalationsOfTask(taskId: string): Promise<EscalationRow[]> {
  return prisma.taskEscalation.findMany({ where: { taskId }, orderBy: { createdAt: "desc" }, take: 20, include });
}

export function myEscalations(employeeId: string, since: Date): Promise<EscalationRow[]> {
  return prisma.taskEscalation.findMany({ where: { employeeId, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 40, include });
}

/** Which of these tasks have a request waiting (the "Escalated" badge in lists). */
export async function escalatedTaskIds(keys: string[]): Promise<Set<string>> {
  // The order of work also holds plan lines that are no task (`l:<line id>`, task-order.ts): they cannot be escalated.
  const taskIds = keys.filter((k) => !k.startsWith("l:"));
  if (!taskIds.length) return new Set();
  return new Set((await prisma.taskEscalation.findMany({ where: { taskId: { in: taskIds }, status: "PENDING" }, select: { taskId: true } })).map((e) => e.taskId));
}
