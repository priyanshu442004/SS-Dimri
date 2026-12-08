import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate } from "@/lib/actions";
import { addDays, dateOnly, formatDate, formatTime, hhmmToMinutes, minutesOfDayInTz, todayDateOnly, zonedDateTime } from "@/lib/dates";
import { hhmm } from "@/lib/domain/attendance-policy";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";
import { getPolicy, scheduleOf } from "./office-rules";

// Manual correction of a day's attendance by an administrator (client, 8 Dec 2026: "provide an option for the
// admin to manually correct attendance"). Status and mark-in / mark-out times are set by hand with a reason;
// the old and new values are kept (attendance_corrections), the change is audited and the person is told.
// Everything worked out from the record (late, half day, hours, payroll) follows the corrected values.

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const optTime = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.string().regex(HHMM, "Use a time like 09:30").optional());

export const CORRECT_STATUSES = ["PRESENT", "HALF_DAY", "ABSENT", "LEAVE"] as const;
export const CORRECT_STATUS_LABEL: Record<(typeof CORRECT_STATUSES)[number], string> = { PRESENT: "Present", HALF_DAY: "Half day", ABSENT: "Absent", LEAVE: "Leave" };

export const correctionSchema = z.object({
  employeeId: z.uuid("Choose the person"),
  date: zIsoDate,
  status: z.enum(CORRECT_STATUSES, { error: "Choose the status" }),
  timeIn: optTime,
  timeOut: optTime,
  reason: z.string().trim().min(5, "Write the reason for the correction (at least 5 characters)").max(500),
});
export type CorrectionInput = z.infer<typeof correctionSchema>;

/** How far back an administrator may correct (two months: the current and the last payroll month). */
const MAX_DAYS_BACK = 62;

export const canCorrectAttendance = (ctx: AppContext) => can(ctx, "attendance.correct");

export async function correctAttendance(ctx: AppContext, v: CorrectionInput) {
  if (!canCorrectAttendance(ctx)) throw new BusinessRuleError("Only an administrator can correct attendance.");
  const tz = ctx.organization.timezone;
  const today = todayDateOnly(tz);
  const day = dateOnly(v.date);
  if (day > today) throw new BusinessRuleError("A day in the future cannot be corrected.");
  if (day < addDays(today, -MAX_DAYS_BACK)) throw new BusinessRuleError(`Only the last ${MAX_DAYS_BACK} days can be corrected.`);
  const emp = await prisma.employee.findFirst({
    where: { id: v.employeeId, organizationId: ctx.organization.id },
    select: { id: true, firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true, dateOfJoining: true },
  });
  if (!emp) throw new BusinessRuleError("Person not found.");
  if (emp.id === ctx.employee?.id && ctx.role !== "OWNER") throw new BusinessRuleError("You cannot correct your own attendance. Ask another administrator.");
  if (emp.dateOfJoining && emp.dateOfJoining > day) throw new BusinessRuleError(`${emp.firstName} joined on ${formatDate(emp.dateOfJoining)}.`);

  const worked = v.status === "PRESENT" || v.status === "HALF_DAY";
  if (worked && !v.timeIn) throw new BusinessRuleError("Enter the mark-in time for a day worked.");
  if (!worked && (v.timeIn || v.timeOut)) throw new BusinessRuleError("Leave the times empty for Absent or Leave.");
  if (v.timeOut && !v.timeIn) throw new BusinessRuleError("Enter the mark-in time too.");
  if (v.timeIn && v.timeOut && hhmmToMinutes(v.timeOut) <= hhmmToMinutes(v.timeIn)) throw new BusinessRuleError("The mark-out time must be after the mark-in time.");
  const timeIn = v.timeIn ? zonedDateTime(v.date, hhmmToMinutes(v.timeIn), tz) : null;
  const timeOut = v.timeOut ? zonedDateTime(v.date, hhmmToMinutes(v.timeOut), tz) : null;
  if (timeIn && timeIn > new Date()) throw new BusinessRuleError("The mark-in time is still to come.");
  if (timeOut && timeOut > new Date()) throw new BusinessRuleError("The mark-out time is still to come.");

  const [policy, rec] = await Promise.all([
    getPolicy(ctx.organization.id),
    prisma.attendanceRecord.findFirst({ where: { employeeId: emp.id, attendanceDate: day } }),
  ]);
  const view = (r: { status: string | null; timeIn: Date | null; timeOut: Date | null }) => ({
    status: r.status, timeIn: r.timeIn ? formatTime(r.timeIn, tz) : null, timeOut: r.timeOut ? formatTime(r.timeOut, tz) : null,
  });
  const before = rec ? view(rec) : { status: null, timeIn: null, timeOut: null };
  const after = view({ status: v.status, timeIn, timeOut });
  if (rec && before.status === after.status && before.timeIn === after.timeIn && before.timeOut === after.timeOut) {
    throw new BusinessRuleError("Nothing to change: the day already has these values.");
  }
  // The day's schedule: kept when already saved (a later schedule change never re-scores past days), else today's rules.
  const s = scheduleOf(policy, emp, rec);
  const sched = { scheduledStart: rec?.scheduledStart ?? hhmm(s.start), scheduledEnd: rec?.scheduledEnd ?? hhmm(s.end) };
  const remark = `Corrected by ${ctx.user.name ?? "an administrator"}: ${v.reason}`;
  const name = `${emp.firstName} ${emp.lastName ?? ""}`.trim();

  await prisma.$transaction(async (tx) => {
    const data = {
      status: v.status, timeIn, timeOut, autoAbsentAt: null, recordedById: ctx.user.id, ...sched,
      remarks: rec?.remarks ? `${rec.remarks}\n${remark}` : remark,
      // A day worked needs a place: an office day unless the record already says where.
      ...(worked && !rec?.workLocation ? { workLocation: "OFFICE" as const } : {}),
      ...(!worked ? { lunchOutAt: null, lunchInAt: null } : {}),
    };
    let id: string;
    if (rec) {
      const res = await tx.attendanceRecord.updateMany({ where: { id: rec.id, updatedAt: rec.updatedAt }, data });
      if (res.count !== 1) throw new BusinessRuleError("This day was changed meanwhile. Refresh the page and try again.");
      id = rec.id;
    } else {
      id = (await tx.attendanceRecord.create({ data: { organizationId: ctx.organization.id, employeeId: emp.id, attendanceDate: day, ...data } })).id;
    }
    await tx.attendanceCorrection.create({ data: { attendanceRecordId: id, actorUserId: ctx.user.id, reason: v.reason, originalValues: before, newValues: after } });
    await audit(tx, ctx, "attendance.corrected", "attendance_record", id, { employee: name, date: v.date, before, after, reason: v.reason });
    const text = (x: typeof before) => `${x.status ? CORRECT_STATUS_LABEL[x.status as keyof typeof CORRECT_STATUS_LABEL] ?? x.status : "Not marked"}${x.timeIn ? ` · in ${x.timeIn}` : ""}${x.timeOut ? ` · out ${x.timeOut}` : ""}`;
    await notifyEmployees(tx, ctx.organization.id, [emp.id], {
      type: "attendance.corrected",
      title: `Your attendance on ${formatDate(day)} was corrected`,
      body: `${text(before)} → ${text(after)}. By ${ctx.user.name ?? "an administrator"}: ${v.reason}`,
      link: "/app/attendance",
    });
  });
  return { name };
}

/** The day as it stands, for the correction form (status and times as HH:MM). */
export async function dayForCorrection(ctx: AppContext, employeeId: string, iso: string) {
  const tz = ctx.organization.timezone;
  const rec = await prisma.attendanceRecord.findFirst({
    where: { employeeId, organizationId: ctx.organization.id, attendanceDate: dateOnly(iso) },
    select: { status: true, timeIn: true, timeOut: true, autoAbsentAt: true, remarks: true },
  });
  const t = (d: Date | null) => (d ? hhmm(minutesOfDayInTz(d, tz)) : "");
  const leave = rec ? null : await prisma.leaveRequest.findFirst({ where: { employeeId, status: "APPROVED", fromDate: { lte: dateOnly(iso) }, toDate: { gte: dateOnly(iso) } }, select: { id: true } });
  return rec ? { status: rec.status, timeIn: t(rec.timeIn), timeOut: t(rec.timeOut), auto: !!rec.autoAbsentAt, remarks: rec.remarks } : { status: leave ? "LEAVE" : null, timeIn: "", timeOut: "", auto: false, remarks: null };
}

/** The latest corrections in the firm (newest first). */
export async function recentCorrections(ctx: AppContext, take = 30) {
  const rows = await prisma.attendanceCorrection.findMany({
    where: { attendanceRecord: { organizationId: ctx.organization.id } },
    orderBy: { createdAt: "desc" },
    take,
    select: {
      id: true, reason: true, originalValues: true, newValues: true, createdAt: true, actor: { select: { name: true } },
      attendanceRecord: { select: { attendanceDate: true, employee: { select: { firstName: true, lastName: true } } } },
    },
  });
  return rows;
}
