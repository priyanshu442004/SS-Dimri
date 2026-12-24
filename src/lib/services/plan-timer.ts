import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { addDays, dateOnly, hhmmToMinutes, isoDateInTz, minutesOfDayInTz, todayDateOnly, toIsoDate, zonedDateTime } from "@/lib/dates";
import { hhmm } from "@/lib/domain/attendance-policy";
import { TIMER_WORK } from "@/lib/domain/task-time";
import { taskPlanPriority } from "@/lib/domain/daily-plan";
import { billState, needsAction } from "@/lib/domain/utility-bills";
import type { AppContext } from "@/lib/session";
import { carryCandidates } from "./daily-plans";
import { followUpsFor, inr } from "./debtors";
import { getPolicy, plansApplyTo, ruleSubjects } from "./office-rules";
import { earlierPlaces } from "./task-order";
import { clientTeamTasks, loadTaskForCtx, nextSerial, performTaskAction, taskActionsFor } from "./tasks";

// The to-do list (client feedback, 17 Nov 2026): every line of today's morning plan — and every open
// task given to the person, added to the plan by itself — has Start / Stop. Stop writes the timed
// work to the timesheet, so nobody enters it twice. "Done" also sends a task for review.


const OPEN_FOR_TODO = ["ASSIGNED", "IN_PROGRESS", "CHANGES_REQUESTED"] as const;

/** Lines added at a time: compliance tasks are counted apart, so filing season does not hide other work. */
const MAX_TASK_LINES = 40;
const MAX_COMPLIANCE_LINES = 200;
const taskSelect = { id: true, title: true, clientId: true, dueAt: true, priority: true, isAsap: true, client: { select: { tradeName: true } } } satisfies Prisma.TaskSelect;

export type TodoOwner = { organizationId: string; tz: string; employeeId: string };

/** The signed-in person's to-do list of today, brought up to date. Returns how many lines were added. */
export async function syncAssignedTasks(ctx: AppContext): Promise<number> {
  if (!ctx.employee || !plansApplyTo(ctx)) return 0;
  return syncTodo({ organizationId: ctx.organization.id, tz: ctx.organization.timezone, employeeId: ctx.employee.id });
}

const SYNC_PAUSE_MS = 3 * 60_000;
const lastSync = new Map<string, number>();

/** The same from pages opened often (the dashboard): only once marked in, and at most every few minutes. */
export async function syncTodoAtWork(ctx: AppContext, atWork: boolean): Promise<void> {
  if (!ctx.employee || !atWork || Date.now() - (lastSync.get(ctx.employee.id) ?? 0) < SYNC_PAUSE_MS) return;
  lastSync.set(ctx.employee.id, Date.now());
  await syncAssignedTasks(ctx);
}

/** From the scheduled call: everyone at work gets new tasks, bills and old work without opening a page. */
export async function syncTodosOfFirm(organizationId: string, tz: string): Promise<number> {
  const day = todayDateOnly(tz);
  const subjects = await ruleSubjects(organizationId);
  const present = await prisma.attendanceRecord.findMany({
    where: { organizationId, attendanceDate: day, timeIn: { not: null }, timeOut: null, employeeId: { in: [...subjects.values()].filter((s) => s.plans).map((s) => s.employeeId) } },
    select: { employeeId: true },
  });
  let added = 0;
  for (const { employeeId } of present) added += await syncTodo({ organizationId, tz, employeeId });
  return added;
}

/**
 * Today's to-do list fills itself (client, 12 Dec 2026): the person's open tasks, the open compliance tasks of every
 * client they are on the team of or check / review (18 Dec 2026, S.No. 196: Junior, Mid-level and Senior alike), every payment follow-up whose day has come, every utility bill they must pay (Maker, or Owner when there is no Maker) once its internal
 * due date has come, until it is paid, and, once per day, the lines left unfinished on their last day. Each is
 * added once; lines typed by hand stay as they are. Nothing is added after the EOD report is filed.
 */
export async function syncTodo({ organizationId, tz, employeeId }: TodoOwner): Promise<number> {
  const day = todayDateOnly(tz);
  const endOfDay = zonedDateTime(toIsoDate(addDays(day, 1)), 0, tz);
  const mine = {
    organizationId,
    status: { in: [...OPEN_FOR_TODO] },
    OR: [{ assignments: { some: { employeeId, removedAt: null } } }, { makerEmployeeId: employeeId }],
    AND: [{ OR: [{ startAt: null }, { startAt: { lt: endOfDay } }] }],
  } satisfies Prisma.TaskWhereInput;
  const team = { ...mine, OR: [...mine.OR, { checkerEmployeeId: employeeId }, { reviewerEmployeeId: employeeId }, clientTeamTasks(employeeId, day)] } satisfies Prisma.TaskWhereInput;
  const orderBy = [{ isAsap: "desc" }, { dueAt: { sort: "asc", nulls: "last" } }] satisfies Prisma.TaskOrderByWithRelationInput[];
  const [ordinary, compliance, bills, existing, debtors] = await Promise.all([
    prisma.task.findMany({ where: { ...mine, complianceEntry: null }, orderBy, take: MAX_TASK_LINES, select: taskSelect }),
    prisma.task.findMany({ where: { ...team, complianceEntry: { isNot: null } }, orderBy, take: MAX_COMPLIANCE_LINES, select: taskSelect }),
    prisma.utilityBill.findMany({
      where: { organizationId, isActive: true, nextDueDate: { not: null, lte: addDays(day, 60) }, OR: [{ makerId: employeeId }, { makerId: null, ownerId: employeeId }] },
      select: { id: true, name: true, nextDueDate: true, leadDays: true },
    }),
    prisma.dailyPlan.findUnique({ where: { employeeId_planDate: { employeeId, planDate: day } }, select: { eodSubmittedAt: true, planSubmittedAt: true, carriedAt: true } }),
    followUpsFor(organizationId, employeeId, day),
  ]);
  if (existing?.eodSubmittedAt) return 0;
  const tasks = [...ordinary, ...compliance];
  const dueBills = bills.filter((b) => needsAction(billState(b, day)));
  const carry = existing?.carriedAt || existing?.planSubmittedAt ? [] : await carryCandidates(employeeId, day);
  if (!tasks.length && !dueBills.length && !carry.length && !debtors.length) return 0;
  const places = await earlierPlaces(employeeId, day);
  return prisma.$transaction(async (tx) => {
    const { id: planId } = await tx.dailyPlan.upsert({
      where: { employeeId_planDate: { employeeId, planDate: day } },
      update: {},
      create: { organizationId, employeeId, planDate: day },
      select: { id: true },
    });
    // Two pages opened together, or a page and the scheduled call, wait for each other: no line twice.
    await tx.$queryRaw`SELECT id FROM daily_plans WHERE id = ${planId}::uuid FOR UPDATE`;
    const plan = await tx.dailyPlan.findUniqueOrThrow({ where: { id: planId }, include: { items: { select: { taskId: true, utilityBillId: true, debtorId: true, billDueDate: true, sortOrder: true, carriedFromId: true } } } });
    if (plan.eodSubmittedAt) return 0;
    const have = new Set(plan.items.map((i) => i.taskId).filter(Boolean));
    const haveBill = new Set(plan.items.filter((i) => i.utilityBillId && i.billDueDate).map((i) => `${i.utilityBillId}|${toIsoDate(i.billDueDate!)}`));
    const haveDebtor = new Set(plan.items.map((i) => i.debtorId).filter(Boolean));
    const haveOld = new Set(plan.items.map((i) => i.carriedFromId).filter(Boolean));
    let order = Math.max(0, ...plan.items.map((i) => i.sortOrder)) + 1;
    const origin = plan.planSubmittedAt ? "NEW" : "PLANNED";
    const takeOld = !plan.carriedAt && !plan.planSubmittedAt;
    const lines: Prisma.DailyPlanItemCreateManyInput[] = [
      ...(takeOld ? carry.filter((c) => !haveOld.has(c.carriedFromId)) : []).map((c) => ({
        planId, clientId: c.clientId, clientName: c.clientName, task: c.task, expectedBy: c.expectedBy ? dateOnly(c.expectedBy) : null,
        priority: c.priority, origin: "CARRIED" as const, carriedFromId: c.carriedFromId, sequence: places.get(c.carriedFromId) ?? null, sortOrder: order++,
      })),
      ...tasks.filter((t) => !have.has(t.id)).map((t) => ({
        planId, taskId: t.id, clientId: t.clientId, clientName: t.client?.tradeName ?? null, task: t.title,
        expectedBy: t.dueAt ? dateOnly(isoDateInTz(t.dueAt, tz)) : null, priority: taskPlanPriority(t), origin, sequence: places.get(t.id) ?? null, sortOrder: order++,
      } as const)),
      ...dueBills.filter((b) => !haveBill.has(`${b.id}|${toIsoDate(b.nextDueDate!)}`)).map((b) => {
        const overdue = b.nextDueDate! < day;
        return {
          planId, utilityBillId: b.id, billDueDate: b.nextDueDate, task: `Pay utility bill: ${b.name}`, expectedBy: overdue ? day : b.nextDueDate,
          priority: overdue || b.nextDueDate!.getTime() === day.getTime() ? "URGENT" : "HIGH", origin, sequence: places.get(b.id) ?? null, sortOrder: order++,
        } as const;
      }),
      // Payment follow-ups whose day has come (S.No. 206); logging the follow-up closes the line.
      ...debtors.filter((d) => !haveDebtor.has(d.id)).map((d) => ({
        planId, debtorId: d.id, clientId: d.clientId, clientName: d.client, task: `Payment follow-up: ${inr(d.balance)} outstanding${d.missed ? ", promised date missed" : ""}`,
        expectedBy: day, priority: d.missed ? "URGENT" : "HIGH", origin, sequence: places.get(d.id) ?? null, sortOrder: order++,
      } as const)),
    ];
    if (lines.length) await tx.dailyPlanItem.createMany({ data: lines });
    if (takeOld) await tx.dailyPlan.update({ where: { id: planId }, data: { carriedAt: new Date() } });
    return lines.length;
  }, { timeout: 20_000 });
}

type TimerItem = { id: string; task: string; clientId: string | null; clientName: string | null; taskId: string | null; startedAt: Date | null };

export type TimedSession = { start: string; end: string; minutes: number };

/**
 * Writes one timed stretch to the timesheet. A timer left running overnight stops at that day's office end.
 * Pause / Resume (tracker S.No. 71): every stretch of the same to-do line on the same day goes into ONE
 * entry — its total time grows and each start–stop is kept as a session in its details.
 */
async function logStretch(tx: Prisma.TransactionClient, ctx: AppContext, item: TimerItem, from: Date, to: Date, officeEnd: string, done: boolean) {
  const tz = ctx.organization.timezone;
  const iso = isoDateInTz(from, tz);
  const sameDay = isoDateInTz(to, tz) === iso;
  const end = sameDay ? to : new Date(Math.max(from.getTime(), zonedDateTime(iso, hhmmToMinutes(officeEnd), tz).getTime()));
  const minutes = Math.round((end.getTime() - from.getTime()) / 60_000);
  if (minutes < 1) return 0;
  const day = dateOnly(iso);
  const me = ctx.employee!.id;
  const task = item.taskId ? await tx.task.findUnique({ where: { id: item.taskId }, select: { clientServiceId: true } }) : null;
  const allocation = item.clientId
    ? await tx.teamAllocation.findFirst({ where: { clientId: item.clientId, employeeId: me, status: { in: ["ACTIVE", "PLANNED", "ENDED"] }, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] }, select: { id: true, resourceType: true } })
    : null;
  const session: TimedSession = { start: hhmm(minutesOfDayInTz(from, tz)), end: hhmm(minutesOfDayInTz(end, tz)), minutes };
  const details = `${item.task} — timed from the to-do list`;
  const existing = await tx.timesheetEntry.findFirst({
    where: { employeeId: me, workDate: day, typeOfWork: TIMER_WORK, ...(item.taskId ? { taskId: item.taskId } : { taskId: null, clientId: item.clientId, workDetails: details }) },
    orderBy: { createdAt: "asc" },
    select: { id: true, sessions: true, approxMinutes: true, startTime: true, endTime: true, status: true },
  });
  if (existing && existing.status !== "REVIEWED") {
    const before = Array.isArray(existing.sessions) ? (existing.sessions as TimedSession[])
      : existing.startTime && existing.endTime ? [{ start: existing.startTime, end: existing.endTime, minutes: existing.approxMinutes ?? 0 }] : [];
    const sessions = [...before, session];
    await tx.timesheetEntry.update({
      where: { id: existing.id },
      data: {
        sessions, approxMinutes: (existing.approxMinutes ?? 0) + minutes,
        startTime: [existing.startTime ?? session.start, session.start].sort()[0], endTime: [existing.endTime ?? session.end, session.end].sort()[1],
        workStatus: done ? "COMPLETED" : "IN_PROGRESS",
      },
    });
    return minutes;
  }
  const serialNumber = await nextSerial(tx, me, day);
  await tx.timesheetEntry.create({
    data: {
      organizationId: ctx.organization.id, employeeId: me, serialNumber, workDate: day,
      clientId: item.clientId, clientNameText: item.clientName ?? "Office / Other", clientServiceId: task?.clientServiceId,
      taskId: item.taskId, teamAllocationId: allocation?.id, resourceType: allocation?.resourceType,
      typeOfWork: TIMER_WORK, startTime: session.start, endTime: session.end, approxMinutes: minutes, sessions: [session],
      workDetails: details, workStatus: done ? "COMPLETED" : "IN_PROGRESS",
    },
  });
  return minutes;
}

async function myItem(ctx: AppContext, itemId: string) {
  if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const item = await prisma.dailyPlanItem.findFirst({
    where: { id: itemId, plan: { employeeId: ctx.employee.id, organizationId: ctx.organization.id } },
    include: { plan: { select: { planDate: true, eodSubmittedAt: true } } },
  });
  if (!item) throw new BusinessRuleError("This to-do line was not found. Refresh the page.");
  return item;
}

/** Stops the timer on a line and writes the time to the timesheet. Returns the minutes written. */
async function stopRunning(ctx: AppContext, item: TimerItem, done: boolean) {
  if (!item.startedAt) return 0;
  const { row } = await getPolicy(ctx.organization.id);
  return prisma.$transaction(async (tx) => {
    const claim = await tx.dailyPlanItem.updateMany({ where: { id: item.id, startedAt: item.startedAt }, data: { startedAt: null } });
    if (claim.count !== 1) return 0; // stopped in another tab
    const minutes = await logStretch(tx, ctx, item, item.startedAt!, new Date(), row.officeEnd, done);
    if (minutes) await tx.dailyPlanItem.update({ where: { id: item.id }, data: { workedMinutes: { increment: minutes } } });
    return minutes;
  });
}

export async function startTodo(ctx: AppContext, itemId: string): Promise<string> {
  const item = await myItem(ctx, itemId);
  const today = todayDateOnly(ctx.organization.timezone);
  if (item.plan.planDate.getTime() !== today.getTime()) throw new BusinessRuleError("Only today's to-do lines can be started.");
  if (item.plan.eodSubmittedAt) throw new BusinessRuleError("Today's EOD report is already filed.");
  if (item.status === "DONE") throw new BusinessRuleError("This line is already marked Done.");
  if (item.startedAt) return "Already running.";
  // One timer at a time: whatever else is running stops first (its time goes to the timesheet).
  const running = await prisma.dailyPlanItem.findMany({ where: { startedAt: { not: null }, plan: { employeeId: ctx.employee!.id }, id: { not: item.id } } });
  let paused = "";
  for (const r of running) {
    const m = await stopRunning(ctx, r, false);
    paused = `"${r.task.slice(0, 40)}" paused${m ? ` (${m} min logged)` : ""}. `;
  }
  // A task line also starts the task itself (status In progress).
  if (item.taskId) {
    const task = await loadTaskForCtx(ctx, item.taskId);
    if (task && (await taskActionsFor(ctx, task)).includes("start")) await performTaskAction(ctx, task.id, "start");
  }
  await prisma.dailyPlanItem.updateMany({ where: { id: item.id, startedAt: null }, data: { startedAt: new Date() } });
  return `${paused}${item.workedMinutes > 0 ? "Resumed" : "Timer started"}. Pause it for a break and Resume later — the day's time stays in one timesheet entry.`;
}

export async function stopTodo(ctx: AppContext, itemId: string, done: boolean): Promise<string> {
  const item = await myItem(ctx, itemId);
  const minutes = await stopRunning(ctx, item, done);
  let extra = "";
  if (done) {
    await prisma.dailyPlanItem.update({ where: { id: item.id }, data: { status: "DONE", reason: null, pendingWith: null } });
    // The day's one entry for this line is now finished work.
    await prisma.timesheetEntry.updateMany({
      where: { employeeId: ctx.employee!.id, workDate: item.plan.planDate, typeOfWork: TIMER_WORK, status: { not: "REVIEWED" }, ...(item.taskId ? { taskId: item.taskId } : { taskId: null, clientId: item.clientId, workDetails: `${item.task} — timed from the to-do list` }) },
      data: { workStatus: "COMPLETED" },
    });
    // Finished work on a task goes to its checker, with the time already in the timesheet.
    if (item.taskId) {
      const task = await loadTaskForCtx(ctx, item.taskId);
      if (task && (await taskActionsFor(ctx, task)).includes("submit")) {
        await performTaskAction(ctx, task.id, "submit");
        extra = " The task is sent for review.";
      }
    }
  }
  const logged = minutes ? `${Math.floor(minutes / 60) ? `${Math.floor(minutes / 60)} h ` : ""}${minutes % 60} min added to your timesheet.` : "";
  return `${done ? "Marked Done." : "Paused."} ${logged}${extra}`.trim();
}

/** Most lines finished in one go from the to-do list. */
export const MAX_BULK_DONE = 100;
/** Lines finished side by side: one by one, 58 tasks took a minute (24 Dec 2026). */
const BULK_AT_ONCE = 5;

/**
 * Finishes several of today's lines at once (one return filed for many clients). Task lines are started when
 * needed and sent for review; a line that cannot be finished is left as it is and counted.
 */
export async function finishTodos(ctx: AppContext, itemIds: string[]): Promise<{ done: number; failed: number }> {
  const today = todayDateOnly(ctx.organization.timezone);
  let done = 0;
  let failed = 0;
  const finish = async (id: string) => {
    try {
      const item = await myItem(ctx, id);
      if (item.plan.planDate.getTime() !== today.getTime() || item.plan.eodSubmittedAt || item.utilityBillId || item.debtorId) throw new BusinessRuleError("This line cannot be finished here.");
      if (item.status !== "DONE") {
        if (item.taskId) {
          const task = await loadTaskForCtx(ctx, item.taskId);
          if (task && (await taskActionsFor(ctx, task)).includes("start")) await performTaskAction(ctx, task.id, "start");
        }
        await stopTodo(ctx, id, true);
      }
      done++;
    } catch (e) {
      if (!(e instanceof BusinessRuleError)) console.error("to-do line not finished", id, e instanceof Error ? e.message : e);
      failed++;
    }
  };
  const queue = [...new Set(itemIds)].slice(0, MAX_BULK_DONE);
  await Promise.all(Array.from({ length: BULK_AT_ONCE }, async () => {
    for (let id = queue.shift(); id; id = queue.shift()) await finish(id);
  }));
  return { done, failed };
}
