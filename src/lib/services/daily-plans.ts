import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate } from "@/lib/actions";
import { addDays, dateOnly, formatDate, hhmmToMinutes, monthRange, toIsoDate, todayDateOnly, zonedDateTime } from "@/lib/dates";
import { PLAN_PRIORITY_KEYS, sortByPriority, type PlanPriority } from "@/lib/domain/daily-plan";
import { carriesOver, nextWorkingDay, eodDeadlines, eodProblems, eodRuleApplies, eodState, leadFined, needsEscalation, personFined, planIsLate, planRuleApplies, reasonWith, type EodState } from "@/lib/domain/daily-plan";
import { clientKey, matchClient, notAClient } from "@/lib/domain/client-names";
import type { AppContext } from "@/lib/session";
import { NO_EMPLOYEE } from "@/lib/ids";
import { can } from "@/lib/permissions";
import { properName } from "@/lib/names";
import { audit } from "./audit";
import { notifyEmployees, notifyRoles } from "./notifications";
import { actsAsLeadFor, getPolicy, holidaySet, isOffDay, leadScopeIds, leadsOf, plansApplyTo, ruleSubjects, scheduleOf, type Policy } from "./office-rules";
import { immediateSeniors, raiseEodLevel, routeGraph } from "./request-routing";

// Morning plan → Team Lead approves or edits → EOD report (the timesheet) with every line Done /
// Pending / Carried Forward → unfinished lines come back the next morning as old work.
// Fines (₹100 person, ₹200 Team Lead) are worked out from these rows, never stored.

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

const lineSchema = z.object({
  id: z.uuid().optional(),
  clientId: z.uuid().optional().nullable(),
  clientName: z.string().trim().max(200).optional().nullable(),
  task: z.string().trim().min(2, "Describe each task").max(1000),
  expectedBy: zIsoDate.optional().nullable(),
  origin: z.enum(["PLANNED", "CARRIED", "NEW"]).default("PLANNED"),
  carriedFromId: z.uuid().optional().nullable(),
  status: z.enum(["DONE", "PENDING", "CARRIED_FORWARD"]).optional().nullable(),
  reason: z.string().trim().max(1000).optional().nullable(),
  /** Who a line not done waits for: the client (it goes on the Client Pending Report) or our own team. */
  pendingWith: z.enum(["CLIENT", "TEAM"]).optional().nullable(),
  priority: z.enum(PLAN_PRIORITY_KEYS).optional().nullable(),
});
export type PlanLine = z.infer<typeof lineSchema>;

/**
 * The form posts its lines as JSON in one hidden field. There is no limit on how many (client, 19 Dec 2026): in
 * filing season a day holds a compliance task for every client of the person, over a thousand for some.
 */
export function parseLines(raw: FormDataEntryValue | null): PlanLine[] {
  let data: unknown;
  try {
    data = JSON.parse(typeof raw === "string" && raw ? raw : "[]");
  } catch {
    throw new BusinessRuleError("The list could not be read. Reload the page and try again.");
  }
  const parsed = z.array(lineSchema).safeParse(data);
  if (!parsed.success) throw new BusinessRuleError(parsed.error.issues[0]?.message ?? "Check the lines.");
  return parsed.data;
}

/**
 * Mark-in times on the given days (key "employeeId|YYYY-MM-DD"): the EOD of a day may be filed the
 * next working morning within 1 hour of marking in (tracker S.No. 130).
 */
async function markInsBetween(employeeIds: string[], from: Date, to: Date): Promise<Map<string, Date>> {
  if (!employeeIds.length) return new Map();
  const rows = await prisma.attendanceRecord.findMany({ where: { employeeId: { in: employeeIds }, attendanceDate: { gte: from, lte: to }, timeIn: { not: null } }, select: { employeeId: true, attendanceDate: true, timeIn: true } });
  return new Map(rows.map((r) => [`${r.employeeId}|${toIsoDate(r.attendanceDate)}`, r.timeIn!]));
}
const markInAfter = (ins: Map<string, Date>, employeeId: string, iso: string, holidays: ReadonlySet<string>) => ins.get(`${employeeId}|${nextWorkingDay(iso, holidays)}`) ?? null;

// ---------------------------------------------------------------- reading a day

const include = {
  items: {
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    // Compliance tasks show their work step, bills their cycle, on the to-do list (client, 8 Dec 2026).
    include: {
      linkedTask: { select: { workflowCode: true, stageNo: true, status: true, makerEmployeeId: true, checkerEmployeeId: true, maker: { select: { firstName: true } }, complianceEntry: { select: { id: true, dueDate: true, filingReference: true, item: { select: { code: true } } } } } },
      utilityBill: { select: { name: true, nextDueDate: true, usualAmount: true } },
      debtor: { select: { clientId: true, nextFollowUpOn: true } },
    },
  },
  approvedBy: { select: { name: true } }, escalatedBy: { select: { name: true } } } satisfies Prisma.DailyPlanInclude;
export type PlanWithItems = Prisma.DailyPlanGetPayload<{ include: typeof include }>;

/** Lines not finished on the person's last plan before this day: they start the new plan as old work. */
export async function carryCandidates(employeeId: string, day: Date, db: Prisma.TransactionClient = prisma) {
  const last = await db.dailyPlan.findFirst({
    where: { employeeId, planDate: { lt: day, gte: addDays(day, -14) }, items: { some: {} } },
    orderBy: { planDate: "desc" },
    include: { items: { orderBy: { sortOrder: "asc" } } },
  });
  if (!last) return [];
  // Task, bill and payment follow-up lines are not carried: the open task / unpaid bill is added to the new day's plan by itself (plan-timer.ts).
  return last.items.filter((i) => !i.taskId && !i.utilityBillId && !i.debtorId && (i.status === null || carriesOver(i.status))).map((i) => ({
    clientId: i.clientId, clientName: i.clientName, task: i.task, expectedBy: i.expectedBy ? toIsoDate(i.expectedBy) : null, priority: (i.priority as PlanPriority | null) ?? null,
    origin: "CARRIED" as const, carriedFromId: i.id, from: toIsoDate(last.planDate), lastStatus: i.status, lastReason: i.reason,
  }));
}

/**
 * Did the person plan this day themselves? Lines the ERP added by itself (tasks, bills, old work) do not turn a
 * day off into a day whose EOD report is missing.
 */
const plannedByPerson = (plan: PlanWithItems | null) => !!plan && (!!plan.planSubmittedAt || plan.items.some((i) => !i.taskId && !i.utilityBillId && !i.debtorId && i.origin !== "CARRIED") || plan.items.some((i) => i.workedMinutes > 0));

export type DayView = Awaited<ReturnType<typeof dayView>>;

/** Everything one person's plan page needs for a day. */
export async function dayView(ctx: AppContext, employeeId: string, iso: string) {
  const tz = ctx.organization.timezone;
  const day = dateOnly(iso);
  const [policy, emp, plan, record, holidays] = await Promise.all([
    getPolicy(ctx.organization.id),
    prisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { id: true, firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true } }),
    prisma.dailyPlan.findUnique({ where: { employeeId_planDate: { employeeId, planDate: day } }, include }),
    prisma.attendanceRecord.findFirst({ where: { employeeId, attendanceDate: day }, select: { status: true, timeIn: true, timeOut: true, scheduledStart: true, scheduledEnd: true } }),
    holidaySet(ctx.organization.id, day, addDays(day, 14)),
  ]);
  const schedule = scheduleOf(policy, emp, record);
  const nextIso = nextWorkingDay(iso, holidays);
  const nextIn = await prisma.attendanceRecord.findFirst({ where: { employeeId, attendanceDate: dateOnly(nextIso), timeIn: { not: null } }, select: { timeIn: true } });
  const deadlines = eodDeadlines(iso, holidays, schedule.start, hhmmToMinutes(policy.row.officeEnd), tz, nextIn?.timeIn ?? null);
  const planDueBy = zonedDateTime(iso, hhmmToMinutes(policy.row.morningPlanBy), tz);
  const worked = !!record && (record.status === "PRESENT" || record.status === "HALF_DAY");
  const now = new Date();
  const state = eodState({ day: iso, worked: worked || plannedByPerson(plan), submittedAt: plan?.eodSubmittedAt ?? null, fileBy: deadlines.fileBy, openUntil: deadlines.openUntil, now });
  const carry = plan?.planSubmittedAt || plan?.carriedAt ? [] : (await carryCandidates(employeeId, day)).filter((c) => !plan?.items.some((i) => i.carriedFromId === c.carriedFromId));
  return {
    employee: emp, plan, record, worked, carry, deadlines, planDueBy, state, off: isOffDay(iso, holidays),
    planLate: planIsLate(iso, plan?.planSubmittedAt ?? null, planDueBy),
    fined: personFined(state), penalty: policy.row.eodPenaltyRupees, leadPenalty: policy.row.leadPenaltyRupees,
    morningPlanBy: policy.row.morningPlanBy,
  };
}

// ---------------------------------------------------------------- writing

async function writeLines(tx: Prisma.TransactionClient, planId: string, lines: PlanLine[], clients: Map<string, string>, mode: "plan" | "eod") {
  const existing = await tx.dailyPlanItem.findMany({ where: { planId }, select: { id: true, taskId: true, utilityBillId: true, debtorId: true, origin: true, startedAt: true, workedMinutes: true, carriedFromId: true } });
  // An old-work line offered by the page may have been added to the plan by itself meanwhile: the same line, not a second one.
  const ids = new Set(existing.map((e) => e.id));
  const byOld = new Map(existing.filter((e) => e.carriedFromId).map((e) => [e.carriedFromId, e.id]));
  const idOf = (l: PlanLine) => (l.id && ids.has(l.id) ? l.id : l.carriedFromId ? byOld.get(l.carriedFromId) : undefined);
  const keep = new Set(lines.map(idOf).filter(Boolean));
  // Lines of assigned tasks and of bills to pay, and lines already timed, stay even if a form left them out.
  // The EOD report answers for the whole plan (23 Dec 2026): planned and old work cannot be dropped there, only new lines.
  const gone = existing.filter((e) => !keep.has(e.id) && !e.taskId && !e.utilityBillId && !e.debtorId && (mode === "plan" || e.origin === "NEW") && !e.startedAt && !e.workedMinutes).map((e) => e.id);
  if (gone.length) await tx.dailyPlanItem.deleteMany({ where: { id: { in: gone }, planId } });
  const changed = new Map<string, Record<string, unknown>>();
  const added: Prisma.DailyPlanItemCreateManyInput[] = [];
  // Listed by priority, then expected date (tracker S.No. 129).
  for (const [i, l] of sortByPriority(lines).entries()) {
    const clientName = l.clientId ? (clients.get(l.clientId) ?? l.clientName ?? null) : l.clientName?.trim() || null;
    const base = {
      clientId: l.clientId && clients.has(l.clientId) ? l.clientId : null,
      clientName,
      task: l.task,
      expectedBy: l.expectedBy ? dateOnly(l.expectedBy) : null,
      priority: l.priority ?? null,
      sortOrder: i,
      ...(mode === "eod" ? { status: l.status ?? null, reason: l.status && l.status !== "DONE" ? l.reason?.trim() || null : null, pendingWith: l.status && l.status !== "DONE" ? reasonWith(l.reason) ?? l.pendingWith ?? null : null } : {}),
    };
    const id = idOf(l);
    // Raw SQL goes past the name formatting of lib/db.ts, so it is done here.
    if (id) changed.set(id, { ...base, id, clientName: clientName && properName(clientName), expectedBy: l.expectedBy || null });
    else added.push({ ...base, planId, origin: mode === "eod" && l.origin !== "CARRIED" ? "NEW" : l.origin, carriedFromId: l.carriedFromId ?? null });
  }
  // All lines in one statement: one by one, a day of a thousand lines does not fit in the transaction's time.
  if (changed.size) {
    const eod = mode === "eod";
    await tx.$executeRaw`
      UPDATE daily_plan_items i SET
        client_id = v."clientId", client_name = v."clientName", task = v.task, expected_by = v."expectedBy",
        priority = v.priority, sort_order = v."sortOrder",
        status = CASE WHEN ${eod}::boolean THEN v.status::"PlanItemStatus" ELSE i.status END,
        reason = CASE WHEN ${eod}::boolean THEN v.reason ELSE i.reason END,
        pending_with = CASE WHEN ${eod}::boolean THEN v."pendingWith" ELSE i.pending_with END,
        updated_at = now()
      FROM jsonb_to_recordset(${JSON.stringify([...changed.values()])}::jsonb) AS v(
        id uuid, "clientId" uuid, "clientName" text, task text, "expectedBy" date, priority text, "sortOrder" int,
        status text, reason text, "pendingWith" text)
      WHERE i.id = v.id AND i.plan_id = ${planId}::uuid`;
  }
  // Old work keeps the place its lead gave it.
  const from = added.map((a) => a.carriedFromId).filter((x): x is string => !!x);
  const places = new Map(from.length ? (await tx.dailyPlanItem.findMany({ where: { id: { in: from } }, select: { id: true, sequence: true } })).map((x) => [x.id, x.sequence]) : []);
  if (added.length) await tx.dailyPlanItem.createMany({ data: added.map((a) => ({ ...a, sequence: (a.carriedFromId && places.get(a.carriedFromId)) || null })) });
}

/**
 * The clients of the lines, and their names put right: a client is chosen from the list, so a typed name that means
 * one is joined to it and an unknown one is refused (client, 26 Dec 2026). A line saved earlier keeps its old name.
 */
async function clientNames(organizationId: string, lines: PlanLine[]) {
  const typed = lines.filter((l) => !l.clientId && l.clientName?.trim());
  if (typed.length) {
    const from = typed.flatMap((l) => [l.id, l.carriedFromId]).filter((x): x is string => !!x);
    const [all, old] = await Promise.all([
      prisma.client.findMany({ where: { organizationId, status: { not: "INACTIVE" } }, select: { id: true, tradeName: true } }),
      from.length ? prisma.dailyPlanItem.findMany({ where: { id: { in: from }, plan: { organizationId } }, select: { clientName: true } }) : [],
    ]);
    const kept = new Set(old.map((o) => clientKey(o.clientName)));
    for (const l of typed) {
      const own = notAClient(l.clientName);
      const hit = own ? null : matchClient(all, l.clientName);
      if (own) l.clientName = own;
      else if (hit) { l.clientId = hit.id; l.clientName = hit.tradeName; }
      else if (!kept.has(clientKey(l.clientName))) throw new BusinessRuleError(`"${l.clientName!.trim().slice(0, 60)}" is not in the client list. Choose the client from the list, or Office / Other.`);
    }
  }
  const ids = [...new Set(lines.map((l) => l.clientId).filter((x): x is string => !!x))];
  if (!ids.length) return new Map<string, string>();
  const rows = await prisma.client.findMany({ where: { organizationId, id: { in: ids } }, select: { id: true, tradeName: true } });
  return new Map(rows.map((c) => [c.id, c.tradeName]));
}

async function notifyMyLeads(tx: Prisma.TransactionClient, ctx: AppContext, employeeId: string, note: { type: string; title: string; body?: string; link: string }) {
  const managers = await tx.employeeReportingRelationship.findMany({ where: { employeeId }, select: { managerId: true } });
  if (managers.length) await notifyEmployees(tx, ctx.organization.id, managers.map((m) => m.managerId), note);
  else await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], note, ctx.user.id);
}

export const planDaySchema = z.object({ date: zIsoDate, intent: z.enum(["save", "submit"]).default("submit") });

/** The person's own morning plan for today (or the next working day, planned ahead). */
export async function saveMyPlan(ctx: AppContext, iso: string, lines: PlanLine[], submit: boolean) {
  if (!ctx.employee || !plansApplyTo(ctx)) throw new BusinessRuleError("The morning plan is for staff who fill the timesheet.");
  const today = todayDateOnly(ctx.organization.timezone);
  const day = dateOnly(iso);
  if (day < today || day > addDays(today, 7)) throw new BusinessRuleError("Plan today or a day in the coming week.");
  if (submit && !lines.length) throw new BusinessRuleError("Add at least one task to your plan.");
  const clients = await clientNames(ctx.organization.id, lines);
  const employeeId = ctx.employee.id;
  return prisma.$transaction(async (tx) => {
    const plan = await tx.dailyPlan.upsert({
      where: { employeeId_planDate: { employeeId, planDate: day } },
      update: {},
      create: { organizationId: ctx.organization.id, employeeId, planDate: day },
    });
    if (plan.eodSubmittedAt) throw new BusinessRuleError("The EOD report for this day is already filed.");
    await writeLines(tx, plan.id, lines, clients, "plan");
    const first = submit && !plan.planSubmittedAt;
    await tx.dailyPlan.update({
      where: { id: plan.id },
      // A change after approval goes back to the Team Lead.
      data: { ...(first ? { planSubmittedAt: new Date() } : {}), ...(plan.approvedAt && submit ? { approvedAt: null, approvedById: null } : {}) },
    });
    await audit(tx, ctx, first ? "daily_plan.submitted" : "daily_plan.saved", "daily_plan", plan.id);
    if (submit) {
      await notifyMyLeads(tx, ctx, employeeId, {
        type: "daily_plan.submitted",
        title: `${first ? "Morning plan" : "Updated plan"} from ${ctx.employee!.firstName} (${formatDate(day)})`,
        body: lines.slice(0, 4).map((l) => `${l.clientName || clients.get(l.clientId ?? "") || "Internal"}: ${l.task}`).join(" · ") + (lines.length > 4 ? ` · +${lines.length - 4} more` : ""),
        link: `/app/timesheet?tab=team-plans&date=${iso}`,
      });
    }
    return { first, approvedReset: !!plan.approvedAt && submit };
  });
}

/** The Team Lead edits a plan and/or approves it (§2). */
export async function leadReviewPlan(ctx: AppContext, planId: string, lines: PlanLine[] | null, approve: boolean) {
  const plan = await prisma.dailyPlan.findFirst({ where: { id: planId, organizationId: ctx.organization.id }, include: { employee: { select: { firstName: true } } } });
  if (!plan) throw new BusinessRuleError("Plan not found.");
  if (!(await actsAsLeadFor(ctx, plan.employeeId))) throw new BusinessRuleError("You can approve or edit plans only for people who report to you.");
  if (!plan.planSubmittedAt) throw new BusinessRuleError("This plan has not been submitted yet.");
  if (plan.eodSubmittedAt && lines) throw new BusinessRuleError("The EOD report for this day is already filed; the plan can no longer be changed.");
  if (lines && !lines.length) throw new BusinessRuleError("A plan needs at least one task.");
  const clients = lines ? await clientNames(ctx.organization.id, lines) : new Map<string, string>();
  await prisma.$transaction(async (tx) => {
    if (lines) await writeLines(tx, plan.id, lines, clients, "plan");
    await tx.dailyPlan.update({
      where: { id: plan.id },
      data: { ...(lines ? { leadEditedAt: new Date() } : {}), ...(approve ? { approvedAt: new Date(), approvedById: ctx.user.id } : {}) },
    });
    await audit(tx, ctx, approve ? "daily_plan.approved" : "daily_plan.edited_by_lead", "daily_plan", plan.id);
    await notifyEmployees(tx, ctx.organization.id, [plan.employeeId], {
      type: "daily_plan.reviewed",
      title: `${ctx.user.name} ${lines && approve ? "edited and approved" : approve ? "approved" : "edited"} your plan for ${formatDate(plan.planDate)}`,
      link: `/app/timesheet?tab=plan&date=${toIsoDate(plan.planDate)}`,
    });
  });
  return plan.employee.firstName;
}

async function refreshCarriedLines(tx: Prisma.TransactionClient, employeeId: string, planId: string, today: Date) {
  const done = await tx.dailyPlanItem.findMany({ where: { planId, status: "DONE" }, select: { id: true } });
  const untouched = { plan: { employeeId, planDate: today, planSubmittedAt: null, eodSubmittedAt: null }, startedAt: null, workedMinutes: 0, status: null } satisfies Prisma.DailyPlanItemWhereInput;
  await tx.dailyPlanItem.deleteMany({ where: { carriedFromId: { in: done.map((d) => d.id) }, ...untouched } });
  await tx.dailyPlan.updateMany({ where: { employeeId, planDate: today, planSubmittedAt: null, eodSubmittedAt: null }, data: { carriedAt: null } });
}

/** ": GST return (waiting for data) · …": the same task and reason once, at most five. */
function reasonsText(pending: { task: string; reason: string }[]) {
  const said = [...new Set(pending.filter((p) => !p.reason.startsWith("Not due yet")).map((p) => `${p.task.slice(0, 40)} (${p.reason.slice(0, 80)})`))];
  return said.length ? `: ${said.slice(0, 5).join(" · ")}${said.length > 5 ? ` · and ${said.length - 5} more` : ""}` : "";
}

/** The EOD report (§2): every line Done / Pending / Carried Forward, a reason for unfinished ones, and new work. */
export async function saveMyEod(ctx: AppContext, iso: string, lines: PlanLine[], submit: boolean, note?: string) {
  if (!ctx.employee || !plansApplyTo(ctx)) throw new BusinessRuleError("The EOD report is for staff who fill the timesheet.");
  const today = todayDateOnly(ctx.organization.timezone);
  const day = dateOnly(iso);
  if (day > today) throw new BusinessRuleError("The EOD report is filed at the end of the day, not ahead.");
  if (day < addDays(today, -31)) throw new BusinessRuleError("That day is too far back.");
  if (submit) {
    const problems = eodProblems(lines.map((l) => ({ task: l.task, status: l.status ?? null, reason: l.reason ?? null })));
    if (problems.length) throw new BusinessRuleError(`${problems[0]}${problems.length > 1 ? ` ${problems.length - 1} more line${problems.length === 2 ? "" : "s"} also need${problems.length === 2 ? "s" : ""} a status or a reason.` : ""}`);
  }
  const clients = await clientNames(ctx.organization.id, lines);
  const employeeId = ctx.employee.id;
  const view = await dayView(ctx, employeeId, iso);
  return prisma.$transaction(async (tx) => {
    const plan = await tx.dailyPlan.upsert({
      where: { employeeId_planDate: { employeeId, planDate: day } },
      update: {},
      create: { organizationId: ctx.organization.id, employeeId, planDate: day },
    });
    if (plan.eodSubmittedAt) throw new BusinessRuleError("The EOD report for this day is already filed.");
    await writeLines(tx, plan.id, lines, clients, "eod");
    const now = new Date();
    let pending = lines.filter((l) => l.status && l.status !== "DONE").map((l) => ({ task: l.task, reason: l.reason ?? "" }));
    if (submit) {
      // Lines the form did not hold: work that joined the list while it was open is carried forward and says so;
      // a line of the person's own plan needs their answer.
      const silent = await tx.dailyPlanItem.findMany({ where: { planId: plan.id, status: null }, select: { id: true, task: true, taskId: true, utilityBillId: true, debtorId: true } });
      const own = silent.find((i) => !i.taskId && !i.utilityBillId && !i.debtorId);
      if (own) throw new BusinessRuleError(`"${own.task.slice(0, 60)}" is in your plan but has no answer here. Reload the page and mark it Done or Pending with the reason.`);
      if (silent.length) {
        const reason = "Added after this report was opened";
        await tx.dailyPlanItem.updateMany({ where: { id: { in: silent.map((i) => i.id) } }, data: { status: "CARRIED_FORWARD", reason } });
        pending = [...pending, ...silent.map((i) => ({ task: i.task, reason }))];
      }
    }
    await tx.dailyPlan.update({ where: { id: plan.id }, data: { eodNote: note || null, ...(submit ? { eodSubmittedAt: now } : {}) } });
    await audit(tx, ctx, submit ? "daily_plan.eod_filed" : "daily_plan.eod_saved", "daily_plan", plan.id);
    // An EOD filed the next morning: today's copies of the lines it finished go, and its new unfinished lines come.
    if (submit && day < today) await refreshCarriedLines(tx, employeeId, plan.id, today);
    const late = submit && eodRuleApplies(iso) && now > view.deadlines.fileBy;
    // Filed after marking out (inside the window): listed in the Exception reports, so the Team Lead hears of it there too.
    const afterCheckout = submit && !late && eodRuleApplies(iso) && !!view.record?.timeOut && now > view.record.timeOut;
    if (submit) {
      const done = lines.filter((l) => l.status === "DONE").length;
      await notifyMyLeads(tx, ctx, employeeId, {
        type: late ? "daily_plan.eod_late" : afterCheckout ? "daily_plan.eod_after_checkout" : "daily_plan.eod",
        title: `EOD report from ${ctx.employee!.firstName} (${formatDate(day)})${late ? " — filed late" : afterCheckout ? " — filed after check-out" : ""}`,
        // Why each line is not done, in the notice itself (23 Dec 2026); work simply not due yet is only counted.
        body: `${done} done · ${pending.length} pending / carried forward${reasonsText(pending)}`,
        link: `/app/timesheet?tab=team-plans&date=${iso}`,
      });
    }
    return { late };
  });
}

/** The Team Lead escalates a missing EOD (§2): the person is told to update it, the administrators are informed. */
export async function escalateEod(ctx: AppContext, employeeId: string, iso: string) {
  const told = ctx.employee ? await prisma.dailyPlan.count({ where: { employeeId, planDate: dateOnly(iso), eodToldEmployeeId: ctx.employee.id } }) : 0;
  if (!told && !(await actsAsLeadFor(ctx, employeeId))) throw new BusinessRuleError("You can escalate only for people who report to you.");
  const view = await dayView(ctx, employeeId, iso);
  if (!needsEscalation({ state: view.state, escalatedAt: view.plan?.escalatedAt ?? null })) {
    throw new BusinessRuleError(view.plan?.escalatedAt ? "Already escalated." : view.state === "DUE" ? `The EOD can still be filed until ${formatDate(dateOnly(view.deadlines.nextDay))}'s reporting time.` : "There is nothing to escalate: the EOD is filed or not needed.");
  }
  const name = nameOf(view.employee);
  await prisma.$transaction(async (tx) => {
    const plan = await tx.dailyPlan.upsert({
      where: { employeeId_planDate: { employeeId, planDate: dateOnly(iso) } },
      update: { escalatedAt: new Date(), escalatedById: ctx.user.id },
      create: { organizationId: ctx.organization.id, employeeId, planDate: dateOnly(iso), escalatedAt: new Date(), escalatedById: ctx.user.id },
    });
    await audit(tx, ctx, "daily_plan.escalated", "daily_plan", plan.id);
    await notifyEmployees(tx, ctx.organization.id, [employeeId], {
      type: "daily_plan.escalated",
      title: `Update your timesheet for ${formatDate(dateOnly(iso))}`,
      body: `${ctx.user.name} escalated your missing EOD report. A fine of ₹${view.penalty} applies for not filing it in time.`,
      link: `/app/timesheet?tab=plan&date=${iso}`,
    });
  });
  // One level up from whoever escalates, not to everyone (S.No. 230).
  const plan = await prisma.dailyPlan.findUniqueOrThrow({ where: { employeeId_planDate: { employeeId, planDate: dateOnly(iso) } }, include: { employee: { select: { firstName: true, lastName: true } } } });
  if (!can(ctx, "org.manage")) await raiseEodLevel(ctx.organization.id, await routeGraph(ctx.organization.id), { ...plan, eodToldEmployeeId: ctx.employee!.id }, new Date(), ctx.user.name ?? undefined);
  return name;
}

// ---------------------------------------------------------------- the Team Lead's view

export type TeamPlanRow = {
  employee: { id: string; firstName: string; lastName: string | null };
  plan: PlanWithItems | null;
  attendance: string | null;
  worked: boolean;
  planLate: boolean;
  state: EodState;
  escalate: boolean;
  fileBy: Date;
  openUntil: Date;
  escalateBy: Date;
};

/** One row per person in scope for a day: plan, approval, EOD state. */
export async function teamPlans(ctx: AppContext, iso: string, onlyMine: boolean): Promise<TeamPlanRow[]> {
  const scope = onlyMine ? await (async () => (ctx.employee ? (await prisma.employeeReportingRelationship.findMany({ where: { managerId: ctx.employee.id }, select: { employeeId: true } })).map((r) => r.employeeId) : []))() : await leadScopeIds(ctx);
  const subjects = await ruleSubjects(ctx.organization.id);
  const ids = [...subjects.values()].filter((s) => s.plans && (scope === "ALL" || scope.includes(s.employeeId)) && s.employeeId !== ctx.employee?.id).map((s) => s.employeeId);
  if (!ids.length) return [];
  return plansFor(ctx.organization.id, ctx.organization.timezone, ids, iso);
}

async function plansFor(organizationId: string, tz: string, ids: string[], iso: string): Promise<TeamPlanRow[]> {
  const day = dateOnly(iso);
  const [policy, employees, plans, records, holidays] = await Promise.all([
    getPolicy(organizationId),
    prisma.employee.findMany({ where: { id: { in: ids }, OR: [{ dateOfJoining: null }, { dateOfJoining: { lte: day } }] }, orderBy: { firstName: "asc" }, select: { id: true, firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true } }),
    prisma.dailyPlan.findMany({ where: { employeeId: { in: ids }, planDate: day }, include }),
    prisma.attendanceRecord.findMany({ where: { employeeId: { in: ids }, attendanceDate: day }, select: { employeeId: true, status: true, scheduledStart: true, scheduledEnd: true } }),
    holidaySet(organizationId, day, addDays(day, 14)),
  ]);
  const now = new Date();
  const planDueBy = zonedDateTime(iso, hhmmToMinutes(policy.row.morningPlanBy), tz);
  const ins = await markInsBetween(ids, dateOnly(nextWorkingDay(iso, holidays)), dateOnly(nextWorkingDay(iso, holidays)));
  return employees.map((e) => {
    const plan = plans.find((p) => p.employeeId === e.id) ?? null;
    const rec = records.find((r) => r.employeeId === e.id) ?? null;
    const worked = !!rec && (rec.status === "PRESENT" || rec.status === "HALF_DAY");
    const d = eodDeadlines(iso, holidays, scheduleOf(policy, e, rec).start, hhmmToMinutes(policy.row.officeEnd), tz, markInAfter(ins, e.id, iso, holidays));
    const state = eodState({ day: iso, worked: worked || plannedByPerson(plan), submittedAt: plan?.eodSubmittedAt ?? null, fileBy: d.fileBy, openUntil: d.openUntil, now });
    return {
      employee: { id: e.id, firstName: e.firstName, lastName: e.lastName }, plan, attendance: rec?.status ?? null, worked,
      planLate: planIsLate(iso, plan?.planSubmittedAt ?? null, planDueBy), state,
      escalate: needsEscalation({ state, escalatedAt: plan?.escalatedAt ?? null }), fileBy: d.fileBy, openUntil: d.openUntil, escalateBy: d.escalateBy,
    };
  });
}

/**
 * Missing EODs in the last week whose turn is this member's (S.No. 230): the immediate senior first, one level up
 * when still not filed in time, the administrators last.
 */
export async function toEscalate(ctx: AppContext) {
  const today = todayDateOnly(ctx.organization.timezone);
  const subjects = await ruleSubjects(ctx.organization.id);
  const mine = await prisma.dailyPlan.findMany({
    where: {
      organizationId: ctx.organization.id, planDate: { gte: addDays(today, -7), lt: today }, eodSubmittedAt: null, eodLevelAt: { not: null }, employeeId: { not: ctx.employee?.id ?? NO_EMPLOYEE },
      OR: [...(ctx.employee ? [{ eodToldEmployeeId: ctx.employee.id }] : []), ...(can(ctx, "org.manage") ? [{ eodToldEmployeeId: null }] : [])],
    },
    select: { employeeId: true, planDate: true },
  });
  const turn = new Set(mine.map((m) => `${m.employeeId}|${toIsoDate(m.planDate)}`));
  const ids = [...new Set(mine.map((m) => m.employeeId))].filter((id) => subjects.get(id)?.plans);
  if (!ids.length) return [];
  const worked = await prisma.attendanceRecord.findMany({
    where: { employeeId: { in: ids }, attendanceDate: { gte: addDays(today, -7), lt: today }, status: { in: ["PRESENT", "HALF_DAY"] } },
    select: { employeeId: true, attendanceDate: true },
  });
  const days = [...new Set(worked.map((w) => toIsoDate(w.attendanceDate)))].sort();
  const out: (TeamPlanRow & { date: string })[] = [];
  for (const iso of days) {
    const who = worked.filter((w) => toIsoDate(w.attendanceDate) === iso).map((w) => w.employeeId);
    for (const r of await plansFor(ctx.organization.id, ctx.organization.timezone, who.filter((id) => turn.has(`${id}|${iso}`)), iso)) if (needsEscalation({ state: r.state, escalatedAt: null })) out.push({ ...r, date: iso });
  }
  return out;
}

// ---------------------------------------------------------------- fines (§2)

export type Fines = { eodMissed: string[]; leadMissed: { employee: string; date: string }[]; amount: number };

/**
 * Fines for days worked in a month: ₹100 for each EOD not filed by 1 hour after the next working morning's mark-in,
 * and ₹200 to the Team Lead (the first person someone reports to) for each one still missing and
 * not escalated by the end of that next day.
 */
export async function finesForMonth(organizationId: string, tz: string, month: string, policy?: Policy): Promise<Map<string, Fines>> {
  const p = policy ?? (await getPolicy(organizationId));
  const { start, end } = monthRange(`${month}-01`);
  const subjects = await ruleSubjects(organizationId);
  const ids = [...subjects.values()].filter((s) => s.plans).map((s) => s.employeeId);
  const out = new Map<string, Fines>();
  const get = (id: string) => out.get(id) ?? out.set(id, { eodMissed: [], leadMissed: [], amount: 0 }).get(id)!;
  if (!ids.length) return out;
  const [records, plans, holidays, employees, leads] = await Promise.all([
    prisma.attendanceRecord.findMany({ where: { employeeId: { in: ids }, attendanceDate: { gte: start, lte: end }, status: { in: ["PRESENT", "HALF_DAY"] } }, select: { employeeId: true, attendanceDate: true, scheduledStart: true, scheduledEnd: true } }),
    prisma.dailyPlan.findMany({ where: { employeeId: { in: ids }, planDate: { gte: start, lte: end } }, select: { employeeId: true, planDate: true, eodSubmittedAt: true, escalatedAt: true } }),
    holidaySet(organizationId, start, addDays(end, 14)),
    prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true } }),
    leadsOf(ids),
  ]);
  const now = new Date();
  const ins = await markInsBetween(ids, start, addDays(end, 14));
  const empBy = new Map(employees.map((e) => [e.id, e]));
  const planBy = new Map(plans.map((x) => [`${x.employeeId}|${toIsoDate(x.planDate)}`, x]));
  for (const r of records) {
    const e = empBy.get(r.employeeId);
    if (!e) continue;
    const iso = toIsoDate(r.attendanceDate);
    const plan = planBy.get(`${r.employeeId}|${iso}`);
    const d = eodDeadlines(iso, holidays, scheduleOf(p, e, r).start, hhmmToMinutes(p.row.officeEnd), tz, markInAfter(ins, r.employeeId, iso, holidays));
    const state = eodState({ day: iso, worked: true, submittedAt: plan?.eodSubmittedAt ?? null, fileBy: d.fileBy, openUntil: d.openUntil, now });
    if (!personFined(state)) continue;
    const f = get(r.employeeId);
    f.eodMissed.push(iso);
    f.amount += p.row.eodPenaltyRupees;
    const lead = leads.get(r.employeeId)?.[0];
    if (lead && leadFined({ state, submittedAt: plan?.eodSubmittedAt ?? null, escalatedAt: plan?.escalatedAt ?? null, escalateBy: d.escalateBy, now })) {
      const lf = get(lead);
      lf.leadMissed.push({ employee: nameOf(e), date: iso });
      lf.amount += p.row.leadPenaltyRupees;
    }
  }
  return out;
}

// ---------------------------------------------------------------- automatic flags (§2)

/**
 * From the scheduled call: (1) after 10:30, people at work without a morning plan are flagged to
 * them and their Team Lead; (2) once the EOD deadline has passed, a missing EOD is flagged to the
 * person (fine) and their Team Lead (escalate today). Each flag is sent once (claimed on the row).
 */
export async function sweepPlanFlags(organizationId: string, tz: string) {
  const now = new Date();
  const today = todayDateOnly(tz);
  const iso = toIsoDate(today);
  const [policy, subjects, holidays] = await Promise.all([getPolicy(organizationId), ruleSubjects(organizationId), holidaySet(organizationId, addDays(today, -10), addDays(today, 7))]);
  const ids = [...subjects.values()].filter((s) => s.plans).map((s) => s.employeeId);
  if (!ids.length) return { plans: 0, eods: 0, approvals: 0 };
  const names = new Map((await prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } })).map((e) => [e.id, nameOf(e)]));
  // One level only (S.No. 230): each person's immediate senior; sweepEodLevels takes a missing report further up.
  const leads = await immediateSeniors(organizationId, ids);
  const byLead = new Map<string, { plans: string[]; eods: string[] }>();
  const orphan = { plans: [] as string[], eods: [] as string[] };
  const tell = (empId: string, key: "plans" | "eods", text: string) => {
    const l = leads.get(empId);
    if (!l?.length) orphan[key].push(text);
    for (const m of l ?? []) {
      const b = byLead.get(m) ?? { plans: [], eods: [] };
      b[key].push(text);
      byLead.set(m, b);
    }
  };
  let plansFlagged = 0;
  let eodsFlagged = 0;

  // 1. Morning plan missing at 10:30.
  if (planRuleApplies(iso) && !isOffDay(iso, holidays) && now >= zonedDateTime(iso, hhmmToMinutes(policy.row.morningPlanBy), tz)) {
    const present = await prisma.attendanceRecord.findMany({ where: { employeeId: { in: ids }, attendanceDate: today, timeIn: { not: null } }, select: { employeeId: true } });
    for (const { employeeId } of present) {
      const plan = await prisma.dailyPlan.upsert({ where: { employeeId_planDate: { employeeId, planDate: today } }, update: {}, create: { organizationId, employeeId, planDate: today } });
      if (plan.planSubmittedAt || plan.planFlaggedAt) continue;
      const claimed = await prisma.dailyPlan.updateMany({ where: { id: plan.id, planFlaggedAt: null, planSubmittedAt: null }, data: { planFlaggedAt: now } });
      if (claimed.count !== 1) continue;
      plansFlagged++;
      await prisma.$transaction((tx) => notifyEmployees(tx, organizationId, [employeeId], {
        type: "daily_plan.missing", title: `Your morning plan was due by ${policy.row.morningPlanBy}`, body: "Enter today's tasks now; your Team Lead has been told it is missing.", link: "/app/timesheet?tab=plan",
      }));
      tell(employeeId, "plans", names.get(employeeId) ?? "—");
    }
  }

  // 2. EOD not filed within 1 hour of the next working morning's mark-in (last 7 days).
  const worked = await prisma.attendanceRecord.findMany({
    where: { employeeId: { in: ids }, attendanceDate: { gte: addDays(today, -7), lt: today }, status: { in: ["PRESENT", "HALF_DAY"] } },
    select: { employeeId: true, attendanceDate: true, scheduledStart: true, scheduledEnd: true, employee: { select: { attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true } } },
  });
  const ins = await markInsBetween([...new Set(worked.map((w) => w.employeeId))], addDays(today, -7), today);
  for (const r of worked) {
    const day = toIsoDate(r.attendanceDate);
    if (!eodRuleApplies(day)) continue;
    const d = eodDeadlines(day, holidays, scheduleOf(policy, r.employee, r).start, hhmmToMinutes(policy.row.officeEnd), tz, markInAfter(ins, r.employeeId, day, holidays));
    if (now <= d.openUntil) continue;
    const plan = await prisma.dailyPlan.upsert({ where: { employeeId_planDate: { employeeId: r.employeeId, planDate: r.attendanceDate } }, update: {}, create: { organizationId, employeeId: r.employeeId, planDate: r.attendanceDate } });
    if (plan.eodSubmittedAt || plan.eodFlaggedAt) continue;
    const claimed = await prisma.dailyPlan.updateMany({ where: { id: plan.id, eodFlaggedAt: null, eodSubmittedAt: null }, data: { eodFlaggedAt: now } });
    if (claimed.count !== 1) continue;
    eodsFlagged++;
    await prisma.$transaction((tx) => notifyEmployees(tx, organizationId, [r.employeeId], {
      type: "daily_plan.eod_missing",
      title: `EOD report for ${formatDate(r.attendanceDate)} not filed`,
      body: `It had to be filed within 1 hour of marking in this morning. A fine of ₹${policy.row.eodPenaltyRupees} applies. File it now.`,
      link: `/app/timesheet?tab=plan&date=${day}`,
    }));
    tell(r.employeeId, "eods", `${names.get(r.employeeId) ?? "—"} (${formatDate(r.attendanceDate)})`);
  }

  // 3. Morning plans sent but not approved by the set time (tracker S.No. 175): the approver is reminded once.
  let approvalsReminded = 0;
  if (now >= zonedDateTime(iso, hhmmToMinutes(policy.row.planApprovalRemindAt), tz)) {
    const waiting = await prisma.dailyPlan.findMany({
      where: { organizationId, employeeId: { in: ids }, planDate: today, planSubmittedAt: { not: null }, approvedAt: null, approvalRemindedAt: null },
      select: { id: true, employeeId: true, planSubmittedAt: true },
    });
    const byApprover = new Map<string | null, string[]>();
    for (const p of waiting) {
      const claimed = await prisma.dailyPlan.updateMany({ where: { id: p.id, approvedAt: null, approvalRemindedAt: null }, data: { approvalRemindedAt: now } });
      if (claimed.count !== 1) continue;
      approvalsReminded++;
      const l = leads.get(p.employeeId);
      for (const m of l?.length ? l : [null]) byApprover.set(m, [...(byApprover.get(m) ?? []), names.get(p.employeeId) ?? "—"]);
    }
    if (byApprover.size) {
      await prisma.$transaction(async (tx) => {
        for (const [lead, people] of byApprover) {
          const n = {
            type: "daily_plan.approval_pending",
            title: people.length === 1 ? `Morning plan waiting for your approval: ${people[0]}` : `${people.length} morning plans waiting for your approval`,
            body: `Not approved by ${policy.row.planApprovalRemindAt}. ${people.join(", ")}`,
            link: `/app/timesheet?tab=team-plans&date=${iso}`,
          };
          if (lead) await notifyEmployees(tx, organizationId, [lead], n);
          else await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], n);
        }
      });
    }
  }

  if (plansFlagged || eodsFlagged) {
    await prisma.$transaction(async (tx) => {
      const send = async (lead: string | null, b: { plans: string[]; eods: string[] }) => {
        const notes = [
          b.plans.length && { type: "daily_plan.missing_team", title: b.plans.length === 1 ? `No morning plan yet: ${b.plans[0]}` : `${b.plans.length} people have no morning plan yet`, body: b.plans.join(", "), link: `/app/timesheet?tab=team-plans&date=${iso}` },
          b.eods.length && { type: "daily_plan.eod_missing_team", title: b.eods.length === 1 ? `EOD not filed: ${b.eods[0]}` : `${b.eods.length} EOD reports not filed`, body: `Tell them to update it and escalate today, or a ₹${policy.row.leadPenaltyRupees} fine applies to you. ${b.eods.join(", ")}`, link: "/app/timesheet?tab=team-plans" },
        ].filter((x): x is { type: string; title: string; body: string; link: string } => !!x);
        for (const n of notes) {
          if (lead) await notifyEmployees(tx, organizationId, [lead], n);
          else await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], n);
        }
      };
      for (const [lead, b] of byLead) await send(lead, b);
      if (orphan.plans.length || orphan.eods.length) await send(null, orphan);
    });
  }
  return { plans: plansFlagged, eods: eodsFlagged, approvals: approvalsReminded };
}

/** The member's own plan state today (dashboard, attendance page). */
export async function myPlanStatus(ctx: AppContext) {
  if (!plansApplyTo(ctx)) return null;
  const tz = ctx.organization.timezone;
  const today = todayDateOnly(tz);
  const me = ctx.employee?.id ?? NO_EMPLOYEE;
  const [todayView, lastWorked] = await Promise.all([
    dayView(ctx, me, toIsoDate(today)),
    prisma.attendanceRecord.findFirst({ where: { employeeId: me, attendanceDate: { lt: today, gte: addDays(today, -7) }, status: { in: ["PRESENT", "HALF_DAY"] } }, orderBy: { attendanceDate: "desc" }, select: { attendanceDate: true } }),
  ]);
  const previous = lastWorked ? await dayView(ctx, me, toIsoDate(lastWorked.attendanceDate)) : null;
  return { today: todayView, previous: previous && (previous.state === "DUE" || previous.state === "MISSED") ? { iso: toIsoDate(lastWorked!.attendanceDate), view: previous } : null };
}
