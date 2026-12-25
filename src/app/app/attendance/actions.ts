"use server";

import { overrideSchema, removeReportingOverride, setReportingOverride } from "@/lib/services/reporting-overrides";
import { decideMarkRequest, escalateMarkRequest, markRequestSchema, raiseMarkRequest } from "@/lib/services/mark-requests";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { fillMissingAddresses } from "@/lib/services/geocode";
import { BusinessRuleError, parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { decideLeave, ensureAdminEmployee, leaveSchema, markAttendance, markLunch, markSchema, requestLeave } from "@/lib/services/attendance";
import { approverName, routeSchema } from "@/lib/services/request-routing";
import { cancelRequest, clientHolidayDecisionSchema, clientHolidaySchema, decideClientHoliday, raiseClientHoliday, decideRequest, decideSchema as requestDecisionSchema, raiseRequest, requestSchema } from "@/lib/services/attendance-requests";
import { correctAttendance, correctionSchema } from "@/lib/services/attendance-correction";
import { decideLeaveCancel, leaveCancelDecisionSchema, leaveCancelSchema, requestLeaveCancel, seniorCancelLeave, seniorLeaveChangeSchema, withdrawLeave } from "@/lib/services/leave-cancel";
import { lunchShiftSchema, scheduleSchema, setSchedule, shiftLunch } from "@/lib/services/team-schedules";
import { proxyMark, proxyMarkSchema, reviewPhoto, reviewSchema } from "@/lib/services/attendance-proxy";
import { endVisit, moveSchema, moveTo, reached, startVisit, visitEndSchema, visitSchema } from "@/lib/services/client-visits";
import { askPass, askPassSchema, decidePass, decidePassSchema, grantPass, grantPassSchema } from "@/lib/services/geofence";
import { saveWorker, saveWorkerDay, setWorkerActive, setWorkerPaid, workerDaySchema, workerSchema } from "@/lib/services/daily-workers";


/** The street address of the mark's map point is looked up after the answer is sent (tracker S.No. 194). */
const fillAddresses = (organizationId: string) => after(() => fillMissingAddresses(organizationId, 6).then(() => undefined, () => undefined));

export async function markAction(kind: "in" | "out", _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(markSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    // The owner and administrators get their attendance record at their first mark-in.
    const me = await ensureAdminEmployee(ctx);
    const r = await markAttendance(me, kind, parsed.data, fd);
    revalidatePath("/app/attendance");
    fillAddresses(ctx.organization.id);
    if (kind === "in") {
      if (r.band === "VERY_LATE") return { ok: true, message: `Marked in, ${r.lateMinutes} minutes late. Late by more than an hour counts as a half day, unless it is your one informed late arrival this month.` };
      if (r.late) return { ok: true, message: `Marked in, ${r.lateMinutes} minutes late. Three late arrivals (15 minutes to 1 hour) in a month make a half day.` };
      return { ok: true, message: "Marked in. Have a good day." };
    }
    if (r.halfDay) return { ok: true, message: "Marked out. Leaving before the half-day time counts as a half day." };
    if (r.early) return { ok: true, message: "Marked out before the end of your day. Leaving early needs your Team Lead's permission." };
    return { ok: true, message: "Marked out. Enjoy your evening." };
  });
}

export async function requestLeaveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(leaveSchema, fd);
  if (!parsed.success) return parsed.state;
  const route = parseForm(routeSchema, fd);
  if (!route.success) return route.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request");
    const r = await requestLeave(ctx, parsed.data, { route: route.data });
    revalidatePath("/app/attendance");
    const notes = [
      r.withIntimation ? "" : "It was raised after the reporting time, so it counts as leave without prior intimation (unpaid).",
      r.sandwiched.length ? `${r.sandwiched.join(", ")} will also count as leave (Sundays and holidays inside a continuous leave).` : "",
    ].filter(Boolean);
    return { ok: true, message: `Leave requested; ${await approverName(r.approverId)} is informed.${notes.length ? ` ${notes.join(" ")}` : ""}` };
  });
}

export async function decideLeaveAction(requestId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(requestDecisionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request"); // Team Lead = whom they report to; checked in the service
    await decideLeave(ctx, requestId, parsed.data.decision === "approve", parsed.data.note);
    revalidatePath("/app/attendance");
    revalidatePath("/app/notifications");
    return { ok: true, message: "Decision saved." };
  });
}

// ---------------------------------------------------------------- client feedback 12 Nov 2026

export async function lunchAction(kind: "out" | "in", _p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    // The map location at lunch is kept when the device gives it (tracker S.No. 176); lunch is never refused for it.
    const n = (k: string, lim: number) => { const x = Number(fd.get(k)); return fd.get(k) && Number.isFinite(x) && Math.abs(x) <= lim ? x : undefined; };
    await markLunch(ctx, kind, { latitude: n("latitude", 90), longitude: n("longitude", 180) });
    revalidatePath("/app/attendance");
    fillAddresses(ctx.organization.id);
    return { ok: true, message: kind === "out" ? "Lunch started. Enjoy your meal." : "Welcome back. Lunch time is recorded." };
  });
}

export async function proxyMarkAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(proxyMarkSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_others");
    const message = await proxyMark(ctx, parsed.data, fd);
    revalidatePath("/app/attendance");
    return { ok: true, message };
  });
}

export async function reviewPhotoAction(recordId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(reviewSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    const message = await reviewPhoto(ctx, recordId, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message };
  });
}

export async function startVisitAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(visitSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    const message = await startVisit(ctx, parsed.data);
    revalidatePath("/app/attendance");
    fillAddresses(ctx.organization.id);
    return { ok: true, message };
  });
}

/** Move to the next client (travel starts); "arrived" = the person is already there and checks in at once. */
export async function moveToAction(p: ActionState, fd: FormData): Promise<ActionState> {
  if (fd.get("arrived")) return startVisitAction(p, fd);
  const parsed = parseForm(moveSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    const message = await moveTo(ctx, parsed.data);
    revalidatePath("/app/attendance");
    fillAddresses(ctx.organization.id);
    return { ok: true, message };
  });
}

export async function reachedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(visitEndSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    const message = await reached(ctx, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message };
  });
}

export async function endVisitAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(visitEndSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    const message = await endVisit(ctx, parsed.data);
    revalidatePath("/app/attendance");
    fillAddresses(ctx.organization.id);
    return { ok: true, message };
  });
}

export async function saveWorkerAction(workerId: string | null, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(workerSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.workers");
    await saveWorker(ctx, workerId, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message: workerId ? "Worker updated." : `${parsed.data.name.trim()} added to the daily workers.` };
  });
}

export async function toggleWorkerAction(workerId: string, active: boolean): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("attendance.workers");
    await setWorkerActive(ctx, workerId, active);
    revalidatePath("/app/attendance");
    return { ok: true, message: active ? "Worker is active again." : "Worker set inactive. Their past days and pay stay." };
  });
}

export async function saveWorkerDayAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(workerDaySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.workers");
    await saveWorkerDay(ctx, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message: "Day saved." };
  });
}

export async function workerPaidAction(workerId: string, from: string, to: string, paid: boolean): Promise<ActionState> {
  return safeAction(async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new BusinessRuleError("Invalid period.");
    const ctx = await actionContext("attendance.workers");
    const r = await setWorkerPaid(ctx, workerId, from, to, paid);
    revalidatePath("/app/attendance");
    return { ok: true, message: paid ? `${r.name}: ${r.days} day(s) marked paid.` : `${r.name}: payment undone for ${r.days} day(s).` };
  });
}

// ---------------------------------------------------------------- office rules (14 Nov 2026)

export async function raiseRequestAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  // "Please mark my attendance" has its own fields (time reached, where): see services/mark-requests.
  if (fd.get("kind") === "MARK_ATTENDANCE") {
    const mark = parseForm(markRequestSchema, fd);
    if (!mark.success) return mark.state;
    return safeAction(async () => {
      const ctx = await actionContext("attendance.mark_own");
      const message = await raiseMarkRequest(ctx, mark.data);
      revalidatePath("/app/attendance");
      return { ok: true, message };
    });
  }
  const parsed = parseForm(requestSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    const message = await raiseRequest(ctx, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message };
  });
}

/** "Client office closed today – mark client holiday" (tracker S.No. 229). */
export async function raiseClientHolidayAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(clientHolidaySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    const message = await raiseClientHoliday(ctx, parsed.data, fd);
    revalidatePath("/app/attendance");
    return { ok: true, message };
  });
}

export async function decideClientHolidayAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(clientHolidayDecisionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request"); // the one senior it was sent to; checked in the service
    const r = await decideClientHoliday(ctx, id, parsed.data);
    revalidatePath("/app/attendance");
    revalidatePath("/app/notifications");
    return { ok: true, message: r.approve ? `Client holiday approved. ${r.name} is notified.` : r.other ? `${r.name} is told to work at ${r.other}.` : `Not approved. ${r.name} is notified.` };
  });
}

export async function cancelRequestAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    await cancelRequest(ctx, id);
    revalidatePath("/app/attendance");
    return { ok: true, message: "Request withdrawn." };
  });
}

export async function decideRequestAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(requestDecisionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request"); // Team Lead = whom they report to; checked in the service
    const name = await decideRequest(ctx, id, parsed.data);
    revalidatePath("/app/attendance");
    revalidatePath("/app/notifications");
    return { ok: true, message: `Saved. ${name} is notified.` };
  });
}

/** A senior / administrator marks (or declines) a "please mark my attendance" request. */
export async function decideMarkRequestAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(requestDecisionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request"); // seniors up the line / administrators: checked in the service
    const message = await decideMarkRequest(ctx, id, parsed.data.decision === "approve", parsed.data.note);
    revalidatePath("/app/attendance");
    revalidatePath("/app/notifications");
    return { ok: true, message };
  });
}

/** The person sends their waiting request on to the administrators. */
export async function escalateMarkRequestAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    const message = await escalateMarkRequest(ctx, id);
    revalidatePath("/app/attendance");
    return { ok: true, message };
  });
}

export async function setScheduleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(scheduleSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request"); // Team Lead = whom they report to; checked in the service
    const name = await setSchedule(ctx, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message: `${name}'s timing is saved and they are notified. It applies from their next mark-in.` };
  });
}

export async function shiftLunchAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(lunchShiftSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request"); // Team Lead = whom they report to; checked in the service
    const name = await shiftLunch(ctx, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message: `${name}'s lunch is moved for today and they are notified.` };
  });
}

// ---------------------------------------------------------------- cancelling leave (tracker S.No. 131)

export async function withdrawLeaveAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("leave.request");
    await withdrawLeave(ctx, id);
    revalidatePath("/app/attendance");
    revalidatePath("/app/notifications");
    return { ok: true, message: "Leave request withdrawn." };
  });
}

export async function requestLeaveCancelAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(leaveCancelSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request");
    await requestLeaveCancel(ctx, id, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message: "Cancellation sent. Once approved, the leave is given back." };
  });
}

export async function decideLeaveCancelAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(leaveCancelDecisionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request");
    const r = await decideLeaveCancel(ctx, id, parsed.data);
    revalidatePath("/app/attendance");
    revalidatePath("/app/notifications");
    return { ok: true, message: r.approve ? `Leave cancelled.${r.marked ? ` ${r.marked} day${r.marked === 1 ? "" : "s"} without a mark-in recorded as present.` : ""}` : "Cancellation not accepted: the leave stands." };
  });
}

/** Senior management cancels an approved leave whose date has passed (client, 8 Dec 2026). */
export async function seniorCancelLeaveAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(seniorLeaveChangeSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("leave.request");
    const r = await seniorCancelLeave(ctx, id, parsed.data);
    revalidatePath("/app/attendance");
    revalidatePath("/app/payroll");
    return { ok: true, message: `Leave cancelled; the person is told.${r.marked ? ` ${r.marked} day${r.marked === 1 ? "" : "s"} without a mark-in recorded as present.` : ""}` };
  });
}

// Driver policy (3 Dec 2026): Admin / Management move one person's reporting time for one day.
export async function setReportingOverrideAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(overrideSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.reporting_time");
    const r = await setReportingOverride(ctx, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message: `${r.name}'s reporting time is changed for that day (${r.schedule}). They are told and are not marked late against it.` };
  });
}

export async function removeReportingOverrideAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("attendance.reporting_time");
    await removeReportingOverride(ctx, id);
    revalidatePath("/app/attendance");
    return { ok: true, message: "Removed: the usual reporting time applies that day." };
  });
}

/** An administrator corrects a day's attendance by hand, with the reason (client, 8 Dec 2026). */
export async function correctAttendanceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(correctionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.correct");
    const r = await correctAttendance(ctx, parsed.data);
    revalidatePath("/app/attendance");
    revalidatePath("/app/payroll");
    revalidatePath("/app");
    return { ok: true, message: `Attendance of ${r.name} corrected. ${r.name.split(" ")[0]} is told; the old values are kept in the history.` };
  });
}

// ---------------------------------------------------------------- location permission (one mark, once)

export async function askPassAction(passId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(askPassSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.mark_own");
    await askPass(ctx, passId, parsed.data.reason);
    revalidatePath("/app/attendance");
    return { ok: true, message: "Sent to the administrator. You will get a notification when it is allowed." };
  });
}

export async function decidePassAction(passId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(decidePassSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.correct");
    const approve = parsed.data.decision === "APPROVE";
    const who = await decidePass(ctx, passId, approve, parsed.data.note);
    revalidatePath("/app/attendance");
    return { ok: true, message: approve ? `Allowed once for ${who}, today only.` : `Not allowed. ${who} has been told.` };
  });
}

export async function grantPassAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(grantPassSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("attendance.correct");
    const who = await grantPass(ctx, parsed.data);
    revalidatePath("/app/attendance");
    return { ok: true, message: `${who} may ${parsed.data.kind === "MARK_IN" ? "mark in" : parsed.data.kind === "MARK_OUT" ? "mark out" : parsed.data.kind === "VISIT_IN" ? "check in at a client" : "check out from a client"} once today from anywhere.` };
  });
}
