import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zOptionalText } from "@/lib/actions";
import { dateOnly, hhmmToMinutes, isoDateInTz, zonedDateTime } from "@/lib/dates";
import { halfDay, remarkProblem, REVIEW_LABEL, type HalfDay } from "@/lib/domain/midday-review";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { teamPlans, type PlanWithItems, type TeamPlanRow } from "./daily-plans";
import { notifyEmployees, notifyRoles } from "./notifications";
import { syncTodo } from "./plan-timer";
import { actsAsLeadFor, getPolicy, holidaySet, isOffDay, ruleSubjects } from "./office-rules";
import { immediateSeniors } from "./request-routing";

// Post-lunch review (client, 21 Dec 2026): when lunch ends the ERP tells every Team Lead who is at work in their
// team; they check the first half of the day of each person in Timesheet → Post-lunch review. No fine is attached.

const TYPE = "midday.review";
const LINK = "/app/timesheet?tab=midday";
/** After this long past lunch the reminder is no use any more (the ERP was down, or a firm starts late). */
const NOTIFY_FOR_MINUTES = 180;

export const middaySchema = z.object({
  outcome: z.enum(["ON_TRACK", "ATTENTION"], { message: "Choose On track or Needs attention" }),
  remark: zOptionalText(1000),
});

const linesOf = (plan: PlanWithItems | null) => (plan?.items ?? []).map((i) => ({ status: i.status, startedAt: i.startedAt, workedMinutes: i.workedMinutes, taskStatus: i.linkedTask?.status ?? null }));

type Review = { outcome: string; remark: string | null; reviewedAt: Date; by: string | null; doneCount: number; workingCount: number; notStarted: number };
export type MiddayRow = { person: TeamPlanRow; half: HalfDay; review: Review | null; escalated: number };

const toReview = (r: { outcome: string; remark: string | null; reviewedAt: Date; reviewedBy: { name: string } | null; doneCount: number; workingCount: number; notStarted: number }): Review =>
  ({ outcome: r.outcome, remark: r.remark, reviewedAt: r.reviewedAt, by: r.reviewedBy?.name ?? null, doneCount: r.doneCount, workingCount: r.workingCount, notStarted: r.notStarted });

/** From when the review of a day is open: the end of the firm's lunch. */
export async function middayOpensAt(organizationId: string, tz: string, iso: string) {
  return zonedDateTime(iso, hhmmToMinutes((await getPolicy(organizationId)).row.lunchEnd), tz);
}

/** Everyone of the lead's team at work that day, with the first half of their day and its review. */
export async function middayRows(ctx: AppContext, iso: string, onlyMine: boolean, fill = false): Promise<MiddayRow[]> {
  let team = await teamPlans(ctx, iso, onlyMine);
  // Someone who has not opened their list yet, or was given work a minute ago: it is filled now (review page only).
  if (fill && !ctx.viewOnly && iso === isoDateInTz(new Date(), ctx.organization.timezone)) {
    const added = await Promise.all(team.filter((r) => r.worked && !r.plan?.items.length).map((r) => syncTodo({ organizationId: ctx.organization.id, tz: ctx.organization.timezone, employeeId: r.employee.id })));
    if (added.some((n) => n > 0)) team = await teamPlans(ctx, iso, onlyMine);
  }
  const ids = team.map((r) => r.employee.id);
  const [reviews, escalations] = await Promise.all([
    prisma.middayReview.findMany({ where: { employeeId: { in: ids }, reviewDate: dateOnly(iso) }, include: { reviewedBy: { select: { name: true } } } }),
    prisma.taskEscalation.groupBy({ by: ["employeeId"], where: { employeeId: { in: ids }, status: "PENDING" }, _count: { _all: true } }),
  ]);
  const now = new Date();
  return team
    .map((person) => {
      const r = reviews.find((x) => x.employeeId === person.employee.id);
      return { person, half: halfDay(linesOf(person.plan), now), review: r ? toReview(r) : null, escalated: escalations.find((e) => e.employeeId === person.employee.id)?._count._all ?? 0 };
    })
    .filter((r) => r.person.worked || r.review);
}

/** How many people's first half still waits for this lead's review now (0 before lunch ends). */
export async function middayWaiting(ctx: AppContext, onlyMine: boolean): Promise<number> {
  const iso = isoDateInTz(new Date(), ctx.organization.timezone);
  if (new Date() < (await middayOpensAt(ctx.organization.id, ctx.organization.timezone, iso))) return 0;
  return (await middayRows(ctx, iso, onlyMine)).filter((r) => !r.review && r.person.worked).length;
}

export async function saveMiddayReview(ctx: AppContext, employeeId: string, v: z.infer<typeof middaySchema>): Promise<string> {
  if (!(await actsAsLeadFor(ctx, employeeId))) throw new BusinessRuleError("You can review only the people who report to you.");
  const problem = remarkProblem(v.outcome, v.remark);
  if (problem) throw new BusinessRuleError(problem);
  const tz = ctx.organization.timezone;
  const iso = isoDateInTz(new Date(), tz);
  await assertOpen(ctx, iso);
  const person = await prisma.employee.findFirst({
    where: { id: employeeId, organizationId: ctx.organization.id },
    select: { firstName: true, dailyPlans: { where: { planDate: dateOnly(iso) }, select: { items: { select: { status: true, startedAt: true, workedMinutes: true, linkedTask: { select: { status: true } } } } } } },
  });
  if (!person) throw new BusinessRuleError("Employee not found.");
  const half = halfDay((person.dailyPlans[0]?.items ?? []).map((i) => ({ ...i, taskStatus: i.linkedTask?.status ?? null })), new Date());
  await write(ctx, iso, [{ employeeId, half }], v.outcome, v.remark ?? null);
  return `${person.firstName}: ${REVIEW_LABEL[v.outcome].toLowerCase()}. ${v.outcome === "ATTENTION" || v.remark ? "They were told." : "Saved."}`;
}

/** Everyone still waiting is on track: one press for a team that is doing fine. */
export async function markAllOnTrack(ctx: AppContext, onlyMine: boolean): Promise<number> {
  const iso = isoDateInTz(new Date(), ctx.organization.timezone);
  await assertOpen(ctx, iso);
  const rows = (await middayRows(ctx, iso, onlyMine)).filter((r) => !r.review && r.person.worked);
  if (rows.length) await write(ctx, iso, rows.map((r) => ({ employeeId: r.person.employee.id, half: r.half })), "ON_TRACK", null);
  return rows.length;
}

async function assertOpen(ctx: AppContext, iso: string) {
  if (new Date() < (await middayOpensAt(ctx.organization.id, ctx.organization.timezone, iso))) {
    throw new BusinessRuleError(`The review opens when lunch ends, at ${(await getPolicy(ctx.organization.id)).row.lunchEnd}.`);
  }
}

async function write(ctx: AppContext, iso: string, people: { employeeId: string; half: HalfDay }[], outcome: "ON_TRACK" | "ATTENTION", remark: string | null) {
  const reviewDate = dateOnly(iso);
  await prisma.$transaction(async (tx) => {
    for (const { employeeId, half } of people) {
      const data = { outcome, remark, doneCount: half.done, workingCount: half.working, notStarted: half.open + half.waiting, workedMinutes: half.minutes, reviewedById: ctx.user.id, reviewedAt: new Date() };
      const r = await tx.middayReview.upsert({ where: { employeeId_reviewDate: { employeeId, reviewDate } }, update: data, create: { organizationId: ctx.organization.id, employeeId, reviewDate, ...data } });
      await audit(tx, ctx, "midday_review.saved", "midday_review", r.id, { outcome });
    }
    if (outcome === "ATTENTION" || remark) {
      await notifyEmployees(tx, ctx.organization.id, people.map((p) => p.employeeId), {
        type: "midday.reviewed", title: `Post-lunch review: ${REVIEW_LABEL[outcome].toLowerCase()}`, body: remark ? `${ctx.user.name}: ${remark}` : undefined, link: "/app/timesheet?tab=plan",
      });
    }
  }, { timeout: 30_000 });
}

/** The person's own review of a day (their plan page). */
export async function myMiddayReview(employeeId: string, iso: string): Promise<Review | null> {
  const r = await prisma.middayReview.findUnique({ where: { employeeId_reviewDate: { employeeId, reviewDate: dateOnly(iso) } }, include: { reviewedBy: { select: { name: true } } } });
  return r && toReview(r);
}

/** From the scheduled call, once a day when lunch ends: each Team Lead is asked to review their people at work. */
export async function notifyMiddayReviews(organizationId: string, tz: string, now = new Date()): Promise<number> {
  const iso = isoDateInTz(now, tz);
  const opens = await middayOpensAt(organizationId, tz, iso);
  if (now < opens || now.getTime() > opens.getTime() + NOTIFY_FOR_MINUTES * 60_000) return 0;
  const day = dateOnly(iso);
  if (isOffDay(iso, await holidaySet(organizationId, day, day))) return 0;
  if (await prisma.notification.findFirst({ where: { organizationId, type: TYPE, createdAt: { gte: zonedDateTime(iso, 0, tz) } }, select: { id: true } })) return 0;
  const subjects = [...(await ruleSubjects(organizationId)).values()].filter((s) => s.plans).map((s) => s.employeeId);
  const present = await prisma.attendanceRecord.findMany({
    where: { organizationId, attendanceDate: day, timeIn: { not: null }, status: { in: ["PRESENT", "HALF_DAY"] }, employeeId: { in: subjects } },
    select: { employeeId: true, employee: { select: { firstName: true, dailyPlans: { where: { planDate: day }, select: { items: { select: { status: true, startedAt: true, workedMinutes: true, linkedTask: { select: { status: true } } } } } } } } },
  });
  if (!present.length) return 0;
  const leads = await immediateSeniors(organizationId, present.map((p) => p.employeeId));
  const active = new Set((await prisma.organizationMembership.findMany({ where: { organizationId, status: "ACTIVE", employeeId: { in: [...new Set([...leads.values()].flat())] } }, select: { employeeId: true } })).map((m) => m.employeeId!));
  const byLead = new Map<string, string[]>();
  for (const p of present) {
    const h = halfDay((p.employee.dailyPlans[0]?.items ?? []).map((i) => ({ ...i, taskStatus: i.linkedTask?.status ?? null })), now);
    const all = h.done + h.working + h.waiting + h.open;
    const line = `${p.employee.firstName} ${all ? `${h.done} of ${all} done` : "no work listed"}`;
    const mine = (leads.get(p.employeeId) ?? []).filter((l) => active.has(l));
    for (const l of mine.length ? mine : ["ADMINS"]) byLead.set(l, [...(byLead.get(l) ?? []), line]);
  }
  await prisma.$transaction(async (tx) => {
    for (const [lead, people] of byLead) {
      const note = {
        type: TYPE,
        title: `Post-lunch review: ${people.length} ${people.length === 1 ? "person" : "people"} to check`,
        body: `${people.slice(0, 8).join(" · ")}${people.length > 8 ? ` and ${people.length - 8} more` : ""}`,
        link: lead === "ADMINS" ? `${LINK}&scope=all` : LINK,
      };
      if (lead === "ADMINS") await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], note);
      else await notifyEmployees(tx, organizationId, [lead], note);
    }
  }, { timeout: 30_000 });
  return byLead.size;
}
