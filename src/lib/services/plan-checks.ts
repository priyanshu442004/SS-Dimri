import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zOptionalText } from "@/lib/actions";
import { dateOnly, formatTime, hhmmToMinutes, isoDateInTz, toIsoDate, zonedDateTime } from "@/lib/dates";
import { halfDay } from "@/lib/domain/midday-review";
import { checkState, PLAN_CHECKS_FROM, PROGRESS_OPENS_MINUTES, PROGRESS_REMIND_FOR_MINUTES, type CheckState } from "@/lib/domain/plan-checks";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees, notifyRoles } from "./notifications";
import { getPolicy, holidaySet, isOffDay, plansApplyTo, ruleSubjects } from "./office-rules";
import { immediateSeniors } from "./request-routing";

// Morning plan checked twice a day (client, 23 Dec 2026, S.No. 208): at 10:00 is the plan sent, at 2:00 pm is the
// progress updated. At both times the member and the Team Lead are reminded once; Timesheet → Team plans shows who
// has and who has not updated.

const MORNING_TEAM = "daily_plan.check_team";
const PROGRESS_TEAM = "daily_plan.progress_team";

/** The two check times of a day. */
export async function checkTimes(organizationId: string, tz: string, iso: string) {
  const { row } = await getPolicy(organizationId);
  const at = (hhmm: string) => zonedDateTime(iso, hhmmToMinutes(hhmm), tz);
  const progress = at(row.progressCheckAt);
  return { morning: at(row.planCheckAt), planBy: at(row.morningPlanBy), progress, progressOpens: new Date(progress.getTime() - PROGRESS_OPENS_MINUTES * 60_000), label: { morning: row.planCheckAt, progress: row.progressCheckAt, planBy: row.morningPlanBy } };
}

export type CheckRow = { employeeId: string; name: string; morning: CheckState; planAt: Date | null; progress: CheckState; progressAt: Date | null; note: string | null };

/** Both checks of these people on one day. */
export async function checksOf(organizationId: string, tz: string, employeeIds: string[], iso: string, now = new Date()): Promise<Map<string, CheckRow>> {
  if (!employeeIds.length || iso < PLAN_CHECKS_FROM) return new Map();
  const day = dateOnly(iso);
  const [times, records, plans, people] = await Promise.all([
    checkTimes(organizationId, tz, iso),
    prisma.attendanceRecord.findMany({ where: { employeeId: { in: employeeIds }, attendanceDate: day, status: { in: ["PRESENT", "HALF_DAY"] } }, select: { employeeId: true, timeIn: true, timeOut: true } }),
    prisma.dailyPlan.findMany({ where: { employeeId: { in: employeeIds }, planDate: day }, select: { employeeId: true, planSubmittedAt: true, progressAt: true, progressNote: true, eodSubmittedAt: true } }),
    prisma.employee.findMany({ where: { id: { in: employeeIds } }, select: { id: true, firstName: true, lastName: true } }),
  ]);
  return new Map(people.map((e) => {
    const r = records.find((x) => x.employeeId === e.id);
    const p = plans.find((x) => x.employeeId === e.id);
    const who = { timeIn: r?.timeIn ?? null, timeOut: r?.timeOut ?? null, now };
    const progress = checkState({ ...who, checkAt: times.progress, sentAt: p?.progressAt ?? null });
    return [e.id, {
      employeeId: e.id, name: `${e.firstName} ${e.lastName ?? ""}`.trim(), planAt: p?.planSubmittedAt ?? null, progressAt: p?.progressAt ?? null, note: p?.progressNote ?? null,
      morning: checkState({ ...who, checkAt: times.morning, sentAt: p?.planSubmittedAt ?? null, ifLeftEarly: "asked" }),
      // An EOD report filed already says more than the 2 pm update.
      progress: progress === "MISSING" && p?.eodSubmittedAt ? "NOT_NEEDED" : progress,
    }];
  }));
}

export const progressSchema = z.object({ note: zOptionalText(1000) });

/** The member's 2 pm update: how far the day's work is, with a line on what is pending. */
export async function saveProgress(ctx: AppContext, note: string | undefined): Promise<string> {
  if (!ctx.employee || !plansApplyTo(ctx)) throw new BusinessRuleError("The progress update is for staff who fill the timesheet.");
  const tz = ctx.organization.timezone;
  const iso = isoDateInTz(new Date(), tz);
  const times = await checkTimes(ctx.organization.id, tz, iso);
  if (new Date() < times.progressOpens) throw new BusinessRuleError(`The progress update opens at ${formatTime(times.progressOpens, tz)}.`);
  const employeeId = ctx.employee.id;
  const plan = await prisma.dailyPlan.findUnique({
    where: { employeeId_planDate: { employeeId, planDate: dateOnly(iso) } },
    select: { id: true, eodSubmittedAt: true, progressAt: true, items: { select: { expectedBy: true, status: true, startedAt: true, workedMinutes: true, linkedTask: { select: { status: true } } } } },
  });
  if (!plan?.items.length) throw new BusinessRuleError("There is no work in today's plan yet. Add it to your morning plan first.");
  if (plan.eodSubmittedAt) throw new BusinessRuleError("Today's EOD report is already filed.");
  const half = halfDay(plan.items.map((i) => ({ ...i, taskStatus: i.linkedTask?.status ?? null })), new Date());
  // Work due on a later day (most compliance tasks) needs no explanation today.
  const due = halfDay(plan.items.filter((i) => !i.expectedBy || i.expectedBy <= dateOnly(iso)).map((i) => ({ ...i, taskStatus: i.linkedTask?.status ?? null })), new Date());
  const left = due.open + due.waiting;
  if (left > 0 && (note ?? "").trim().length < 4) throw new BusinessRuleError(`${left} ${left === 1 ? "line" : "lines"} due today not started: write in a few words what is pending and why.`);
  await prisma.$transaction(async (tx) => {
    await tx.dailyPlan.update({ where: { id: plan.id }, data: { progressAt: plan.progressAt ?? new Date(), progressNote: note ?? null } });
    await audit(tx, ctx, "daily_plan.progress", "daily_plan", plan.id, { done: half.done, left });
  });
  return plan.progressAt ? "Progress update changed." : "Progress update sent. Your Team Lead sees it.";
}

const listed = (names: string[]) => (names.length > 12 ? `${names.slice(0, 12).join(", ")} and ${names.length - 12} more` : names.join(", "));

/** From the scheduled call: at each check time the people at work who have not updated are reminded, and their Team Leads told who has and has not. */
export async function sweepPlanChecks(organizationId: string, tz: string, now = new Date()): Promise<{ morning: number; progress: number }> {
  const out = { morning: 0, progress: 0 };
  const iso = isoDateInTz(now, tz);
  if (iso < PLAN_CHECKS_FROM) return out;
  const times = await checkTimes(organizationId, tz, iso);
  // From the "due by" time the missing-plan flag takes over (daily-plans.ts), so nobody is told twice in a minute.
  const morningOpen = now >= times.morning && now < times.planBy;
  const progressOpen = now >= times.progress && now.getTime() < times.progress.getTime() + PROGRESS_REMIND_FOR_MINUTES * 60_000;
  if (!morningOpen && !progressOpen) return out;
  const day = dateOnly(iso);
  if (isOffDay(iso, await holidaySet(organizationId, day, day))) return out;
  const ids = [...(await ruleSubjects(organizationId)).values()].filter((s) => s.plans).map((s) => s.employeeId);
  const atWork = await prisma.attendanceRecord.findMany({ where: { employeeId: { in: ids }, attendanceDate: day, timeIn: { not: null }, timeOut: null }, select: { employeeId: true } });
  if (!atWork.length) return out;
  const present = atWork.map((a) => a.employeeId);
  const rows = [...(await checksOf(organizationId, tz, present, iso, now)).values()];
  const leads = await immediateSeniors(organizationId, present);
  const midnight = zonedDateTime(iso, 0, tz);

  const run = async (which: "morning" | "progress") => {
    const missing = rows.filter((r) => r[which] === "MISSING");
    for (const r of missing) {
      const plan = await prisma.dailyPlan.upsert({ where: { employeeId_planDate: { employeeId: r.employeeId, planDate: day } }, update: {}, create: { organizationId, employeeId: r.employeeId, planDate: day }, select: { id: true } });
      const claimed = which === "morning"
        ? await prisma.dailyPlan.updateMany({ where: { id: plan.id, planRemindedAt: null, planSubmittedAt: null }, data: { planRemindedAt: now } })
        : await prisma.dailyPlan.updateMany({ where: { id: plan.id, progressRemindedAt: null, progressAt: null, eodSubmittedAt: null }, data: { progressRemindedAt: now } });
      if (claimed.count !== 1) continue;
      out[which]++;
      await prisma.$transaction((tx) => notifyEmployees(tx, organizationId, [r.employeeId], which === "morning"
        ? { type: "daily_plan.check", title: "Send your morning plan now", body: `The plans are checked at ${times.label.morning}. After ${times.label.planBy} yours is marked late.`, link: "/app/timesheet?tab=plan" }
        : { type: "daily_plan.progress", title: "Update your progress of the day", body: `The ${times.label.progress} check: say what is done and what is pending.`, link: "/app/timesheet?tab=plan#progress" }));
    }
    // Each Team Lead hears once per check who has and who has not updated.
    const type = which === "morning" ? MORNING_TEAM : PROGRESS_TEAM;
    if (await prisma.notification.findFirst({ where: { organizationId, type, createdAt: { gte: midnight } }, select: { id: true } })) return;
    const byLead = new Map<string | null, CheckRow[]>();
    for (const r of rows.filter((x) => x[which] !== "NOT_NEEDED")) for (const l of leads.get(r.employeeId)?.length ? leads.get(r.employeeId)! : [null]) byLead.set(l, [...(byLead.get(l) ?? []), r]);
    await prisma.$transaction(async (tx) => {
      for (const [lead, team] of byLead) {
        const no = team.filter((r) => r[which] === "MISSING").map((r) => r.name);
        const yes = team.filter((r) => r[which] !== "MISSING").map((r) => r.name);
        const what = which === "morning" ? "Morning plan" : "Progress update";
        const note = {
          type, title: `${what} check (${times.label[which]}): ${no.length ? `${no.length} of ${team.length} not updated` : `all ${team.length} updated`}`,
          body: [no.length && `Not updated: ${listed(no)}`, yes.length && `Updated: ${listed(yes)}`].filter(Boolean).join(". "),
          link: `/app/timesheet?tab=team-plans&date=${iso}${lead ? "" : "&scope=all"}#checks`,
        };
        if (lead) await notifyEmployees(tx, organizationId, [lead], note);
        else await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], note);
      }
    }, { timeout: 30_000 });
  };
  if (morningOpen) await run("morning");
  if (progressOpen) await run("progress");
  return out;
}

/** Days and people whose morning plan or 2 pm update was late or missing (Exception reports). */
export async function missedChecks(organizationId: string, tz: string, employeeIds: string[], from: string, to: string) {
  const days = await prisma.attendanceRecord.findMany({
    where: { employeeId: { in: employeeIds }, attendanceDate: { gte: dateOnly(from > PLAN_CHECKS_FROM ? from : PLAN_CHECKS_FROM), lte: dateOnly(to) }, timeIn: { not: null }, status: { in: ["PRESENT", "HALF_DAY"] } },
    distinct: ["attendanceDate"], select: { attendanceDate: true }, orderBy: { attendanceDate: "desc" }, take: 92,
  });
  const all = await Promise.all(days.map(async (d) => [...(await checksOf(organizationId, tz, employeeIds, toIsoDate(d.attendanceDate))).values()].map((r) => ({ ...r, date: toIsoDate(d.attendanceDate) }))));
  const bad = (s: CheckState) => s === "MISSING" || s === "LATE";
  return all.flat().filter((r) => bad(r.morning) || bad(r.progress));
}
