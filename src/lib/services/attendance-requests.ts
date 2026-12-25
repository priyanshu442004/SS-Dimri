import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate, zOptionalText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, hhmmToMinutes, minutesOfDayInTz, todayDateOnly, toIsoDate } from "@/lib/dates";
import { hhmm } from "@/lib/domain/attendance-policy";
import type { AppContext } from "@/lib/session";
import { NO_EMPLOYEE } from "@/lib/ids";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";
import { hasFile, storeUpload } from "./files";
import { clientDays, withDay } from "./client-days";
import { approverName, assertApprover, mineToDecide, notifyApprover, resolveRoute, routeSchema } from "./request-routing";
import { requestLeave } from "./attendance";
import { decideMarkRequest, markRequestsToDecide } from "./mark-requests";
import { getPolicy, holidaySet, scheduleOf } from "./office-rules";

// Forms raised in the ERP (policy §2, §3, §6, §8, §9):
//   - "I'll be late": reason and expected arrival time, before the reporting time. The first one
//     a month that the Team Lead does not reject excuses that day's late arrival (§6).
//   - "I can't come today": becomes a same-day leave request for the Team Lead to decide (§10).
//   - "Leave early": the Team Lead's permission to leave before the scheduled time (§8).
//   - "Overtime": prior permission to stay after 18:45, stating the task and why it cannot wait
//     till tomorrow (§8, §9). Only approved overtime is counted.
//   - "Weekly off" (tracker S.No. 79): for clients without a fixed weekly off, a day off on another
//     day; once approved the day is a weekly off — not leave, not absent.
//   - "Worked on a Sunday / holiday" (tracker S.No. 82): once approved, a day actually worked on a
//     Sunday or office holiday is paid as an extra day (half a day for a half day).
//   - "Client office closed" (S.No. 229): the client's office is shut; approved, the day is a client
//     holiday — paid, not leave — or the Team Lead gives other work and the person checks in as usual.
// Every form goes to one senior: the client's, or the reporting one (S.No. 231, 233; request-routing.ts).

const hhmmField = z.string().regex(/^\d{2}:\d{2}$/, "Enter a time");

export const requestSchema = z.object({
  kind: z.enum(["LATE_ARRIVAL", "ABSENT", "EARLY_LEAVE", "OVERTIME", "WEEKLY_OFF", "OFF_DAY_WORK"], { error: "Choose what you are informing" }),
  requestDate: zIsoDate,
  atTime: hhmmField.optional(),
  reason: z.string({ error: "Give the reason" }).trim().min(3, "Give the reason").max(1000),
  task: zOptionalText(1000),
  whyNotTomorrow: zOptionalText(1000),
}).extend(routeSchema.shape);

export const KIND_LABEL = { LATE_ARRIVAL: "Late arrival", EARLY_LEAVE: "Leave early", OVERTIME: "Overtime", WEEKLY_OFF: "Weekly off", OFF_DAY_WORK: "Worked on Sunday / holiday", MARK_ATTENDANCE: "Please mark my attendance", CLIENT_HOLIDAY: "Client holiday" } as const;
/** Permissions that wait for the Team Lead's decision (late intimations need none). */
export const DECIDED_KINDS = ["EARLY_LEAVE", "OVERTIME", "WEEKLY_OFF", "OFF_DAY_WORK", "CLIENT_HOLIDAY"] as const;

export async function raiseRequest(ctx: AppContext, v: z.infer<typeof requestSchema>): Promise<string> {
  if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const tz = ctx.organization.timezone;
  const today = todayDateOnly(tz);
  const day = dateOnly(v.requestDate);
  const backDays = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  // A weekly off or Sunday work may be asked afterwards (within a month); the rest are for today onwards.
  if (v.kind === "WEEKLY_OFF" || v.kind === "OFF_DAY_WORK") {
    if (backDays > 31) throw new BusinessRuleError("This can be asked for at most a month back.");
  } else if (day < today) throw new BusinessRuleError("This form is for today or a later day. For a past day, speak to your Team Lead.");
  if (v.kind === "ABSENT") {
    const r = await requestLeave(ctx, { fromDate: v.requestDate, toDate: v.requestDate, leaveType: "CASUAL", reason: v.reason }, { source: "absent_intimation", route: v });
    return `${await approverName(r.approverId)} is informed and a leave request for ${formatDate(day)} is raised${r.withIntimation ? "" : " (after the reporting time, so it counts as leave without prior intimation)"}.`;
  }
  const [policy, emp, holidays] = await Promise.all([
    getPolicy(ctx.organization.id),
    prisma.employee.findUniqueOrThrow({ where: { id: ctx.employee.id }, select: { id: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true } }).then((e) => withDay(ctx.organization.id, e, day)),
    holidaySet(ctx.organization.id, day, day),
  ]);
  // Sunday / holiday, or the weekly off of the fixed client the person sits at (S.No. 234).
  const off = (await clientDays(ctx.organization.id, day, day, [ctx.employee.id])).off(ctx.employee.id, v.requestDate, holidays);
  if (v.kind === "OFF_DAY_WORK") {
    if (!off) throw new BusinessRuleError(`${formatDate(day)} is a working day. This form is for work on a Sunday or an office holiday.`);
  } else if (off) throw new BusinessRuleError(`${formatDate(day)} is a Sunday, weekly off or office holiday.`);
  const record = await prisma.attendanceRecord.findFirst({ where: { employeeId: ctx.employee.id, attendanceDate: day } });
  const s = scheduleOf(policy, emp, record);
  const isToday = day.getTime() === today.getTime();
  const nowMin = minutesOfDayInTz(new Date(), tz);
  let inAdvance = true;
  const data: { atTime?: string; task?: string; whyNotTomorrow?: string } = {};

  if (v.kind === "LATE_ARRIVAL") {
    if (!v.atTime) throw new BusinessRuleError("Enter the time you expect to arrive.");
    if (record?.timeIn) throw new BusinessRuleError("You have already marked in today.");
    // Raised (or sent again) even after the ERP marked the day Absent: once the Team Lead approves,
    // the absent mark is removed and the person marks the actual in-time (tracker, 17 Nov 2026).
    if (hhmmToMinutes(v.atTime) <= s.start) throw new BusinessRuleError(`Your reporting time is ${hhmm(s.start)}; enter a later arrival time.`);
    if (hhmmToMinutes(v.atTime) >= s.end) throw new BusinessRuleError(`Your day ends at ${hhmm(s.end)}; enter an earlier arrival time, or use "I can't come today".`);
    inAdvance = !isToday || nowMin < s.start;
    data.atTime = v.atTime;
  } else if (v.kind === "EARLY_LEAVE") {
    if (!v.atTime) throw new BusinessRuleError("Enter the time you want to leave.");
    if (hhmmToMinutes(v.atTime) >= s.end) throw new BusinessRuleError(`Your day ends at ${hhmm(s.end)}; this form is for leaving before that.`);
    if (record?.timeOut) throw new BusinessRuleError("You have already marked out today.");
    inAdvance = !isToday || nowMin < hhmmToMinutes(v.atTime);
    data.atTime = v.atTime;
  } else if (v.kind === "WEEKLY_OFF") {
    if (record?.timeIn) throw new BusinessRuleError(`You marked in on ${formatDate(day)}: it cannot be a weekly off.`);
    const leave = await prisma.leaveRequest.findFirst({ where: { employeeId: ctx.employee.id, status: { in: ["PENDING", "APPROVED"] }, fromDate: { lte: day }, toDate: { gte: day } } });
    if (leave) throw new BusinessRuleError(`You already have a leave request for ${formatDate(day)}.`);
    // One weekly off a week (Monday to Sunday).
    const monday = new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000);
    const sunday = new Date(monday.getTime() + 6 * 86_400_000);
    const other = await prisma.attendanceRequest.findFirst({ where: { employeeId: ctx.employee.id, kind: "WEEKLY_OFF", status: { in: ["PENDING", "APPROVED"] }, requestDate: { gte: monday, lte: sunday, not: day } } });
    if (other) throw new BusinessRuleError(`You already asked for ${formatDate(other.requestDate)} as this week's weekly off. Withdraw that one first.`);
    inAdvance = !isToday || nowMin < s.start;
  } else if (v.kind === "OFF_DAY_WORK") {
    if (day > today || (isToday && !record?.timeIn)) {
      inAdvance = true; // permission asked before the day
    } else if (!record?.timeIn) {
      throw new BusinessRuleError(`There is no mark-in on ${formatDate(day)}. Mark in and out on the day you work, then send this form.`);
    }
  } else {
    if (!v.task?.trim()) throw new BusinessRuleError("Say what task you will be doing.");
    if (!v.whyNotTomorrow?.trim()) throw new BusinessRuleError("Say why it cannot wait till tomorrow.");
    if (isToday && nowMin >= s.overtimeAfter) throw new BusinessRuleError(`Overtime needs the Team Lead's permission before ${hhmm(s.overtimeAfter)} (office rule 8). It cannot be asked for afterwards.`);
    if (record?.timeOut) throw new BusinessRuleError("You have already marked out today.");
    if (v.atTime && hhmmToMinutes(v.atTime) <= s.overtimeAfter) throw new BusinessRuleError(`Overtime starts after ${hhmm(s.overtimeAfter)}; enter a later finish time.`);
    Object.assign(data, { atTime: v.atTime, task: v.task, whyNotTomorrow: v.whyNotTomorrow });
  }

  const existing = await prisma.attendanceRequest.findUnique({ where: { employeeId_requestDate_kind: { employeeId: ctx.employee.id, requestDate: day, kind: v.kind } } });
  // Waiting or not accepted: the person may send it again (updated reason / time, Team Lead told again).
  if (existing?.status === "APPROVED") throw new BusinessRuleError(`Your “${KIND_LABEL[v.kind]}” request for ${formatDate(day)} is already approved.`);
  const route = await resolveRoute(ctx, v);
  const to = await approverName(route.approverEmployeeId);
  const resent = !!existing && existing.status !== "CANCELLED";
  await prisma.$transaction(async (tx) => {
    const fields = { reason: v.reason, inAdvance, ...data, status: "PENDING" as const, decidedById: null, decidedAt: null, decisionNote: null, ...route };
    const r = existing
      ? await tx.attendanceRequest.update({ where: { id: existing.id }, data: fields })
      : await tx.attendanceRequest.create({ data: { organizationId: ctx.organization.id, employeeId: ctx.employee!.id, kind: v.kind as Exclude<typeof v.kind, "ABSENT">, requestDate: day, ...fields } });
    await audit(tx, ctx, `attendance_request.${v.kind.toLowerCase()}`, "attendance_request", r.id);
    const who = ctx.employee!.firstName;
    const when = isToday ? "today" : formatDate(day);
    const title = (resent ? "Sent again: " : "") + (
      v.kind === "LATE_ARRIVAL" ? `${who} will be late ${when} (arriving ${v.atTime})`
      : v.kind === "EARLY_LEAVE" ? `${who} asks to leave at ${v.atTime} ${when}`
      : v.kind === "WEEKLY_OFF" ? `${who} asks for a weekly off ${isToday ? "today" : `on ${formatDate(day)}`}`
      : v.kind === "OFF_DAY_WORK" ? `${who} ${day > today ? "asks to work" : "worked"} on ${formatDate(day)} (Sunday / holiday): extra day`
      : `${who} asks to stay late ${when}${v.atTime ? ` (till ${v.atTime})` : ""}`);
    const body = v.kind === "OVERTIME" ? `Task: ${v.task} · Why it can't wait: ${v.whyNotTomorrow}` : v.reason;
    await notifyApprover(tx, ctx.organization.id, route.approverEmployeeId, { type: "attendance.request", title, body, link: "/app/notifications?tab=requests" }, ctx.user.id);
  });
  if (v.kind === "LATE_ARRIVAL" && record?.autoAbsentAt) return `Sent to ${to}. The ERP has marked today Absent; once it is approved, you can mark in with your actual time (late, or a half day).`;
  if (v.kind === "LATE_ARRIVAL") return inAdvance ? `${to} is informed. One late arrival a month informed in advance is a warning only.` : `${to} is informed. This was after your reporting time, so it does not count as informed in advance.`;
  if (v.kind === "EARLY_LEAVE") return `Request sent to ${to}.${hhmmToMinutes(v.atTime!) < s.halfDayBefore ? ` Leaving before ${hhmm(s.halfDayBefore)} counts as a half day even with permission.` : ""}`;
  if (v.kind === "WEEKLY_OFF") return `Sent to ${to}. Once approved, ${formatDate(day)} is your weekly off (not leave).`;
  if (v.kind === "OFF_DAY_WORK") return `Sent to ${to}. Once approved, the day you work on ${formatDate(day)} is paid as an extra day in that month's salary (half a day for a half day).`;
  return `Overtime request sent to ${to}. Only approved overtime is counted.`;
}

// ---------------------------------------------------------------- client office closed (S.No. 229)

export const clientHolidaySchema = z.object({
  clientId: z.uuid("Choose the client whose office is closed"),
  fromDate: zIsoDate,
  toDate: zIsoDate,
  reason: z.string({ error: "Give the reason" }).trim().min(3, "Give the reason").max(1000),
  approverId: routeSchema.shape.approverId,
}).refine((v) => v.toDate >= v.fromDate, { path: ["toDate"], message: "The last date is before the first one" });

/** "Client office closed today – mark client holiday": one request per day, to the client's senior, with an optional proof. */
export async function raiseClientHoliday(ctx: AppContext, v: z.infer<typeof clientHolidaySchema>, fd: FormData): Promise<string> {
  if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const me = ctx.employee.id;
  const today = todayDateOnly(ctx.organization.timezone);
  const from = dateOnly(v.fromDate);
  const to = dateOnly(v.toDate);
  if (from < addDays(today, -7)) throw new BusinessRuleError("A client holiday can be marked for at most the last 7 days.");
  if (to > addDays(today, 60)) throw new BusinessRuleError("Choose dates within the next two months.");
  if (to.getTime() - from.getTime() > 14 * 86_400_000) throw new BusinessRuleError("Mark at most 15 days at a time.");
  const client = await prisma.client.findFirst({ where: { id: v.clientId, organizationId: ctx.organization.id }, select: { tradeName: true } });
  if (!client) throw new BusinessRuleError("Choose one of the clients allocated to you.");
  const route = await resolveRoute(ctx, { workClientId: v.clientId, approverId: v.approverId }); // refuses a client that is not theirs
  const [holidays, cd, records, existing] = await Promise.all([
    holidaySet(ctx.organization.id, from, to),
    clientDays(ctx.organization.id, from, to, [me]),
    prisma.attendanceRecord.findMany({ where: { employeeId: me, attendanceDate: { gte: from, lte: to }, timeIn: { not: null } }, select: { attendanceDate: true } }),
    prisma.attendanceRequest.findMany({ where: { employeeId: me, kind: "CLIENT_HOLIDAY", requestDate: { gte: from, lte: to } } }),
  ]);
  const days: Date[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const iso = toIsoDate(d);
    if (cd.off(me, iso, holidays)) continue; // already a day off
    const already = cd.holiday(me, iso);
    if (already) throw new BusinessRuleError(`${formatDate(d)} is already a client holiday (${already}).`);
    if (records.some((r) => r.attendanceDate.getTime() === d.getTime())) throw new BusinessRuleError(`You marked in on ${formatDate(d)}: it counts as a day worked, not a client holiday.`);
    days.push(d);
  }
  if (!days.length) throw new BusinessRuleError("These dates are already Sundays, weekly offs or office holidays.");
  const file = fd.get("proof");
  const proofFileId = hasFile(file) ? (await storeUpload(ctx, file, { area: "attendance", ownerId: me })).id : null;
  await prisma.$transaction(async (tx) => {
    for (const d of days) {
      const old = existing.find((x) => x.requestDate.getTime() === d.getTime());
      const fields = { reason: v.reason, inAdvance: d > today, task: null, status: "PENDING" as const, decidedById: null, decidedAt: null, decisionNote: null, proofFileId: proofFileId ?? old?.proofFileId ?? null, ...route };
      const r = old ? await tx.attendanceRequest.update({ where: { id: old.id }, data: fields })
        : await tx.attendanceRequest.create({ data: { organizationId: ctx.organization.id, employeeId: me, kind: "CLIENT_HOLIDAY", requestDate: d, ...fields } });
      await audit(tx, ctx, "attendance_request.client_holiday", "attendance_request", r.id, { clientId: v.clientId });
    }
    const span = days.length === 1 ? formatDate(days[0]) : `${formatDate(days[0])} to ${formatDate(days[days.length - 1])} (${days.length} days)`;
    await notifyApprover(tx, ctx.organization.id, route.approverEmployeeId, {
      type: "attendance.client_holiday", title: `${ctx.employee!.firstName}: ${client.tradeName} office is closed on ${span}`,
      body: `${v.reason}${proofFileId ? " · proof attached" : ""}. Approve the client holiday, or give other work for the day.`, link: "/app/notifications?tab=requests",
    }, ctx.user.id);
  });
  return `Sent to ${await approverName(route.approverEmployeeId)}. Once approved, ${days.length === 1 ? "the day is" : "the days are"} a client holiday: paid, not leave. If you are given other work, check in as usual.`;
}

export const clientHolidayDecisionSchema = z.object({
  decision: z.enum(["approve", "other_work", "reject"]),
  otherWork: zOptionalText(200),
  note: zOptionalText(500),
}).refine((v) => v.decision !== "other_work" || !!v.otherWork?.trim(), { path: ["otherWork"], message: "Say where they should work instead (office or the client)" });

export async function decideClientHoliday(ctx: AppContext, id: string, v: z.infer<typeof clientHolidayDecisionSchema>) {
  const r = await prisma.attendanceRequest.findFirst({ where: { id, organizationId: ctx.organization.id, kind: "CLIENT_HOLIDAY" }, include: { employee: { select: { firstName: true } }, client: { select: { tradeName: true } } } });
  if (!r || r.status === "CANCELLED") throw new BusinessRuleError("Request not found or withdrawn.");
  if (r.status !== "PENDING") throw new BusinessRuleError("This request was already decided. Refresh the page.");
  assertApprover(ctx, r);
  const approve = v.decision === "approve";
  const other = v.decision === "other_work" ? v.otherWork!.trim() : null;
  await prisma.$transaction(async (tx) => {
    const res = await tx.attendanceRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: approve ? "APPROVED" : "REJECTED", task: other, decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: v.note ?? null } });
    if (res.count !== 1) throw new BusinessRuleError("This request was already decided. Refresh the page.");
    await audit(tx, ctx, approve ? "attendance_request.approved" : other ? "attendance_request.other_work" : "attendance_request.rejected", "attendance_request", id);
    // The ERP's Absent mark goes when the day is a client holiday, or other work was given.
    if (approve || other) await tx.attendanceRecord.deleteMany({ where: { employeeId: r.employeeId, attendanceDate: r.requestDate, autoAbsentAt: { not: null }, timeIn: null } });
    const day = formatDate(r.requestDate);
    await notifyEmployees(tx, ctx.organization.id, [r.employeeId], {
      type: "attendance.request_decided",
      title: approve ? `${day} is a client holiday (${r.client?.tradeName ?? "client"}): paid, not leave` : other ? `${day}: work at ${other} instead` : `Client holiday for ${day} was not approved`,
      body: [other ? "Check in there as usual; the late start is not counted." : null, v.note].filter(Boolean).join(" ") || undefined,
      link: "/app/attendance",
    });
  });
  return { name: r.employee.firstName, approve, other };
}

export async function cancelRequest(ctx: AppContext, id: string) {
  const r = await prisma.attendanceRequest.findFirst({ where: { id, employeeId: ctx.employee?.id ?? NO_EMPLOYEE, status: "PENDING" } });
  if (!r) throw new BusinessRuleError("Only your own requests that are still waiting can be withdrawn.");
  await prisma.$transaction(async (tx) => {
    await tx.attendanceRequest.update({ where: { id }, data: { status: "CANCELLED" } });
    await audit(tx, ctx, "attendance_request.cancelled", "attendance_request", id);
  });
}

export const decideSchema = z.object({ decision: z.enum(["approve", "reject"]), note: zOptionalText(500) });

export async function decideRequest(ctx: AppContext, id: string, v: z.infer<typeof decideSchema>) {
  const r = await prisma.attendanceRequest.findFirst({ where: { id, organizationId: ctx.organization.id }, include: { employee: { select: { firstName: true } } } });
  if (!r || r.status === "CANCELLED") throw new BusinessRuleError("Request not found or withdrawn.");
  if (r.kind === "MARK_ATTENDANCE") { await decideMarkRequest(ctx, id, v.decision === "approve", v.note); return r.employee.firstName; }
  if (r.kind === "CLIENT_HOLIDAY") throw new BusinessRuleError("Use the client holiday buttons on this request.");
  // One senior decides (S.No. 231). A late reason they decided may be changed by the same person.
  if (r.status === "PENDING" || r.decidedById !== ctx.user.id) assertApprover(ctx, r);
  // A late intimation may be changed later (accepted ↔ not genuine); permissions are decided once.
  if (r.kind !== "LATE_ARRIVAL" && r.status !== "PENDING") throw new BusinessRuleError("This request was already decided. Refresh the page.");
  const approve = v.decision === "approve";
  await prisma.$transaction(async (tx) => {
    await tx.attendanceRequest.update({ where: { id }, data: { status: approve ? "APPROVED" : "REJECTED", decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: v.note } });
    await audit(tx, ctx, approve ? "attendance_request.approved" : "attendance_request.rejected", "attendance_request", id);
    // Approved after the 12:00 sweep: the ERP's Absent mark goes, so the person can mark the actual in-time.
    if (approve && r.kind === "WEEKLY_OFF") {
      const removed = await tx.attendanceRecord.deleteMany({ where: { employeeId: r.employeeId, attendanceDate: r.requestDate, autoAbsentAt: { not: null }, timeIn: null } });
      if (removed.count) await audit(tx, ctx, "attendance.auto_absent_reversed", "attendance_request", id);
    }
    if (approve && r.kind === "LATE_ARRIVAL") {
      const removed = await tx.attendanceRecord.deleteMany({ where: { employeeId: r.employeeId, attendanceDate: r.requestDate, autoAbsentAt: { not: null }, timeIn: null } });
      if (removed.count) {
        await audit(tx, ctx, "attendance.auto_absent_reversed", "attendance_request", id);
        await notifyEmployees(tx, ctx.organization.id, [r.employeeId], { type: "attendance.request_decided", title: `Late arrival approved: the Absent mark for ${formatDate(r.requestDate)} is removed. Mark in when you reach.`, link: "/app/attendance" });
      }
    }
    const what = r.kind === "LATE_ARRIVAL" ? `Your late-arrival reason for ${formatDate(r.requestDate)} was ${approve ? "accepted" : "not accepted as genuine"}`
      : `Your ${KIND_LABEL[r.kind].toLowerCase()} request for ${formatDate(r.requestDate)} was ${approve ? "approved" : "rejected"}`;
    await notifyEmployees(tx, ctx.organization.id, [r.employeeId], { type: "attendance.request_decided", title: what, body: v.note, link: "/app/attendance?tab=requests" });
  });
  return r.employee.firstName;
}

/** This member's own forms, newest first. */
export async function myRequests(ctx: AppContext) {
  if (!ctx.employee) return [];
  return prisma.attendanceRequest.findMany({
    where: { employeeId: ctx.employee.id },
    orderBy: [{ requestDate: "desc" }, { createdAt: "desc" }],
    take: 30,
    include: { decidedBy: { select: { name: true } }, approver: { select: { firstName: true, lastName: true } }, client: { select: { tradeName: true } } },
  });
}

/** Forms to decide: pending permissions, and recent late intimations (to mark one not genuine). */
export async function requestsToDecide(ctx: AppContext) {
  const since = new Date(todayDateOnly(ctx.organization.timezone).getTime() - 7 * 86_400_000);
  return prisma.attendanceRequest.findMany({
    where: {
      organizationId: ctx.organization.id,
      kind: { not: "MARK_ATTENDANCE" }, // listed on their own (see markRequestsToDecide)
      OR: [
        { AND: [mineToDecide(ctx), { status: "PENDING" }] },
        // Late reasons this member accepted or refused lately: may still be corrected.
        { kind: "LATE_ARRIVAL", requestDate: { gte: since }, status: { in: ["APPROVED", "REJECTED"] }, decidedById: ctx.user.id },
      ],
    },
    orderBy: [{ status: "asc" }, { requestDate: "asc" }, { createdAt: "asc" }],
    take: 100,
    include: { employee: { select: { id: true, firstName: true, lastName: true } }, decidedBy: { select: { name: true } }, client: { select: { tradeName: true } } },
  });
}

/** Count for the tab badge and the dashboards: permissions waiting (late intimations need no action). */
export async function pendingRequestCount(ctx: AppContext) {
  const marks = (await markRequestsToDecide(ctx)).length;
  return marks + await prisma.attendanceRequest.count({
    where: { organizationId: ctx.organization.id, status: "PENDING", kind: { in: [...DECIDED_KINDS] }, ...mineToDecide(ctx) },
  });
}

