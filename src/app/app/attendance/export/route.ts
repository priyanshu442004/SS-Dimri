import { travelByDay } from "@/lib/services/travel";
import { NextResponse } from "next/server";
import { distanceText, mapLink } from "@/lib/domain/geofence";
import { hhmm } from "@/lib/domain/attendance-policy";
import { lineIds, seesFirm } from "@/lib/hierarchy";
import { formatDate, formatTime, minutesToHhmm } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { getPolicy, parseTeamFilters, teamAttendanceRows, todayIso } from "@/lib/services/attendance";
import { reporteeIds, workLocationLabels } from "@/lib/services/office-rules";
import { prisma } from "@/lib/db";
import { dateOnly, toIsoDate } from "@/lib/dates";
import { xlsxResponse } from "@/lib/xlsx";

const STATE_LABEL: Record<string, string> = { PRESENT: "Present", ABSENT: "Absent", HALF_DAY: "Half day", LEAVE: "On leave", CLIENT_HOLIDAY: "Client holiday", NOT_MARKED: "Not marked" };

/** The team attendance list as an Excel file, with the same filters as the screen. */
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked") {
    return new NextResponse("Not found", { status: 404 });
  }
  const sp = Object.fromEntries(new URL(request.url).searchParams.entries());
  // "My team" (scope=mine): only the people who report to the caller. Everyone else needs "see team attendance".
  const mine = sp.scope === "mine" || !can(ctx, "attendance.view_all");
  // Hierarchy (tracker S.No. 97): a lead without the firm-wide right exports their own line.
  const team = mine ? await reporteeIds(ctx) : seesFirm(ctx, "attendance.view_all") ? null : await lineIds(ctx);
  if (mine && !team?.length) return new NextResponse("Not found", { status: 404 });
  const f = { ...parseTeamFilters(sp, todayIso(ctx)), ...(team ? { onlyEmployeeIds: team } : {}) };
  const tz = ctx.organization.timezone;
  const policy = await getPolicy(ctx.organization.id);
  const labels = workLocationLabels(policy.row.officeName);
  const { rows } = await teamAttendanceRows(ctx, policy, f);
  const visits = await prisma.clientVisit.findMany({
    where: { organizationId: ctx.organization.id, visitDate: { gte: dateOnly(f.from), lte: dateOnly(f.to) } },
    orderBy: { startedAt: "asc" },
    select: { employeeId: true, visitDate: true, placeName: true, startedAt: true, endedAt: true, startFence: true, startDistanceM: true, endFence: true, endDistanceM: true, startLatitude: true, startLongitude: true, endLatitude: true, endLongitude: true, startAddress: true, endAddress: true },
  });
  // Travel between clients (client, 21 Dec 2026): Move to / Reached, or the gap between check-out and the next check-in.
  const travel = await travelByDay(ctx.organization, f.from, f.to);
  const travelText = (key: string) => (travel.get(key)?.legs ?? []).map((l) => `${l.from} → ${l.to} ${formatTime(l.start, tz)}-${l.end ? formatTime(l.end, tz) : ""} (${l.minutes} min${l.waitMinutes ? `, waited ${l.waitMinutes} min` : ""})`).join("; ");
  const visitText = (key: string) =>
    visits
      .filter((v) => `${v.employeeId}|${toIsoDate(v.visitDate)}` === key)
      .map((v) => `${v.placeName} ${formatTime(v.startedAt, tz)}${v.startFence === "OUT" ? ` (check-in OUTSIDE, ${distanceText(v.startDistanceM)})` : ""}-${v.endedAt ? formatTime(v.endedAt, tz) : ""}${v.endFence === "OUT" ? ` (check-out OUTSIDE, ${distanceText(v.endDistanceM)})` : ""}`)
      .join("; ");
  // Client check-in / check-out with address and map (tracker S.No. 194).
  const visitPlaces = (key: string) =>
    visits
      .filter((v) => `${v.employeeId}|${toIsoDate(v.visitDate)}` === key)
      .map((v) => `${v.placeName}: in ${formatTime(v.startedAt, tz)} at ${v.startAddress ?? "—"}${v.startLatitude != null ? ` (${link(v.startLatitude, v.startLongitude)})` : ""}${v.endedAt ? `; out ${formatTime(v.endedAt, tz)} at ${v.endAddress ?? "—"}${v.endLatitude != null ? ` (${link(v.endLatitude, v.endLongitude)})` : ""}` : ""}`)
      .join(" | ");
  const REVIEW: Record<string, string> = { PENDING: "To check", ACCEPTED: "Accepted", REJECTED: "Marked absent" };

  // New columns go at the end so the existing column order stays the same.
  const header = ["Date", "Employee ID", "Team member", "Designation", "Department", "Status", "Late", "Time in", "Time out", "Hours worked", "Latitude (in)", "Longitude (in)", "Notes",
    "Lunch out", "Lunch in", "Lunch (minutes)", "No time out", "Marked by (colleague)", "Photo check", "Client visits",
    "Work location", "Client / place", "Late (minutes)", "Late intimation", "Left early", "Stayed after 18:45 (minutes)", "Overtime approved", "Marked absent by the ERP",
    "Mark-out location", "Mark-out client / place", "Reporting time (that day)", "Driver overtime (hours)", "Driver overtime (₹)",
    // Attendance location (tracker S.No. 176): map links of every mark and the place check (8 Dec 2026).
    "Mark-in map", "Mark-in check", "Lunch-out map", "Lunch-in map", "Mark-out map", "Mark-out check",
    // Addresses of every mark and client check-in / check-out (tracker S.No. 194, 18 Dec 2026).
    "Mark-in address", "Lunch-out address", "Lunch-in address", "Mark-out address", "Client check-in / check-out (address, map)", "Travel (minutes)", "Travel details", "Client holiday (client)"];
  const addr = (a: string | null | undefined, lat: unknown) => a ?? (lat != null ? "Address being looked up — see the map link" : "");
  const link = (lat: unknown, lng: unknown) => (lat != null && lng != null ? mapLink(Number(lat), Number(lng)) : "");
  const check = (fence: string | null | undefined, d: number | null | undefined, place: string | null | undefined) =>
    fence === "IN" ? `Within range of ${place ?? "the place"} (${distanceText(d)})` : fence === "OUT" ? `OUTSIDE: ${distanceText(d)} from ${place ?? "the place"}` : "";
  const body = rows.map(({ clientHoliday, key, date, employee: e, record: r, approvedLeave, state, isLate, workedMinutes, lunchMinutes, missingTimeOut, lateMinutes, lateIntimation, leftEarly, earlyHalfDay, earlyApproved, stayedMinutes, otApproved, schedule, isDriver, driverOtMinutes, driverOtAmount }) => [
    date,
    e.permanentEmployeeCode ?? e.temporaryEmployeeCode,
    `${e.firstName} ${e.lastName ?? ""}`.trim(),
    e.designation?.name ?? "",
    e.department?.name ?? "",
    approvedLeave ? "Approved leave" : STATE_LABEL[state],
    isLate ? "Yes" : "",
    r?.timeIn ? formatTime(r.timeIn, tz) : "",
    r?.timeOut ? formatTime(r.timeOut, tz) : "",
    workedMinutes != null ? minutesToHhmm(workedMinutes) : "",
    r?.timeInLatitude ? Number(r.timeInLatitude) : null,
    r?.timeInLongitude ? Number(r.timeInLongitude) : null,
    r?.lateReason ?? r?.remarks ?? "",
    r?.lunchOutAt ? formatTime(r.lunchOutAt, tz) : "",
    r?.lunchInAt ? formatTime(r.lunchInAt, tz) : "",
    r?.lunchInAt && lunchMinutes != null ? lunchMinutes : null,
    missingTimeOut ? "Yes" : "",
    [r?.timeInProxyBy?.name, r?.timeOutProxyBy?.name].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(", "),
    r?.photoReview ? REVIEW[r.photoReview] : "",
    visitText(key),
    r?.workLocation ? labels[r.workLocation] : "",
    r?.workPlace ?? "",
    isLate ? lateMinutes : null,
    lateIntimation ? `${lateIntimation.inAdvance ? "In advance" : "After reporting time"}: ${lateIntimation.reason}` : "",
    earlyHalfDay ? "Half day" : leftEarly ? (earlyApproved ? "With permission" : "Without permission") : "",
    stayedMinutes || null,
    stayedMinutes ? (otApproved ? "Yes" : "No") : "",
    r?.autoAbsentAt ? "Yes" : "",
    r?.timeOut ? labels[r.timeOutWorkLocation ?? r.workLocation ?? "OFFICE"] : "",
    r?.timeOut && (r.timeOutWorkLocation ?? r.workLocation) !== "OFFICE" ? r.timeOutWorkPlace ?? ((r.timeOutWorkLocation ?? r.workLocation) === r.workLocation ? r.workPlace ?? "" : "") : "",
    hhmm(schedule.start),
    isDriver && driverOtMinutes ? Math.round((driverOtMinutes / 60) * 100) / 100 : null,
    isDriver && driverOtMinutes ? driverOtAmount : null,
    link(r?.timeInLatitude, r?.timeInLongitude), check(r?.timeInFence, r?.timeInDistanceM, r?.timeInPlaceName),
    link(r?.lunchOutLatitude, r?.lunchOutLongitude), link(r?.lunchInLatitude, r?.lunchInLongitude),
    link(r?.timeOutLatitude, r?.timeOutLongitude), check(r?.timeOutFence, r?.timeOutDistanceM, r?.timeOutPlaceName),
    addr(r?.timeInAddress, r?.timeInLatitude), addr(r?.lunchOutAddress, r?.lunchOutLatitude), addr(r?.lunchInAddress, r?.lunchInLatitude), addr(r?.timeOutAddress, r?.timeOutLatitude),
    visitPlaces(key), travel.get(key)?.minutes ?? null, travelText(key), clientHoliday ?? "",
  ]);
  const period = f.from === f.to ? formatDate(new Date(`${f.from}T00:00:00Z`)) : `${formatDate(new Date(`${f.from}T00:00:00Z`))} to ${formatDate(new Date(`${f.to}T00:00:00Z`))}`;
  return xlsxResponse(`attendance-${f.from}${f.from === f.to ? "" : `-to-${f.to}`}.xlsx`, [
    { name: "Attendance", title: `${ctx.organization.tradeName} · Attendance · ${period}`, rows: [header, ...body] },
  ]);
}
