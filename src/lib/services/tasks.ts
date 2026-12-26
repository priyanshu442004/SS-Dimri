import "server-only";
import { inLine, seesFirm } from "@/lib/hierarchy";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zCheckbox, zOptionalText } from "@/lib/actions";
import { can } from "@/lib/permissions";
import { availableActions, CANCEL_REASONS, canPerform, nextStatus, OPEN_STATUSES, type CancelReason, type TaskAction, type TaskStatus } from "@/lib/domain/task-workflow";
import { filedStage, referenceLabel, referenceProblem } from "@/lib/domain/tracker-registers";
import { firstApprover } from "@/lib/domain/request-routing";
import { routeGraph } from "./request-routing";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { hasFile, storeUpload } from "./files";
import { notifyClientUsers, notifyEmployees, notifyRoles, notifyUsers } from "./notifications";
import { NoticeBatch } from "./notice-batch";
import { deliverComplianceNotices } from "./compliance";
import { clientScope } from "./clients";
import { getPolicy } from "./office-rules";
import { TIMER_WORK, taskWorkSegments } from "@/lib/domain/task-time";
import { trackerStatus } from "@/lib/domain/trackers";
import { workflowFor } from "@/lib/domain/compliance-workflows";
import { dateOnly, formatDate, todayDateOnly } from "@/lib/dates";
import { placeTask } from "./task-order";

/** Tasks the caller may see. Team members see tasks they created, or where they are assignee, maker or checker. */
/**
 * Compliance tasks of a client the person is on the team of today (client, 18 Dec 2026, S.No. 196): a return is the
 * work of everyone allocated to that client, so any of them sees it and can finish it.
 */
export function clientTeamTasks(employeeId: string, today: Date): Prisma.TaskWhereInput {
  return {
    complianceEntry: { isNot: null },
    client: { teamAllocations: { some: { employeeId, status: "ACTIVE", startDate: { lte: today }, OR: [{ endDate: null }, { endDate: { gte: today } }] } } },
  };
}

/**
 * Today's plan lines of a task, for everyone who has it: done for all as soon as one person finishes the work, open
 * again for all when it is sent back. An EOD report already filed, and a line whose timer is running, stay as they are.
 */
export async function markPlanLines(tx: Prisma.TransactionClient, taskId: string, today: Date, done: boolean) {
  await tx.dailyPlanItem.updateMany({
    where: { taskId, startedAt: null, plan: { planDate: { gte: today }, eodSubmittedAt: null }, ...(done ? { OR: [{ status: null }, { status: { not: "DONE" } }] } : { status: "DONE" }) },
    data: { status: done ? "DONE" : null, reason: null, pendingWith: null },
  });
}

export function taskScope(ctx: AppContext): Prisma.TaskWhereInput {
  // Hierarchy (tracker S.No. 97): the firm for owners / administrators, a lead's own line, else one's own.
  if (seesFirm(ctx, "tasks.view_all")) return { organizationId: ctx.organization.id };
  const me = ctx.employee?.id ?? "00000000-0000-0000-0000-000000000000";
  const line = can(ctx, "tasks.view_all") ? inLine(ctx) : null;
  return {
    organizationId: ctx.organization.id,
    OR: [
      { assignments: { some: { employeeId: me, removedAt: null } } }, { makerEmployeeId: me }, { checkerEmployeeId: me }, { reviewerEmployeeId: me }, { createdById: ctx.user.id },
      { assignments: { some: { assignedById: ctx.user.id } } },
      clientTeamTasks(me, todayDateOnly(ctx.organization.timezone)),
      // A line member's task, when its client is one the lead sees (or it has no client) — 12 Dec 2026: an
      // automatic compliance task for an unallocated client, sent to the rule's fallback person, stays out.
      ...(line ? [{ AND: [{ OR: [{ assignments: { some: { removedAt: null, employee: line } } }, { maker: line }, { checker: line }] }, { OR: [{ clientId: null }, { client: clientScope(ctx) }] }] }] : []),
    ],
  };
}

/**
 * "Awaiting my review" — the list, its tab and the dashboard tile all count this (client, 26 Dec 2026: the
 * dashboard said 10, the list 249). The tasks the person checks; and, for a lead, the ones with no checker in
 * their view. Never the person's own work: it goes to another reviewer, unless they were named its checker.
 */
export function awaitingReviewWhere(ctx: AppContext): Prisma.TaskWhereInput {
  const me = ctx.employee?.id ?? "00000000-0000-0000-0000-000000000000";
  const othersWork: Prisma.TaskWhereInput = { OR: [{ makerEmployeeId: null }, { makerEmployeeId: { not: me } }] };
  return {
    AND: [taskScope(ctx), {
      status: "PENDING_REVIEW",
      OR: [{ checkerEmployeeId: me }, { AND: [{ reviewerEmployeeId: me }, othersWork] }, ...(can(ctx, "tasks.review") ? [{ AND: [{ checkerEmployeeId: null }, othersWork] }] : [])],
    }],
  };
}

/** Open tasks nobody has: the client has no team yet (client, 26 Dec 2026). They wait for an allocation. */
export function notAllocatedWhere(ctx: AppContext): Prisma.TaskWhereInput {
  const hide = ctx.hiddenClientIds ?? [];
  return {
    organizationId: ctx.organization.id, status: { in: OPEN_STATUSES }, makerEmployeeId: null, assignments: { none: { removedAt: null } }, complianceEntry: { isNot: null },
    ...(hide.length ? { clientId: { notIn: hide } } : {}),
  };
}

/** Gives waiting tasks to one person: an administrator to anyone, a team lead to someone of their own line. */
export async function giveWaitingTasks(ctx: AppContext, taskIds: string[], employeeId: string): Promise<{ given: number; name: string }> {
  if (!can(ctx, "tasks.review")) throw new BusinessRuleError("Only a team lead or an administrator gives out these tasks.");
  const person = await prisma.employee.findFirst({
    where: { id: employeeId, organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" }, ...(seesFirm(ctx, "tasks.view_all") ? {} : { AND: [inLine(ctx)] }) },
    select: { id: true, firstName: true, lastName: true },
  });
  if (!person) throw new BusinessRuleError("Choose someone of your own team.");
  const name = `${person.firstName} ${person.lastName ?? ""}`.trim();
  const tasks = await prisma.task.findMany({ where: { AND: [notAllocatedWhere(ctx), { id: { in: taskIds } }] }, select: { id: true, status: true } });
  if (!tasks.length) throw new BusinessRuleError("Tick the tasks first. Tasks already given to someone are left out.");
  const checker = ctx.employee && ctx.employee.id !== person.id ? ctx.employee.id : null;
  const ids = tasks.map((t) => t.id);
  await prisma.$transaction(async (tx) => {
    await tx.task.updateMany({ where: { id: { in: ids } }, data: { makerEmployeeId: person.id, status: "ASSIGNED" } });
    await tx.task.updateMany({ where: { id: { in: ids }, checkerEmployeeId: null }, data: { checkerEmployeeId: checker } });
    for (const id of ids) {
      await tx.taskAssignment.upsert({ where: { taskId_employeeId: { taskId: id, employeeId: person.id } }, update: { removedAt: null, assignedAt: new Date(), assignedById: ctx.user.id, sequence: null }, create: { taskId: id, employeeId: person.id, assignedById: ctx.user.id } });
    }
    await tx.taskActivity.createMany({ data: ids.map((id) => ({ taskId: id, actorUserId: ctx.user.id, type: "ASSIGNED" as const, toValue: person.id })) });
    await tx.complianceEntry.updateMany({ where: { taskId: { in: ids } }, data: { responsibleEmployeeId: person.id, unallocated: false } });
    await notifyEmployees(tx, ctx.organization.id, [person.id], { type: "task.assigned", title: ids.length === 1 ? "New task given to you" : `${ids.length} new tasks given to you`, link: ids.length === 1 ? `/app/tasks/${ids[0]}` : "/app/tasks?scope=mine" });
  }, { timeout: 60_000 });
  return { given: ids.length, name };
}

/** Tasks the person gave to others: created by them, or where they deputed someone (tracker, 17 Nov 2026). */
export function assignedByMe(ctx: AppContext): Prisma.TaskWhereInput {
  return { OR: [{ createdById: ctx.user.id }, { assignments: { some: { assignedById: ctx.user.id } } }] };
}

export const MAX_REMINDERS = 10;
const zDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter date and time");
/** <input type="datetime-local"> value interpreted in the firm's timezone (IST, fixed +05:30). */
export function localDateTimeToUtc(v: string) {
  return new Date(`${v}:00+05:30`);
}

export const taskSchema = z.object({
  /** May be left blank when a voice note says it all. */
  title: zOptionalText(200),
  description: zOptionalText(5000),
  clientId: z.uuid().optional(),
  /** The same task for several clients: one task per client (tracker, 14 Nov 2026). */
  "clientIds[]": z.array(z.uuid()).max(100, "At most 100 clients at a time").default([]),
  clientServiceId: z.uuid().optional(),
  priority: z.enum(["HIGH", "MEDIUM", "LOW"]),
  isAsap: zCheckbox.optional(),
  startAt: zDateTime.optional(),
  dueAt: zDateTime.optional(),
  "assigneeIds[]": z.array(z.uuid()).default([]),
  makerEmployeeId: z.uuid().optional(),
  checkerEmployeeId: z.uuid().optional(),
  writingForRemark: zOptionalText(2000),
  writingFromRemark: zOptionalText(2000),
  "remindAt[]": z.array(zDateTime).max(MAX_REMINDERS, `At most ${MAX_REMINDERS} reminders`).default([]),
  clientVisible: zCheckbox.optional(),
});

async function assertEmployees(organizationId: string, ids: (string | undefined)[]) {
  const list = [...new Set(ids.filter(Boolean) as string[])];
  const n = await prisma.employee.count({ where: { id: { in: list }, organizationId, approvalStatus: "APPROVED" } });
  if (n !== list.length) throw new BusinessRuleError("Select approved employees of your organization.");
}

/** `at`: the place in the order of work of the people it is given to (1 = do first); null = by its priority. Only leads choose it. */
export async function createTask(ctx: AppContext, v: z.infer<typeof taskSchema>, fd: FormData, at: number | null = null) {
  const voiceNotes = fd.getAll("voiceNotes").filter(hasFile);
  if (!v.title && !voiceNotes.length) throw new BusinessRuleError("Give the task a title, or record a voice note.");
  const title = v.title ?? `Voice note task · ${new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" })}`;
  const reminderTimes = [...new Set(v["remindAt[]"])].map(localDateTimeToUtc);
  if (reminderTimes.some((at) => at < new Date())) throw new BusinessRuleError("Reminders must be in the future.");
  await assertEmployees(ctx.organization.id, [...v["assigneeIds[]"], v.makerEmployeeId, v.checkerEmployeeId]);
  if (v.clientId && !(await prisma.client.findFirst({ where: { id: v.clientId, organizationId: ctx.organization.id }, select: { id: true } }))) {
    throw new BusinessRuleError("Client not found.");
  }
  const startAt = v.startAt ? localDateTimeToUtc(v.startAt) : null;
  const dueAt = v.dueAt ? localDateTimeToUtc(v.dueAt) : null;
  // Start cannot be in the past; the 2-minute allowance covers the minute rounding of the input and the round trip.
  if (startAt && startAt.getTime() < Date.now() - 2 * 60_000) throw new BusinessRuleError("The start date and time cannot be earlier than now.");
  if (startAt && dueAt && dueAt < startAt) throw new BusinessRuleError("The due date must be after the start date.");
  const assignees = v["assigneeIds[]"];
  const maker = v.makerEmployeeId ?? (assignees.length === 1 ? assignees[0] : undefined);

  const task = await prisma.$transaction(async (tx) => {
    const t = await tx.task.create({
      data: {
        organizationId: ctx.organization.id,
        title,
        description: v.description,
        clientId: v.clientId,
        clientServiceId: v.clientServiceId,
        priority: v.priority,
        isAsap: !!v.isAsap,
        // Sharing with a client stays a review-level decision.
        clientVisible: !!v.clientVisible && !!v.clientId && can(ctx, "tasks.review"),
        startAt,
        dueAt,
        status: assignees.length ? "ASSIGNED" : "PENDING",
        makerEmployeeId: maker,
        checkerEmployeeId: v.checkerEmployeeId,
        writingForRemark: v.writingForRemark,
        writingFromEmployeeId: ctx.employee?.id,
        writingFromRemark: v.writingFromRemark,
        createdById: ctx.user.id,
        assignments: { create: assignees.map((employeeId) => ({ employeeId, assignedById: ctx.user.id })) },
        activities: { create: { actorUserId: ctx.user.id, type: "CREATED", toValue: assignees.length ? "ASSIGNED" : "PENDING" } },
        reminders: reminderTimes.length ? { create: reminderTimes.map((remindAt) => ({ remindAt, createdById: ctx.user.id })) } : undefined,
      },
    });
    await placeTask(tx, ctx.organization.id, t.id, assignees, can(ctx, "tasks.review") ? at : null);
    await notifyEmployees(tx, ctx.organization.id, assignees, {
      type: "task.assigned",
      title: `New task: ${t.title}`,
      body: dueAt ? `Due ${dueAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` : undefined,
      link: `/app/tasks/${t.id}`,
    });
    return t;
  }, { timeout: 20_000 });

  for (const f of fd.getAll("attachments")) {
    if (hasFile(f)) await addAttachment(ctx, task.id, f);
  }
  for (const f of voiceNotes) await addAttachment(ctx, task.id, f);
  return task;
}

// ------------------------------------------------------------- correcting a task

/**
 * Wrong details while assigning (tracker, 14 Nov 2026): whoever created the task (and an
 * administrator) can correct it until the work is started. After that the details stay as the team
 * member saw them; remarks and the history carry any later change.
 */
export function mayEditTask(ctx: AppContext, task: { createdById: string | null; status: string; makerStatus: string; assignments?: { assignedById?: string | null }[] }) {
  // Whoever assigned the task (its creator, or the person who deputed someone on it) and administrators.
  const assigner = task.createdById === ctx.user.id || !!task.assignments?.some((a) => a.assignedById === ctx.user.id);
  return (assigner || can(ctx, "org.manage")) && (task.status === "PENDING" || task.status === "ASSIGNED") && task.makerStatus === "NOT_STARTED";
}

export const taskEditSchema = taskSchema.pick({ title: true, description: true, clientId: true, priority: true, isAsap: true, startAt: true, dueAt: true, writingForRemark: true, writingFromRemark: true });

export async function editTask(ctx: AppContext, taskId: string, v: z.infer<typeof taskEditSchema>) {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task) throw new BusinessRuleError("Task not found.");
  if (!mayEditTask(ctx, task)) throw new BusinessRuleError("This task can no longer be edited: the work has started. Add a remark instead.");
  if (!v.title) throw new BusinessRuleError("Give the task a title.");
  if (v.clientId && v.clientId !== task.clientId && !(await prisma.client.findFirst({ where: { id: v.clientId, organizationId: ctx.organization.id }, select: { id: true } }))) {
    throw new BusinessRuleError("Client not found.");
  }
  const startAt = v.startAt ? localDateTimeToUtc(v.startAt) : null;
  const dueAt = v.dueAt ? localDateTimeToUtc(v.dueAt) : null;
  if (startAt && dueAt && dueAt < startAt) throw new BusinessRuleError("The due date must be after the start date.");
  const changed: string[] = [];
  if (v.title !== task.title) changed.push("title");
  if ((v.description ?? null) !== task.description) changed.push("details");
  if ((v.clientId ?? null) !== task.clientId) changed.push("client");
  if (v.priority !== task.priority || !!v.isAsap !== task.isAsap) changed.push("priority");
  if (startAt?.getTime() !== task.startAt?.getTime() || dueAt?.getTime() !== task.dueAt?.getTime()) changed.push("timeline");
  if ((v.writingForRemark ?? null) !== task.writingForRemark || (v.writingFromRemark ?? null) !== task.writingFromRemark) changed.push("remarks");
  if (!changed.length) return 0;
  await prisma.$transaction(async (tx) => {
    const res = await tx.task.updateMany({
      where: { id: task.id, status: { in: ["PENDING", "ASSIGNED"] }, makerStatus: "NOT_STARTED" },
      data: {
        title: v.title, description: v.description ?? null, priority: v.priority, isAsap: !!v.isAsap, startAt, dueAt,
        writingForRemark: v.writingForRemark ?? null, writingFromRemark: v.writingFromRemark ?? null,
        ...(v.clientId !== task.clientId ? { clientId: v.clientId ?? null, clientServiceId: null, clientVisible: v.clientId ? task.clientVisible : false } : {}),
      },
    });
    if (res.count !== 1) throw new BusinessRuleError("The work on this task has just started, so it can no longer be edited.");
    await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "UPDATED", note: `Details corrected: ${changed.join(", ")}` } });
    await notifyEmployees(tx, ctx.organization.id, task.assignments.map((a) => a.employeeId), {
      type: "task.updated", title: `Task details changed: ${v.title}`, body: `Changed: ${changed.join(", ")}`, link: `/app/tasks/${task.id}`,
    });
  });
  return changed.length;
}

export async function loadTaskForCtx(ctx: AppContext, taskId: string) {
  const [task, team] = await Promise.all([
    prisma.task.findFirst({
      where: { AND: [taskScope(ctx), { id: taskId }] },
      include: { assignments: { where: { removedAt: null }, select: { employeeId: true, assignedById: true } } },
    }),
    ctx.employee ? prisma.task.count({ where: { AND: [{ id: taskId, organizationId: ctx.organization.id }, clientTeamTasks(ctx.employee.id, todayDateOnly(ctx.organization.timezone))] } }) : 0,
  ]);
  return task && { ...task, onClientTeam: team > 0 };
}

function actorFor(ctx: AppContext, task: { assignments: { employeeId: string }[]; onClientTeam: boolean }) {
  return { role: ctx.role, member: ctx, employeeId: ctx.employee?.id ?? null, isAssignee: task.onClientTeam || task.assignments.some((a) => a.employeeId === ctx.employee?.id) };
}

export async function taskActionsFor(ctx: AppContext, task: NonNullable<Awaited<ReturnType<typeof loadTaskForCtx>>>) {
  return availableActions(task.status as TaskStatus, actorFor(ctx, task), task);
}

/** Next line number of a person's timesheet day; several tasks finished at once wait for each other here. */
export async function nextSerial(tx: Prisma.TransactionClient, employeeId: string, day: Date) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`timesheet-serial:${employeeId}`}, 0))`;
  return (await tx.timesheetEntry.count({ where: { employeeId, workDate: day } })) + 1;
}

/** What an action may carry besides the remark: the filing number and day (approve), the reason (cancel). */
export type ActionExtra = { reference?: string; filedOn?: string; cancelReason?: string };

/** The number a compliance task still needs before it can count as filed: { label } or null. */
export async function missingReference(taskId: string): Promise<{ label: string } | null> {
  const e = await prisma.complianceEntry.findFirst({ where: { taskId }, select: { filingReference: true, item: { select: { code: true } } } });
  const label = e && !e.filingReference ? referenceLabel(e.item?.code) : null;
  return label ? { label } : null;
}

/** Checks the number and day typed for a filing. */
function checkedReference(label: string, x: ActionExtra | undefined, today: Date): { filingReference: string; filedOn: Date } {
  const wrong = referenceProblem(label, x?.reference);
  if (wrong) throw new BusinessRuleError(x?.reference?.trim() ? wrong : `Enter the ${label} first: without it the return cannot be marked Filed or approved.`);
  const day = x?.filedOn ? dateOnly(x.filedOn) : today;
  if (Number.isNaN(day.getTime())) throw new BusinessRuleError("Enter the date of filing.");
  if (day > today) throw new BusinessRuleError("The filing date cannot be in the future.");
  return { filingReference: x!.reference!.trim().slice(0, 100), filedOn: day };
}

/**
 * Returns the minutes added to the person's timesheet when they send the task for review
 * (time from each "Start / resume work" to the next status change), else 0.
 */
export async function performTaskAction(ctx: AppContext, taskId: string, action: TaskAction, comment?: string, extra?: ActionExtra): Promise<number> {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task) throw new BusinessRuleError("Task not found.");
  const to = nextStatus(task.status as TaskStatus, action);
  if (!to) throw new BusinessRuleError("That change is not possible from the task's current status.");
  if (!canPerform(actorFor(ctx, task), task, action)) throw new BusinessRuleError("You are not allowed to do this on this task.");
  if (action === "request_changes" && !comment) throw new BusinessRuleError("Explain what needs to change.");
  // Nobody's work cannot be reviewed (client, 26 Dec 2026: an Unassigned 3B stood in the review list).
  if (action === "submit" && !task.makerEmployeeId && !task.assignments.length) throw new BusinessRuleError("This task is not allocated to anyone yet. Give it to someone first, then it can be sent for review.");
  const reason = action === "cancel" ? extra?.cancelReason : undefined;
  if (action === "cancel" && !(reason && Object.hasOwn(CANCEL_REASONS, reason) && reason !== "REMOVED")) throw new BusinessRuleError("Choose why the task is cancelled.");
  if (reason === "OTHER" && !comment) throw new BusinessRuleError("Write the reason in the comment.");
  const why = reason ? `${CANCEL_REASONS[reason as CancelReason]}${comment ? `: ${comment}` : ""}` : null;
  // Approving files the return: not without its ARN / Ack. / Token / SRN.
  const lacks = action === "approve" ? await missingReference(task.id) : null;
  const filing = lacks ? checkedReference(lacks.label, extra, todayDateOnly(ctx.organization.timezone)) : null;
  // Sent with no checker: the maker's own senior checks it (never the maker); with none, the administrators.
  const maker = task.makerEmployeeId ?? task.assignments[0]?.employeeId ?? null;
  const senior = action === "submit" && maker && !task.checkerEmployeeId && (!task.reviewerEmployeeId || task.reviewerEmployeeId === maker) ? firstApprover(await routeGraph(ctx.organization.id), maker, task.clientId) : null;

  const office = action === "submit" && ctx.employee ? (await getPolicy(ctx.organization.id)).row : null;
  return prisma.$transaction(async (tx) => {
    const data: Prisma.TaskUpdateManyMutationInput = { status: to };
    const now = new Date();
    let logged = 0;
    if (action === "start") Object.assign(data, { makerStatus: "IN_PROGRESS", makerUpdatedAt: now });
    if (action === "submit") Object.assign(data, { makerStatus: "SUBMITTED", makerUpdatedAt: now, checkerStatus: "IN_REVIEW", checkerUpdatedAt: now });
    if (action === "approve") Object.assign(data, { checkerStatus: "APPROVED", checkerUpdatedAt: now, completedAt: now });
    if (action === "request_changes") Object.assign(data, { checkerStatus: "CHANGES_REQUESTED", checkerUpdatedAt: now, makerStatus: "IN_PROGRESS" });
    if (action === "reopen") Object.assign(data, { completedAt: null, cancelReason: null });
    if (action === "cancel") Object.assign(data, { cancelReason: reason });
    if (senior && senior !== maker) Object.assign(data, { checkerEmployeeId: senior });
    const res = await tx.task.updateMany({ where: { id: task.id, status: task.status }, data });
    if (res.count !== 1) throw new BusinessRuleError("The task was updated by someone else. Refresh and try again.");
    if (action === "submit" || action === "approve") await markPlanLines(tx, task.id, todayDateOnly(ctx.organization.timezone), true);
    if (action === "request_changes" || action === "reopen") await markPlanLines(tx, task.id, todayDateOnly(ctx.organization.timezone), false);
    const change = await tx.taskActivity.create({
      data: { taskId: task.id, actorUserId: ctx.user.id, type: "STATUS_CHANGED", fromValue: task.status, toValue: to, note: why ?? ([filing ? `${lacks!.label} ${filing.filingReference} · filed on ${formatDate(filing.filedOn)}` : null, comment].filter(Boolean).join(" · ") || undefined) },
    });
    if ((action === "approve" || action === "request_changes") && ctx.employee) {
      await tx.taskReview.create({
        data: { taskId: task.id, reviewerEmployeeId: ctx.employee.id, decision: action === "approve" ? "APPROVED" : "CHANGES_REQUESTED", comment },
      });
    }
    // Time already written by the to-do timer is not written a second time (no double entry).
    const timed = action === "submit" && ctx.employee ? await tx.timesheetEntry.count({ where: { taskId: task.id, employeeId: ctx.employee.id, typeOfWork: TIMER_WORK } }) : 0;
    if (action === "submit" && ctx.employee && office && !timed) {
      // The time worked goes to the timesheet by itself: no need to fill it again (tracker, 14 Nov 2026).
      // Times all come from the database clock: this submission's own row ends the last session.
      const changes = await tx.taskActivity.findMany({ where: { taskId: task.id, type: "STATUS_CHANGED", id: { not: change.id } }, select: { toValue: true, actorUserId: true, createdAt: true } });
      const segments = taskWorkSegments(changes, ctx.user.id, change.createdAt, { start: office.officeStart, end: office.officeEnd }, ctx.organization.timezone);
      const client = task.clientId ? await tx.client.findUnique({ where: { id: task.clientId }, select: { tradeName: true } }) : null;
      // One entry per day for the task (tracker S.No. 71): the day's sessions are kept in its details.
      const byDay = new Map<string, typeof segments>();
      for (const seg of segments) byDay.set(seg.date, [...(byDay.get(seg.date) ?? []), seg]);
      for (const daySegs of byDay.values()) {
        const seg = { date: daySegs[0].date, start: daySegs[0].start, end: daySegs[daySegs.length - 1].end, minutes: daySegs.reduce((n, x) => n + x.minutes, 0) };
        const day = dateOnly(seg.date);
        const allocation = task.clientId
          ? await tx.teamAllocation.findFirst({ where: { clientId: task.clientId, employeeId: ctx.employee.id, status: { in: ["ACTIVE", "PLANNED", "ENDED"] }, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] }, select: { id: true, resourceType: true } })
          : null;
        const serialNumber = await nextSerial(tx, ctx.employee.id, day);
        await tx.timesheetEntry.create({
          data: {
            organizationId: ctx.organization.id, employeeId: ctx.employee.id, serialNumber, workDate: day,
            clientId: task.clientId, clientNameText: client?.tradeName ?? "Office / Other", clientServiceId: task.clientServiceId,
            taskId: task.id, teamAllocationId: allocation?.id, resourceType: allocation?.resourceType,
            typeOfWork: "Task", startTime: seg.start, endTime: seg.end, approxMinutes: seg.minutes,
            sessions: daySegs.map(({ start, end, minutes }) => ({ start, end, minutes })),
            workDetails: `${task.title} — sent for review (time recorded from the task)`, workStatus: "COMPLETED",
          },
        });
        logged += seg.minutes;
      }
    }
    if (action === "submit") {
      const reviewer = task.checkerEmployeeId ?? (senior && senior !== maker ? senior : null) ?? (task.reviewerEmployeeId !== maker ? task.reviewerEmployeeId : null);
      const note = { type: "task.review", title: `Review requested: ${task.title}`, link: `/app/tasks/${task.id}` };
      if (reviewer) await notifyEmployees(tx, ctx.organization.id, [reviewer], note);
      else await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], note);
    }
    if (action === "approve" || action === "request_changes") {
      await notifyEmployees(tx, ctx.organization.id, task.assignments.map((a) => a.employeeId), {
        type: "task.reviewed",
        title: `${action === "approve" ? "Approved" : "Changes requested"}: ${task.title}`,
        body: comment,
        link: `/app/tasks/${task.id}`,
      });
    }
    // Sent for review, approved or cancelled: a request to be freed of the task needs no decision any more.
    if (action === "submit" || action === "approve" || action === "cancel") await closeEscalations(tx, task.id, action === "cancel" ? "The task was cancelled" : "The work was finished");
    if (action === "cancel") {
      await audit(tx, ctx, "task.cancelled", "task", task.id, { reason: reason ?? null, note: comment ?? null });
      // The tracker line stays, as "Not applicable" with the reason: that is what keeps the rules from making the
      // same task again (client, 26 Dec 2026).
      await tx.complianceEntry.updateMany({ where: { taskId: task.id }, data: { trackStatus: "NA", holdReason: why } });
    }
    if (action === "reopen" && task.status === "CANCELLED") await tx.complianceEntry.updateMany({ where: { taskId: task.id, trackStatus: "NA" }, data: { trackStatus: null, holdReason: null } });
    // A compliance task: the checker's approval files the compliance (tracker row done) and completes
    // its work steps; reopening it opens the row again. A notice's task marks the notice replied.
    if (action === "approve" || action === "reopen") {
      const today = todayDateOnly(ctx.organization.timezone);
      const done = action === "approve";
      await tx.complianceEntry.updateMany({ where: { taskId: task.id }, data: { actionTaken: done, actionTakenOn: done ? filing?.filedOn ?? today : null, ...(filing ?? {}), ...(done ? { trackStatus: null } : {}) } });
      if (done && task.workflowCode) {
        const steps = workflowFor(task.workflowCode)?.stages.length ?? 0;
        if (steps) await tx.task.update({ where: { id: task.id }, data: { stageNo: steps, stageUpdatedAt: now } });
      }
      await tx.clientNotice.updateMany({ where: { taskId: task.id, status: done ? "OPEN" : "REPLIED" }, data: { status: done ? "REPLIED" : "OPEN", repliedOn: done ? today : null } });
    }
    return logged;
  }, { timeout: 20_000 });
}

/** A request about a task that was finished, cancelled or taken from the person needs no decision any more. */
export async function closeEscalations(tx: Prisma.TransactionClient, taskId: string, note: string, employeeIds?: string[]) {
  await tx.taskEscalation.updateMany({ where: { taskId, status: "PENDING", ...(employeeIds ? { employeeId: { in: employeeIds } } : {}) }, data: { status: "WITHDRAWN", decisionNote: note, decidedAt: new Date() } });
}

/** May this person approve / send back the task now? (The buttons on the review list.) */
export function mayReview(ctx: AppContext, task: { status: string; makerEmployeeId: string | null; checkerEmployeeId: string | null; reviewerEmployeeId: string | null }) {
  return task.status === "PENDING_REVIEW" && canPerform(actorFor(ctx, { assignments: [], onClientTeam: false }), task, "approve");
}

/**
 * Work step reached on a task with department steps (compliance workflow): the maker / assignee, checker,
 * final reviewer or a lead moves it, with the evidence saved in a note. Shown in the trackers.
 */
export async function setTaskStage(ctx: AppContext, taskId: string, stageNo: number, note?: string, extra?: ActionExtra) {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task) throw new BusinessRuleError("Task not found.");
  const wf = workflowFor(task.workflowCode);
  if (!wf) throw new BusinessRuleError("This task has no work steps.");
  if (!Number.isInteger(stageNo) || stageNo < 0 || stageNo > wf.stages.length) throw new BusinessRuleError("Choose one of the steps.");
  if (!OPEN_STATUSES.includes(task.status as TaskStatus)) throw new BusinessRuleError("The task is closed: reopen it to change the step.");
  const me = ctx.employee?.id;
  const onTask = !!me && (task.assignments.some((a) => a.employeeId === me) || [task.makerEmployeeId, task.checkerEmployeeId, task.reviewerEmployeeId].includes(me) || task.onClientTeam);
  if (!onTask && !can(ctx, "tasks.review")) throw new BusinessRuleError("Only the people on this task can change its step.");
  if (stageNo === task.stageNo && !note) return;
  // The filed step carries the ARN / Ack. / Token / SRN (client, 26 Dec 2026).
  const at = filedStage(task.workflowCode);
  const lacks = at && stageNo >= at && stageNo > task.stageNo ? await missingReference(task.id) : null;
  const filing = lacks ? checkedReference(lacks.label, extra, todayDateOnly(ctx.organization.timezone)) : null;
  const stage = stageNo > 0 ? wf.stages[stageNo - 1] : null;
  // The work is finished at this step (the tracker shows it filed / done): its morning-plan line is done too.
  const finished = trackerStatus({ workflowCode: task.workflowCode, stageNo, stageUpdatedAt: new Date(), createdAt: task.createdAt, status: task.status, dueAt: null }, new Date()) === "done";
  await prisma.$transaction(async (tx) => {
    await tx.task.update({ where: { id: task.id }, data: { stageNo, stageUpdatedAt: new Date() } });
    if (finished) await markPlanLines(tx, task.id, todayDateOnly(ctx.organization.timezone), true);
    // The step is the later word: a status chosen in the tracker before it no longer holds (S.No. 212).
    await tx.complianceEntry.updateMany({ where: { taskId: task.id, trackStatus: { not: null } }, data: { trackStatus: null } });
    if (filing) await tx.complianceEntry.updateMany({ where: { taskId: task.id }, data: filing });
    await tx.taskActivity.create({
      data: {
        taskId: task.id, actorUserId: ctx.user.id, type: "UPDATED",
        fromValue: String(task.stageNo), toValue: String(stageNo),
        note: `${stage ? `Step ${stageNo} of ${wf.stages.length}: ${stage.name}` : "Steps reset to not started"}${filing ? ` — ${lacks!.label} ${filing.filingReference} · filed on ${formatDate(filing.filedOn)}` : ""}${note ? ` — ${note}` : ""}`,
      },
    });
    const others = [...task.assignments.map((a) => a.employeeId), task.makerEmployeeId, task.checkerEmployeeId].filter((x): x is string => !!x && x !== me);
    // The checker hears when the work reaches a review step.
    if (stage?.status === "UNDER_REVIEW" && task.checkerEmployeeId && task.checkerEmployeeId !== me) {
      await notifyEmployees(tx, ctx.organization.id, [task.checkerEmployeeId], { type: "task.review", title: `Ready for your review: ${task.title}`, body: stage.name, link: `/app/tasks/${task.id}` });
    } else if (others.length) {
      await notifyEmployees(tx, ctx.organization.id, [...new Set(others)], { type: "task.remark", title: `Step updated on: ${task.title}`, body: stage?.name, link: `/app/tasks/${task.id}` });
    }
  });
}

/**
 * ARN / acknowledgement number and the day filed, from the tracker (client video, 24 Dec 2026). Also on a closed
 * task: the number often comes after the return was marked done. The step and the status stay as they are.
 */
export async function saveFilingReference(ctx: AppContext, taskId: string, reference: string, filedOn: string | null) {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task || task.status === "CANCELLED") throw new BusinessRuleError("Task not found.");
  const me = ctx.employee?.id;
  const onTask = !!me && (task.assignments.some((a) => a.employeeId === me) || [task.makerEmployeeId, task.checkerEmployeeId, task.reviewerEmployeeId].includes(me) || task.onClientTeam);
  if (!onTask && !can(ctx, "tasks.review")) throw new BusinessRuleError("Only the people on this task can add its ARN.");
  const label = referenceLabel((await prisma.complianceEntry.findFirst({ where: { taskId: task.id }, select: { item: { select: { code: true } } } }))?.item?.code) ?? "number";
  const wrong = reference ? referenceProblem(label, reference) : null;
  if (wrong) throw new BusinessRuleError(wrong);
  const day = filedOn ? dateOnly(filedOn) : null;
  if (day && day > todayDateOnly(ctx.organization.timezone)) throw new BusinessRuleError("The filing date cannot be in the future.");
  await prisma.$transaction(async (tx) => {
    const r = await tx.complianceEntry.updateMany({ where: { taskId: task.id }, data: { filingReference: reference || null, filedOn: day } });
    if (!r.count) throw new BusinessRuleError("This task is not a return, so it has no ARN.");
    await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "UPDATED", note: `${reference ? `ARN / acknowledgement: ${reference}` : "ARN removed"}${day ? ` · filed on ${formatDate(day)}` : ""}` } });
  });
}

export async function addRemark(ctx: AppContext, taskId: string, note: string, clientVisible = false) {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task) throw new BusinessRuleError("Task not found.");
  // Only tasks shared with the client can carry client-visible remarks.
  const visible = clientVisible && task.clientVisible && !!task.clientId;
  await prisma.$transaction(async (tx) => {
    await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "COMMENT", note, clientVisible: visible } });
    // Tell the rest of the task team (assignees, maker, checker) — never the author.
    const team = await tx.task.findUniqueOrThrow({
      where: { id: task.id },
      select: { makerEmployeeId: true, checkerEmployeeId: true, assignments: { where: { removedAt: null }, select: { employeeId: true } } },
    });
    const others = [...team.assignments.map((a) => a.employeeId), team.makerEmployeeId, team.checkerEmployeeId].filter((x): x is string => !!x && x !== ctx.employee?.id);
    await notifyEmployees(tx, ctx.organization.id, [...new Set(others)], { type: "task.remark", title: `New remark on: ${task.title}`, body: note.slice(0, 140), link: `/app/tasks/${task.id}` });
    if (visible) await notifyClientUsers(tx, ctx.organization.id, task.clientId!, { type: "task.update", title: `Update on: ${task.title}`, body: note.slice(0, 140), link: `/client/work/${task.id}` });
  });
}

/** Share or unshare a task with the client, or ask the client to review delivered work. */
export async function setClientSharing(ctx: AppContext, taskId: string, v: { clientVisible: boolean; requestReview: boolean }) {
  if (!can(ctx, "tasks.review")) throw new BusinessRuleError("You cannot change client sharing.");
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task || !task.clientId) throw new BusinessRuleError("Only tasks linked to a client can be shared.");
  await prisma.$transaction(async (tx) => {
    await tx.task.update({
      where: { id: task.id },
      data: { clientVisible: v.clientVisible, ...(v.requestReview && v.clientVisible ? { clientObservationStatus: "PENDING_CLIENT_REVIEW" } : {}) },
    });
    await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "UPDATED", note: v.clientVisible ? (v.requestReview ? "Shared with client for review" : "Shared with client") : "No longer shared with client" } });
    if (v.clientVisible && v.requestReview) {
      await notifyClientUsers(tx, ctx.organization.id, task.clientId!, { type: "task.review_requested", title: `Please review: ${task.title}`, link: `/client/work/${task.id}` });
    }
  });
}

export async function addAttachment(ctx: AppContext, taskId: string, file: File) {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task) throw new BusinessRuleError("Task not found.");
  const stored = await storeUpload(ctx, file, { area: "tasks", ownerId: task.id, allowAudio: true });
  const isAudio = stored.mimeType.startsWith("audio/");
  // The recorder puts the length in the file name: voice-note-42s.m4a
  const seconds = isAudio ? Number(/-(\d+)s\.\w+$/.exec(file.name)?.[1]) || null : null;
  await prisma.$transaction([
    prisma.taskAttachment.create({
      data: { taskId: task.id, fileId: stored.id, kind: isAudio ? "AUDIO" : stored.mimeType.startsWith("image/") ? "IMAGE" : "DOCUMENT", caption: isAudio ? "Voice note" : file.name.slice(0, 200), durationSeconds: seconds },
    }),
    prisma.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "ATTACHMENT_ADDED", toValue: isAudio ? "a voice note" : file.name.slice(0, 200) } }),
  ]);
  if (isAudio) await notifyTaskTeam(ctx, task.id, `New voice note on: ${task.title}`);
}

/** Tell the rest of the task team (assignees, maker, checker), never the author. */
async function notifyTaskTeam(ctx: AppContext, taskId: string, title: string, body?: string) {
  const team = await prisma.task.findUniqueOrThrow({
    where: { id: taskId },
    select: { makerEmployeeId: true, checkerEmployeeId: true, assignments: { where: { removedAt: null }, select: { employeeId: true } } },
  });
  const others = [...team.assignments.map((a) => a.employeeId), team.makerEmployeeId, team.checkerEmployeeId].filter((x): x is string => !!x && x !== ctx.employee?.id);
  await prisma.$transaction((tx) => notifyEmployees(tx, ctx.organization.id, [...new Set(others)], { type: "task.remark", title, body, link: `/app/tasks/${taskId}` }));
}

export async function setAssignees(ctx: AppContext, taskId: string, employeeIds: string[], makerId?: string, checkerId?: string) {
  if (!can(ctx, "tasks.create")) throw new BusinessRuleError("You cannot change assignments.");
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task) throw new BusinessRuleError("Task not found.");
  // Team members can re-assign only tasks they created themselves.
  if (!can(ctx, "tasks.review") && task.createdById !== ctx.user.id) throw new BusinessRuleError("Only the person who created this task, or a lead, can change who works on it.");
  await assertEmployees(ctx.organization.id, [...employeeIds, makerId, checkerId]);
  const current = new Set(task.assignments.map((a) => a.employeeId));
  const next = new Set(employeeIds);
  const added = [...next].filter((e) => !current.has(e));
  const removed = [...current].filter((e) => !next.has(e));
  await prisma.$transaction(async (tx) => {
    for (const employeeId of added) {
      await tx.taskAssignment.upsert({
        where: { taskId_employeeId: { taskId: task.id, employeeId } },
        update: { removedAt: null, assignedAt: new Date(), assignedById: ctx.user.id, sequence: null },
        create: { taskId: task.id, employeeId, assignedById: ctx.user.id },
      });
      await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "ASSIGNED", toValue: employeeId } });
    }
    await placeTask(tx, ctx.organization.id, task.id, added);
    if (removed.length) await closeEscalations(tx, task.id, `${ctx.user.name} changed who works on the task`, removed);
    for (const employeeId of removed) {
      await tx.taskAssignment.update({ where: { taskId_employeeId: { taskId: task.id, employeeId } }, data: { removedAt: new Date(), sequence: null } });
      await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "UNASSIGNED", fromValue: employeeId } });
    }
    await tx.task.update({
      where: { id: task.id },
      data: {
        makerEmployeeId: makerId ?? null,
        checkerEmployeeId: checkerId ?? null,
        // Nobody left on it: it is not allocated, and never stands in a review list (client, 26 Dec 2026).
        ...(task.status === "PENDING" && next.size ? { status: "ASSIGNED" } : !next.size && !makerId && OPEN_STATUSES.includes(task.status as TaskStatus) ? { status: "PENDING" } : {}),
      },
    });
    await tx.complianceEntry.updateMany({ where: { taskId: task.id }, data: { responsibleEmployeeId: makerId ?? employeeIds[0] ?? null, unallocated: !next.size && !makerId } });
    await notifyEmployees(tx, ctx.organization.id, added, { type: "task.assigned", title: `New task: ${task.title}`, link: `/app/tasks/${task.id}` });
  }, { timeout: 20_000 });
}

/** Add one or more reminders. "me" reminds only the person setting it; "team" everyone on the task. */
export async function addReminders(ctx: AppContext, taskId: string, times: string[], audience: "me" | "team", note?: string) {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task) throw new BusinessRuleError("Task not found.");
  const at = [...new Set(times)].map(localDateTimeToUtc);
  if (at.some((d) => d < new Date())) throw new BusinessRuleError("Choose times in the future.");
  const existing = await prisma.taskReminder.count({ where: { taskId: task.id, status: "SCHEDULED" } });
  if (existing + at.length > MAX_REMINDERS) throw new BusinessRuleError(`A task can have at most ${MAX_REMINDERS} scheduled reminders.`);
  await prisma.taskReminder.createMany({
    data: at.map((remindAt) => ({ taskId: task.id, remindAt, note, createdById: ctx.user.id, recipientEmployeeId: audience === "me" ? ctx.employee?.id : null })),
  });
}

export async function cancelReminder(ctx: AppContext, taskId: string, reminderId: string) {
  const task = await loadTaskForCtx(ctx, taskId);
  if (!task) throw new BusinessRuleError("Task not found.");
  const res = await prisma.taskReminder.updateMany({ where: { id: reminderId, taskId: task.id, status: "SCHEDULED" }, data: { status: "CANCELLED" } });
  if (res.count !== 1) throw new BusinessRuleError("This reminder has already gone out or was removed.");
}

/**
 * Turn due task reminders into in-app notifications. Called on page load, so
 * reminders work without a scheduler; an external channel (email/WhatsApp)
 * can be added behind this function later.
 */
export async function deliverDueReminders(organizationId: string) {
  await deliverOverdueNotices(organizationId);
  await deliverComplianceNotices(organizationId);
  const due = await prisma.taskReminder.findMany({
    where: { status: "SCHEDULED", remindAt: { lte: new Date() }, task: { organizationId } },
    take: 50,
    include: { task: { select: { id: true, title: true, status: true, makerEmployeeId: true, checkerEmployeeId: true, assignments: { where: { removedAt: null }, select: { employeeId: true } } } } },
  });
  for (const r of due) {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.taskReminder.updateMany({ where: { id: r.id, status: "SCHEDULED" }, data: { status: "SENT", sentAt: new Date() } });
      if (claimed.count !== 1 || ["COMPLETED", "CANCELLED"].includes(r.task.status)) return;
      const targets = r.recipientEmployeeId
        ? [r.recipientEmployeeId]
        : [...new Set([...r.task.assignments.map((a) => a.employeeId), r.task.makerEmployeeId, r.task.checkerEmployeeId].filter((x): x is string => !!x))];
      const members = await tx.organizationMembership.findMany({ where: { organizationId, employeeId: { in: targets } }, select: { userId: true } });
      const userIds = members.map((m) => m.userId);
      if (!userIds.length && r.createdById) userIds.push(r.createdById);
      await notifyUsers(tx, organizationId, userIds, { type: "task.reminder", title: `Reminder: ${r.task.title}`, body: r.note ?? undefined, link: `/app/tasks/${r.task.id}` });
    });
  }
}

/**
 * One-time "overdue" notice per task (to assignees, maker and checker), claimed
 * via overdueNotifiedAt so concurrent page loads never notify twice. If due-date
 * editing is added later, it must clear overdueNotifiedAt.
 */
async function deliverOverdueNotices(organizationId: string) {
  const overdue = await prisma.task.findMany({
    where: { organizationId, overdueNotifiedAt: null, dueAt: { lt: new Date() }, status: { in: OPEN_STATUSES } },
    take: 50,
    select: { id: true, title: true, makerEmployeeId: true, checkerEmployeeId: true, assignments: { where: { removedAt: null }, select: { employeeId: true } } },
  });
  const batch = new NoticeBatch();
  try {
    for (const t of overdue) {
      const claimed = await prisma.task.updateMany({ where: { id: t.id, overdueNotifiedAt: null }, data: { overdueNotifiedAt: new Date() } });
      if (claimed.count !== 1) continue;
      const ids = [...t.assignments.map((a) => a.employeeId), t.makerEmployeeId, t.checkerEmployeeId].filter((x): x is string => !!x);
      for (const id of new Set(ids)) batch.add(id, { type: "task.overdue", title: `Overdue: ${t.title}`, link: `/app/tasks/${t.id}` });
    }
  } finally {
    // One notice per person, however many of their tasks became overdue together.
    await batch.send(organizationId, (_type, n) => ({ title: `${n} of your tasks are overdue`, link: "/app/tasks?scope=mine" }));
  }
}
