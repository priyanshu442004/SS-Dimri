import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zOptionalText } from "@/lib/actions";
import { hhmmToMinutes, todayDateOnly } from "@/lib/dates";
import { daySchedule, hhmm, TEAM_WORDS, teamOf, TEAMS, WORK_LOCATION_WORDS, WORK_LOCATIONS, type Schedule, type ScheduleOwner } from "@/lib/domain/attendance-policy";
import { lunchAllowanceMinutes } from "@/lib/domain/attendance-extras";
import type { AppContext } from "@/lib/session";
import { can } from "@/lib/permissions";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";
import { actsAsLeadFor, getPolicy, leadScopeIds, scheduleOf, type Policy } from "./office-rules";

// What the Team Lead fixes in the ERP:
//   the person's team (2 Dec 2026), which decides their hours — Backend team: office hours; Outsourcing
//      team: 9 hours from the client's opening time; Multi-client visit team: office hours, 8 h 30 min
//      on a day at a client;
//   for the outsourcing team, the client and its opening (reporting) time;
//   where each person may mark in — office, client office, client visit, one or more (26 Nov 2026);
//   §7 a lunch moved for urgent work (still 30 minutes at most).

const time = z.string().regex(/^\d{2}:\d{2}$/, "Enter a time");

export const scheduleSchema = z.object({
  employeeId: z.uuid("Choose the team member"),
  team: z.enum(TEAMS, { error: "Choose the team" }),
  /** Where they may mark in (26 Nov 2026: more than one may be ticked). */
  "places[]": z.array(z.enum(WORK_LOCATIONS), { error: "Tick where they mark in" }).min(1, "Tick where they mark in"),
  siteReportingTime: time.optional(),
  siteName: zOptionalText(200),
});

export async function setSchedule(ctx: AppContext, v: z.infer<typeof scheduleSchema>) {
  if (!(await actsAsLeadFor(ctx, v.employeeId))) throw new BusinessRuleError("You can set the schedule only for people who report to you.");
  const emp = await prisma.employee.findFirst({ where: { id: v.employeeId, organizationId: ctx.organization.id }, select: { id: true, firstName: true, lastName: true } });
  if (!emp) throw new BusinessRuleError("Team member not found.");
  const policy = await getPolicy(ctx.organization.id);
  const places = WORK_LOCATIONS.filter((l) => v["places[]"].includes(l));
  const outsourcing = v.team === "ONSITE";
  const isDriver = v.team === "DRIVER";
  // Driver policy (3 Dec 2026): only Admin / Management set or change a driver's timing.
  const current = await prisma.employee.findFirst({ where: { id: v.employeeId, organizationId: ctx.organization.id }, select: { attendanceProfile: true } });
  if ((isDriver || current?.attendanceProfile === "DRIVER") && !can(ctx, "attendance.reporting_time")) {
    throw new BusinessRuleError("Only an administrator can set or change a driver's timing.");
  }
  if (isDriver && v.siteReportingTime) {
    const start = hhmmToMinutes(v.siteReportingTime);
    if (start < 4 * 60 || start > 14 * 60) throw new BusinessRuleError("Choose a reporting time between 04:00 and 14:00.");
  }
  if (outsourcing) {
    if (!v.siteName?.trim()) throw new BusinessRuleError("Enter the client they work at.");
    if (!v.siteReportingTime) throw new BusinessRuleError("Enter the client's opening time.");
    const start = hhmmToMinutes(v.siteReportingTime);
    if (start < 6 * 60 || start > 14 * 60) throw new BusinessRuleError("Choose an opening time between 06:00 and 14:00.");
    if (start + policy.times.onsiteRequiredMinutes > 23 * 60 + 59) throw new BusinessRuleError("The day would end after midnight. Choose an earlier time.");
  }
  const owner = { attendanceProfile: v.team, siteReportingTime: outsourcing ? v.siteReportingTime! : isDriver ? v.siteReportingTime ?? null : null };
  await prisma.$transaction(async (tx) => {
    await tx.employee.update({
      where: { id: emp.id },
      data: {
        attendanceProfile: v.team,
        siteReportingTime: owner.siteReportingTime,
        siteName: outsourcing ? v.siteName!.trim() : null,
        siteDayMinutes: null,
        allowedWorkLocations: places,
      },
    });
    await audit(tx, ctx, "attendance.schedule_set", "employee", emp.id);
    await notifyEmployees(tx, ctx.organization.id, [emp.id], {
      type: "attendance.schedule",
      title: `Your team: ${TEAM_WORDS[v.team]}${outsourcing ? ` at ${v.siteName!.trim()}` : ""}`,
      body: `${dayText(policy, owner)}. You mark in at: ${places.map((l) => WORK_LOCATION_WORDS[l]).join(", ")}. Set by ${ctx.user.name}; it applies from your next mark-in.`,
      link: "/app/attendance",
    });
  });
  return `${emp.firstName} ${emp.lastName ?? ""}`.trim();
}

/** "09:30–18:30 (9 h), grace till 09:45" — and the client day too for the multi-client visit team. */
export function dayText(policy: Policy, owner: ScheduleOwner): string {
  const span = (s: Schedule) => `${hhmm(s.start)}–${hhmm(s.end)} (${Math.round(((s.end - s.start) / 60) * 100) / 100} h)`;
  const usual = daySchedule(policy.times, owner);
  if (teamOf(owner.attendanceProfile) !== "MULTI_CLIENT") return `${span(usual)}, grace till ${hhmm(usual.graceUntil)}`;
  return `At the office ${span(usual)}; a day marked in or out at a client ${span(daySchedule(policy.times, owner, { inLocation: "CLIENT_VISIT" }))}. Grace till ${hhmm(usual.graceUntil)}`;
}

/** People whose schedule this member sets, with their current timing. */
export async function scheduleRows(ctx: AppContext) {
  const scope = await leadScopeIds(ctx);
  if (scope !== "ALL" && !scope.length) return [];
  const [policy, employees, records] = await Promise.all([
    getPolicy(ctx.organization.id),
    prisma.employee.findMany({
      where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" }, id: scope === "ALL" ? { not: ctx.employee?.id ?? undefined } : { in: scope } },
      orderBy: { firstName: "asc" },
      select: { id: true, firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true, siteName: true, allowedWorkLocations: true, designation: { select: { name: true } } },
    }),
    prisma.attendanceRecord.findMany({ where: { organizationId: ctx.organization.id, attendanceDate: todayDateOnly(ctx.organization.timezone) }, select: { employeeId: true, timeIn: true, timeOut: true, lunchOutAt: true, lunchShiftedTo: true } }),
  ]);
  return employees.map((e) => ({ ...e, schedule: scheduleOf(policy, e), today: records.find((r) => r.employeeId === e.id) ?? null }));
}

export const lunchShiftSchema = z.object({ employeeId: z.uuid("Choose the team member"), lunchAt: time });

/** §7: move today's lunch for urgent work. The length stays the policy's (30 minutes). */
export async function shiftLunch(ctx: AppContext, v: z.infer<typeof lunchShiftSchema>) {
  if (!(await actsAsLeadFor(ctx, v.employeeId))) throw new BusinessRuleError("You can shift lunch only for people who report to you.");
  const policy = await getPolicy(ctx.organization.id);
  const day = todayDateOnly(ctx.organization.timezone);
  const rec = await prisma.attendanceRecord.findFirst({ where: { organizationId: ctx.organization.id, employeeId: v.employeeId, attendanceDate: day }, include: { employee: { select: { firstName: true } } } });
  if (!rec?.timeIn) throw new BusinessRuleError("They have not marked in today.");
  if (rec.timeOut) throw new BusinessRuleError("They have already marked out today.");
  if (rec.lunchOutAt) throw new BusinessRuleError("They have already taken lunch today.");
  const len = lunchAllowanceMinutes(policy.row.lunchStart, policy.row.lunchEnd);
  await prisma.$transaction(async (tx) => {
    await tx.attendanceRecord.update({ where: { id: rec.id }, data: { lunchShiftedTo: v.lunchAt } });
    await audit(tx, ctx, "attendance.lunch_shifted", "attendance_record", rec.id);
    await notifyEmployees(tx, ctx.organization.id, [v.employeeId], {
      type: "attendance.lunch_shifted",
      title: `Lunch today moved to ${v.lunchAt}–${hhmm(hhmmToMinutes(v.lunchAt) + len)}`,
      body: `Moved by ${ctx.user.name} for urgent work. Lunch stays ${len} minutes.`,
      link: "/app/attendance",
    });
  });
  return rec.employee.firstName;
}
