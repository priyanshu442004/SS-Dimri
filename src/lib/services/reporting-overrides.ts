import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate, zRequiredText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, hhmmToMinutes, todayDateOnly, toIsoDate } from "@/lib/dates";
import { daySchedule, hhmm, type ScheduleOwner } from "@/lib/domain/attendance-policy";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";
import { getPolicy } from "./office-rules";

// Driver duty & overtime policy, point 6 (client, 3 Dec 2026): when someone — usually a driver — reports
// late because of late-night duty or work given the previous day, Admin / Management may move that day's
// reporting time, person by person and date by date. The revised time shows on their attendance and they
// are not marked late against it. Only "attendance.reporting_time" (administrators, or someone they give it
// to) may change it; every change keeps who, when and why (here and in the audit log).

const time = z.string().regex(/^\d{2}:\d{2}$/, "Enter the reporting time");

export const overrideSchema = z.object({
  employeeId: z.uuid("Choose the person"),
  workDate: zIsoDate,
  reportingTime: time,
  reason: zRequiredText(500),
});

/** The reporting time set for these people on this day (employee id → "HH:MM"). */
export async function overridesOn(organizationId: string, day: Date, employeeIds?: string[]): Promise<Map<string, string>> {
  const rows = await prisma.reportingTimeOverride.findMany({
    where: { organizationId, workDate: day, ...(employeeIds ? { employeeId: { in: employeeIds } } : {}) },
    select: { employeeId: true, reportingTime: true },
  });
  return new Map(rows.map((r) => [r.employeeId, r.reportingTime]));
}

/** The person with that day's revised reporting time attached (for the schedule of the day). */
export async function withOverride<T extends ScheduleOwner & { id: string }>(organizationId: string, e: T, day: Date): Promise<T & { reportingOverride: string | null }> {
  const o = await overridesOn(organizationId, day, [e.id]);
  return { ...e, reportingOverride: o.get(e.id) ?? null };
}

export async function setReportingOverride(ctx: AppContext, v: z.infer<typeof overrideSchema>) {
  if (!can(ctx, "attendance.reporting_time")) throw new BusinessRuleError("Only an administrator can change a reporting time.");
  const tz = ctx.organization.timezone;
  const day = dateOnly(v.workDate);
  const today = todayDateOnly(tz);
  if (day < addDays(today, -31)) throw new BusinessRuleError("Choose a date within the last month or later.");
  if (day > addDays(today, 60)) throw new BusinessRuleError("Choose a date within the next two months.");
  const start = hhmmToMinutes(v.reportingTime);
  if (start < 4 * 60 || start > 16 * 60) throw new BusinessRuleError("Choose a reporting time between 04:00 and 16:00.");
  const emp = await prisma.employee.findFirst({
    where: { id: v.employeeId, organizationId: ctx.organization.id, employmentStatus: { not: "EXITED" } },
    select: { id: true, firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true },
  });
  if (!emp) throw new BusinessRuleError("Person not found.");
  const policy = await getPolicy(ctx.organization.id);
  const [before, record] = await Promise.all([
    prisma.reportingTimeOverride.findUnique({ where: { employeeId_workDate: { employeeId: emp.id, workDate: day } } }),
    prisma.attendanceRecord.findFirst({ where: { organizationId: ctx.organization.id, employeeId: emp.id, attendanceDate: day }, orderBy: { createdAt: "desc" } }),
  ]);
  // The day keeps its usual length from the new start (a driver: 10 hours' duty).
  const s = daySchedule(policy.times, { ...emp, reportingOverride: v.reportingTime }, { inLocation: record?.workLocation, outLocation: record?.timeOutWorkLocation });
  const name = `${emp.firstName} ${emp.lastName ?? ""}`.trim();
  await prisma.$transaction(async (tx) => {
    await tx.reportingTimeOverride.upsert({
      where: { employeeId_workDate: { employeeId: emp.id, workDate: day } },
      update: { reportingTime: v.reportingTime, reason: v.reason.trim(), setById: ctx.user.id },
      create: { organizationId: ctx.organization.id, employeeId: emp.id, workDate: day, reportingTime: v.reportingTime, reason: v.reason.trim(), setById: ctx.user.id },
    });
    // Already marked (or marked Absent by the ERP before the change): the day is scored against the new time.
    if (record) {
      const undoAbsent = record.autoAbsentAt && !record.timeIn && hhmmToMinutes(hhmm(s.absentAt)) > hhmmToMinutes(policy.row.autoAbsentAt);
      if (undoAbsent) await tx.attendanceRecord.delete({ where: { id: record.id } });
      else await tx.attendanceRecord.update({ where: { id: record.id }, data: { scheduledStart: hhmm(s.start), scheduledEnd: hhmm(s.end) } });
    }
    await audit(tx, ctx, "attendance.reporting_time_set", "employee", emp.id, {
      date: v.workDate, from: before?.reportingTime ?? null, to: v.reportingTime, reason: v.reason.trim(),
    });
    await notifyEmployees(tx, ctx.organization.id, [emp.id], {
      type: "attendance.schedule",
      title: `Reporting time on ${formatDate(day)}: ${v.reportingTime}`,
      body: `${ctx.user.name} changed your reporting time for ${formatDate(day)} to ${v.reportingTime} (day ${hhmm(s.start)}–${hhmm(s.end)}). Reason: ${v.reason.trim()}. You are not marked late against this time.`,
      link: "/app/attendance",
    });
  });
  return { name, schedule: `${hhmm(s.start)}–${hhmm(s.end)}` };
}

export async function removeReportingOverride(ctx: AppContext, id: string) {
  if (!can(ctx, "attendance.reporting_time")) throw new BusinessRuleError("Only an administrator can change a reporting time.");
  const o = await prisma.reportingTimeOverride.findFirst({ where: { id, organizationId: ctx.organization.id }, include: { employee: { select: { id: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true } } } });
  if (!o) throw new BusinessRuleError("Not found.");
  const policy = await getPolicy(ctx.organization.id);
  const record = await prisma.attendanceRecord.findFirst({ where: { organizationId: ctx.organization.id, employeeId: o.employeeId, attendanceDate: o.workDate, timeIn: { not: null } } });
  const s = daySchedule(policy.times, { ...o.employee, reportingOverride: null }, { inLocation: record?.workLocation, outLocation: record?.timeOutWorkLocation });
  await prisma.$transaction(async (tx) => {
    await tx.reportingTimeOverride.delete({ where: { id: o.id } });
    if (record) await tx.attendanceRecord.update({ where: { id: record.id }, data: { scheduledStart: hhmm(s.start), scheduledEnd: hhmm(s.end) } });
    await audit(tx, ctx, "attendance.reporting_time_removed", "employee", o.employeeId, { date: toIsoDate(o.workDate), was: o.reportingTime });
    await notifyEmployees(tx, ctx.organization.id, [o.employeeId], {
      type: "attendance.schedule",
      title: `Reporting time on ${formatDate(o.workDate)} is back to ${hhmm(s.start)}`,
      body: `${ctx.user.name} removed the change made for that day.`,
      link: "/app/attendance",
    });
  });
}

/** Changes from the last 31 days and ahead, newest first, with who set them. */
export async function recentOverrides(ctx: AppContext, employeeId?: string) {
  const today = todayDateOnly(ctx.organization.timezone);
  return prisma.reportingTimeOverride.findMany({
    where: { organizationId: ctx.organization.id, workDate: { gte: addDays(today, -31) }, ...(employeeId ? { employeeId } : {}) },
    orderBy: [{ workDate: "desc" }, { updatedAt: "desc" }],
    take: 100,
    include: { employee: { select: { firstName: true, lastName: true, attendanceProfile: true } }, setBy: { select: { name: true } } },
  });
}
