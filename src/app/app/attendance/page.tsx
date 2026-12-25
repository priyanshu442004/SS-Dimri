import { after } from "next/server";
import { fillMissingAddresses } from "@/lib/services/geocode";
import { HolidayCalendar } from "../settings/holiday-calendar";
import { BirthdaysOnLanding } from "../birthdays-this-week";
import { staffSuggestions } from "@/lib/services/suggest";
import { SearchBox } from "@/components/suggest-input";
import { LocationCell, VisitFence } from "./location-cell";
import { recentOverrides } from "@/lib/services/reporting-overrides";
import { DeleteFileButton } from "@/components/delete-file-button";
import { canDeleteFiles } from "@/lib/services/file-removal";
import { lineIds, seesFirm } from "@/lib/hierarchy";
import { clientScope } from "@/lib/services/clients";
import { prisma } from "@/lib/db";
import { can, isAttendanceOnly } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { addDays, dateOnly, formatDate, formatDateTime, formatTime, hhmmToMinutes, minutesOfDayInTz, minutesToHhmm, monthRange, toIsoDate, zonedDateTime } from "@/lib/dates";
import { DownloadButton } from "@/components/ui";
import { DeleteButton } from "@/components/delete-dialog";
import { canDelete } from "@/lib/services/deletions";
import { CalendarCheck2, CalendarOff, Camera, CircleCheck, CircleSlash, Clock4, LogOut, MapPin, MoonStar, UserCheck, Users, UtensilsCrossed } from "lucide-react";
import { allowedWorkLocations, daySchedule, hhmm, isClientPlace, noLeaveBonusDays, noticeDays, scheduleAtMarkOut, TEAM_WORDS, teamHoursText, teamOf, TEAMS } from "@/lib/domain/attendance-policy";
import { leaveUsedThisMonth, parseTeamFilters, teamAttendanceRows, todayIso, type AttendanceFilter } from "@/lib/services/attendance";
import { getPolicy, hasAcceptedRules, holidaySet, reporteeIds, scheduleOf, workLocationLabels } from "@/lib/services/office-rules";
import { employeeOptions, ownWorkClientOptions } from "@/lib/services/lookups";
import { canCorrectAttendance, CORRECT_STATUS_LABEL, dayForCorrection, recentCorrections } from "@/lib/services/attendance-correction";
import { KIND_LABEL, myRequests, pendingRequestCount, requestsToDecide } from "@/lib/services/attendance-requests";
import { cutoffFor, markRequestsToDecide, requestMarksThisMonth } from "@/lib/services/mark-requests";
import { scheduleRows } from "@/lib/services/team-schedules";
import { payrollForMonth } from "@/lib/services/payroll";
import { myPlanStatus } from "@/lib/services/daily-plans";
import { Badge, Card, EmptyState, humanize, Notice, PageHeader, Stat, StatusBadge, TabNav, Table, Td, Th } from "@/components/ui";
import { ActionButton } from "@/components/action-button";
import Link from "next/link";
import { decideLeaveCancelAction, requestLeaveCancelAction, seniorCancelLeaveAction, withdrawLeaveAction } from "./actions";
import { correctAttendanceAction } from "./actions";
import { cancelRequestAction, decideLeaveAction, decideMarkRequestAction, decideRequestAction, endVisitAction, escalateMarkRequestAction, lunchAction, markAction, moveToAction, raiseRequestAction, reachedAction, removeReportingOverrideAction, requestLeaveAction, setReportingOverrideAction, setScheduleAction, shiftLunchAction, startVisitAction } from "./actions";
import { lunchAllowanceMinutes, lunchMinutes, lunchOverMinutes, markOutReminderDue } from "@/lib/domain/attendance-extras";
import { pendingPhotoChecks } from "@/lib/services/attendance-proxy";
import { myTravelsToday, myVisitsToday, pendencyIfVisible, visitClientOptions } from "@/lib/services/client-visits";
import { dayLegs, travelMinutes, visitState } from "@/lib/domain/travel";
import { travelByDay } from "@/lib/services/travel";
import { LegLine } from "./travel-line";
import { CheckInHereForm, LunchButton, MoveForm, ReachedForm, VisitEndForm } from "./extra-forms";
import { OthersTab, PhotosTab, ReviewBadge, Thumb, VisitsTab, WorkersTab } from "./extra-tabs";
import { CorrectAttendanceForm, LeaveCancelDecisionForm, LeaveCancelRequestForm, LeaveDecisionForm, SeniorLeaveCancelForm, LeaveRequestForm, LunchShiftForm, ReportingOverrideForm, RequestDecisionForm, RequestForm, ScheduleForm } from "./forms";
import { isSeniorManagement, leaveCancelsToDecide, passedLeavesToChange } from "@/lib/services/leave-cancel";
import { MarkCard } from "./mark-card";
import { clientDays, withDay } from "@/lib/services/client-days";
import { mineToDecide, routeForm, withOtherSeniors } from "@/lib/services/request-routing";
import { ClientHolidayButton, ClientHolidayDecision } from "./client-holiday";
import { FollowingCard, RouteLine } from "./request-line";
import { decideClientHolidayAction, raiseClientHolidayAction } from "./actions";
import { DayFlow, DayStep, LockedButton } from "./day-flow";
import { DayFlags } from "./day-flags";
import { LiveClock } from "@/components/live-clock";
import { Building2, CalendarDays } from "lucide-react";
import { LocationPassesTab, MyLocationPasses, pendingPassCount } from "./location-pass";

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

export default async function AttendancePage({ searchParams }: PageProps<"/app/attendance">) {
  const ctx = await requireCapability("attendance.mark_own");
  const sp = await searchParams;
  // Street addresses of recent map points still without one (tracker S.No. 194), after the page is sent.
  after(() => fillMissingAddresses(ctx.organization.id, 15).then(() => undefined, () => undefined));
  const attendanceOnly = isAttendanceOnly(ctx);
  const viewAll = can(ctx, "attendance.view_all");
  const firmAttendance = seesFirm(ctx, "attendance.view_all");
  // Team Lead = the person others report to (or an administrator, for everyone).
  const myTeam = await reporteeIds(ctx);
  const lead = can(ctx, "org.manage") || myTeam.length > 0;
  const markOthers = can(ctx, "attendance.mark_others");
  const manageWorkers = can(ctx, "attendance.workers");
  const [photoChecks, requestCount, leaveCount] = await Promise.all([pendingPhotoChecks(ctx), pendingRequestCount(ctx), prisma.leaveRequest.count({ where: { organizationId: ctx.organization.id, ...mineToDecide(ctx), status: "PENDING" } })]);
  // Requests come to one senior (S.No. 231): whoever has one waiting sees the deciding side too.
  const decides = lead || requestCount > 0 || leaveCount > 0;
  const seePhotos = viewAll || can(ctx, "attendance.review_photos") || photoChecks > 0;
  const correctRight = canCorrectAttendance(ctx);
  const passCount = correctRight ? await pendingPassCount(ctx) : 0;
  const allowed: Record<string, boolean> = { correct: correctRight, location: correctRight, team: viewAll, myteam: myTeam.length > 0, leave: true, holidays: true, requests: true, schedules: lead, others: markOthers, photos: seePhotos, visits: viewAll, workers: manageWorkers };
  // Team Lead portal: "My team" (only those who report to them) and "All attendance" (everyone, with the right).
  // Links to the team list from a lead who cannot see everyone open their own team.
  const requested = sp.tab === "team" && !viewAll && myTeam.length ? "myteam" : sp.tab;
  const tab = typeof requested === "string" && allowed[requested] ? requested : "mine";
  const today = todayIso(ctx);
  const tz = ctx.organization.timezone;
  const policy = await getPolicy(ctx.organization.id);
  const policyRow = policy.row;
  const labels = workLocationLabels(policyRow.officeName);
  /** "Client visit · Tri International" — where someone was at mark-in or mark-out. */
  const placeText = (loc: keyof typeof labels, place?: string | null) => `${labels[loc]}${loc !== "OFFICE" && place ? ` · ${place}` : ""}`;
  const lunchAllowance = lunchAllowanceMinutes(policyRow.lunchStart, policyRow.lunchEnd);

  return (
    <>
      <PageHeader icon={<CalendarDays />} title="Attendance" description="Mark in and out with your location, inform your Team Lead, and see how each day counts under the office rules."
        actions={<span className="flex flex-wrap gap-4">{!attendanceOnly && <Link href="/app/notifications?tab=requests" className="text-sm font-medium text-brand-700 hover:underline">All requests in one place</Link>}<Link href="/app/rules" className="text-sm font-medium text-brand-700 hover:underline">Office rules</Link></span>} />
      <TabNav
        current={tab}
        tabs={[
          { key: "mine", label: "My attendance", href: "/app/attendance" },
          { key: "requests", label: decides ? "Requests & intimations" : "Inform / request", href: "/app/attendance?tab=requests", ...(requestCount ? { count: requestCount } : {}) },
          { key: "leave", label: "Leave", href: "/app/attendance?tab=leave", ...(leaveCount ? { count: leaveCount } : {}) },
          { key: "holidays", label: "Holidays", href: "/app/attendance?tab=holidays" },
          ...(myTeam.length ? [{ key: "myteam", label: "My team", href: "/app/attendance?tab=myteam" }] : []),
          ...(viewAll ? [{ key: "team", label: firmAttendance ? (myTeam.length ? "All attendance" : "Team attendance") : "My line (all levels)", href: "/app/attendance?tab=team" }] : []),
          ...(lead ? [{ key: "schedules", label: "Team timings", href: "/app/attendance?tab=schedules" }] : []),
          ...(markOthers ? [{ key: "others", label: "Mark for others", href: "/app/attendance?tab=others" }] : []),
          ...(seePhotos ? [{ key: "photos", label: "Photo check", href: "/app/attendance?tab=photos", ...(photoChecks ? { count: photoChecks } : {}) }] : []),
          ...(viewAll ? [{ key: "visits", label: "Client visits", href: "/app/attendance?tab=visits" }] : []),
          ...(correctRight ? [{ key: "correct", label: "Correct attendance", href: "/app/attendance?tab=correct" }] : []),
          ...(correctRight ? [{ key: "location", label: "Location permissions", href: "/app/attendance?tab=location", ...(passCount ? { count: passCount } : {}) }] : []),
          ...(manageWorkers ? [{ key: "workers", label: "Daily workers", href: "/app/attendance?tab=workers" }] : []),
        ]}
      />
      {passCount > 0 && tab !== "location" && (
        <div className="mb-4"><Notice tone="warn">{passCount === 1 ? "1 person asks" : `${passCount} people ask`} to mark attendance away from the set location. <Link href="/app/attendance?tab=location" className="font-medium underline">Decide now</Link></Notice></div>
      )}
      {tab === "mine" && !attendanceOnly && <BirthdaysOnLanding ctx={ctx} page="/app/attendance" />}
      {tab === "mine" && <Mine />}
      {tab === "requests" && <Requests />}
      {tab === "others" && <OthersTab ctx={ctx} />}
      {(tab === "team" || tab === "myteam") && <Team scope={tab} />}
      {tab === "schedules" && <Schedules />}
      {tab === "photos" && <PhotosTab ctx={ctx} sp={sp} today={today} />}
      {tab === "visits" && <VisitsTab ctx={ctx} sp={sp} today={today} />}
      {tab === "workers" && <WorkersTab ctx={ctx} sp={sp} today={today} />}
      {tab === "leave" && <Leave />}
      {tab === "holidays" && <HolidayCalendar ctx={ctx} />}
      {tab === "correct" && <Correct />}
      {tab === "location" && <LocationPassesTab ctx={ctx} />}
    </>
  );

  /** Where the day started and, when it ended somewhere else, where it ended (1 Dec 2026). */
  function WhereCell({ r }: { r: { workLocation: keyof typeof labels | null; workPlace: string | null; timeOut: Date | null; timeOutWorkLocation: keyof typeof labels | null; timeOutWorkPlace: string | null } }) {
    if (!r.workLocation) return <>—</>;
    const inText = placeText(r.workLocation, r.workPlace);
    const outLoc = r.timeOutWorkLocation ?? r.workLocation;
    const outText = placeText(outLoc, r.timeOutWorkPlace ?? (outLoc === r.workLocation ? r.workPlace : null));
    if (!r.timeOut || outText === inText) return <>{inText}</>;
    return (
      <span className="block space-y-0.5">
        <span className="block"><span className="text-muted">In:</span> {inText}</span>
        <span className="block"><span className="text-muted">Out:</span> {outText}</span>
      </span>
    );
  }

  /**
   * Clients for "Client office / Client visit": the person's allocated ones first, then the others they see
   * (a Senior: their line's; owner / administrators: every client). Any other place can still be typed.
   */
  async function placeClientOptions() {
    // Tracker S.No. 77: the list was empty for anyone not allocated that day; each client shows its opening time.
    const [mineToday, allClients] = await Promise.all([
      ownWorkClientOptions(ctx, dateOnly(today)),
      prisma.client.findMany({ where: { AND: [clientScope(ctx), { status: { in: ["ACTIVE", "ON_HOLD"] } }] }, orderBy: { tradeName: "asc" }, select: { id: true, tradeName: true, officeOpensAt: true } }),
    ]);
    const allocatedIds = new Set(can(ctx, "org.manage") ? [] : mineToday.map((c) => c.value));
    return allClients
      .map((c) => ({ name: c.tradeName, opens: c.officeOpensAt, mine: allocatedIds.has(c.id) }))
      .sort((x, y) => Number(y.mine) - Number(x.mine) || x.name.localeCompare(y.name));
  }

  async function Mine() {
    const clientNames = await placeClientOptions();
    if (!ctx.employee) {
      // The owner and administrators get their attendance record at their first mark-in.
      if (!can(ctx, "org.manage")) return <EmptyState kind="people" title="No staff record">Your login is not linked to an employee, so there is no attendance to mark.</EmptyState>;
      return (
        <Card title={`Today · ${formatDate(dateOnly(today))}`} className="max-w-xl">
          <div className="mb-4 border-b border-line pb-4"><LiveClock timeZone={tz} /></div>
          <MarkCard action={markAction.bind(null, "in")} kind="in" showLateReason={false} labels={labels} clients={clientNames} firmStart={policyRow.officeStart} photo={policyRow.attendancePhoto} />
          <p className="mt-4 border-t border-line pt-3 text-xs text-muted">Marking in here works exactly as it does for your team, so you can try it yourself. Your name then also appears in Team attendance.</p>
        </Card>
      );
    }
    const me = ctx.employee.id;
    const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : today.slice(0, 7);
    const { start, end } = monthRange(`${month}-01`);
    const day = dateOnly(today);
    const [todayRec, records, emp, visits, missed, leaveToday, myForms, pay, plans, holidays, travels, cd, route] = await Promise.all([
      prisma.attendanceRecord.findFirst({ where: { employeeId: me, attendanceDate: day }, orderBy: { createdAt: "desc" }, include: { timeInProxyBy: { select: { name: true } } } }),
      prisma.attendanceRecord.findMany({ where: { employeeId: me, attendanceDate: { gte: start, lte: end } }, orderBy: { attendanceDate: "asc" } }),
      prisma.employee.findUniqueOrThrow({ where: { id: me }, select: { id: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true, siteName: true, rulesAcknowledgedAt: true, allowedWorkLocations: true } })
        .then((e) => withDay(ctx.organization.id, e, day)),
      myVisitsToday(ctx),
      // Earlier days (last month) with a time in and no time out: their hours cannot be counted.
      prisma.attendanceRecord.findMany({
        where: { employeeId: me, attendanceDate: { lt: day, gte: addDays(day, -31) }, timeIn: { not: null }, timeOut: null, status: { in: ["PRESENT", "HALF_DAY"] } },
        orderBy: { attendanceDate: "asc" },
        select: { attendanceDate: true },
      }),
      prisma.leaveRequest.findFirst({ where: { employeeId: me, status: { in: ["APPROVED", "PENDING"] }, fromDate: { lte: day }, toDate: { gte: day } } }),
      prisma.attendanceRequest.findMany({ where: { employeeId: me, requestDate: day, status: { not: "CANCELLED" } } }),
      payrollForMonth(ctx, month, me),
      myPlanStatus(ctx),
      holidaySet(ctx.organization.id, day, day),
      myTravelsToday(ctx),
      clientDays(ctx.organization.id, day, day, [me]),
      routeForm(ctx),
    ]);
    const closedClient = cd.holiday(me, today), fixedWeek = cd.week(me, today);
    const now = new Date();
    const nowMin = minutesOfDayInTz(now, tz);
    const schedule = scheduleOf(policy, emp, todayRec);
    const myTeam = teamOf(emp.attendanceProfile);
    // Multi-client visit team (2 Dec 2026): the shorter client day, while it still applies — before mark-in,
    // or marked in at the office and not yet out (marking out at a client shortens the day).
    const clientDay = myTeam === "MULTI_CLIENT" && !todayRec?.timeOut && !isClientPlace(todayRec?.workLocation)
      ? scheduleAtMarkOut(policy.times, emp, schedule, todayRec?.workLocation ?? "OFFICE", "CLIENT_VISIT")
      : null;
    // Only the places the Team Lead set in Team timings (all three when nothing is set); at mark-out,
    // also the place marked in at.
    const myPlaces = allowedWorkLocations(emp.allowedWorkLocations);
    const pick = (ls: string[]) => Object.fromEntries((Object.keys(labels) as (keyof typeof labels)[]).filter((k) => ls.includes(k)).map((k) => [k, labels[k]])) as typeof labels;
    const myLabels = pick(myPlaces);
    const outLabels = pick([...myPlaces, ...(todayRec?.workLocation ? [todayRec.workLocation] : [])]);
    const reminderDue = markOutReminderDue(now, policyRow.markOutReminderAt, tz);
    const markedInOpen = !!todayRec?.timeIn && !todayRec.timeOut;
    const currentVisit = visits.find((v) => !v.endedAt) ?? null;
    // Move to → Reached → check in (client, 21 Dec 2026).
    const where = visitState(visits, travels, isClientPlace(todayRec?.workLocation) ? todayRec?.workPlace ?? null : null);
    const legs = dayLegs({ visits, travels, lunch: { out: todayRec?.lunchOutAt ?? null, in: todayRec?.lunchInAt ?? null }, now });
    const travelled = travelMinutes(legs);
    const reachedClientId = where.kind === "reached" ? travels.filter((t) => t.endedBy === "REACHED").at(-1)?.toClientId ?? null : null;
    const [clients, pendency] = markedInOpen
      ? await Promise.all([visitClientOptions(ctx), currentVisit?.clientId ? pendencyIfVisible(ctx, currentVisit.clientId, me) : Promise.resolve(null)])
      : [[], null];
    const lunchTaken = todayRec ? lunchMinutes(todayRec.lunchOutAt, todayRec.lunchInAt, now) : null;
    const lunchFrom = todayRec?.lunchShiftedTo ?? policyRow.lunchStart;
    const lunchTo = hhmm(hhmmToMinutes(lunchFrom) + lunchAllowance);
    const lateNow = nowMin > schedule.graceUntil;
    const pastCutoff = nowMin >= schedule.absentAt && ctx.role !== "OWNER";
    const form = (k: string) => myForms.find((f) => f.kind === k);
    const ot = form("OVERTIME");
    const lateForm = form("LATE_ARRIVAL");
    const lateOk = lateForm?.status === "PENDING" || lateForm?.status === "APPROVED";
    const early = form("EARLY_LEAVE");
    const row = pay.rows[0];
    const s = row?.score;
    const scoreBy = new Map((s?.days ?? []).map((d) => [d.iso, d]));
    const weeklyOff = form("WEEKLY_OFF")?.status === "APPROVED";
    const off = cd.off(me, today, holidays) || weeklyOff;
    // "Client office closed": waiting, or other work given for the day (then check in as usual, whatever the time).
    const closedForm = form("CLIENT_HOLIDAY");
    const otherWork = closedForm?.status === "REJECTED" ? closedForm.task : null;
    const outWarning = !markedInOpen ? null
      : nowMin < schedule.halfDayBefore ? `It is before ${hhmm(schedule.halfDayBefore)}: leaving now counts as a half day${early?.status === "APPROVED" ? "" : ", and leaving early needs your Team Lead's permission"}.`
      : nowMin < schedule.end && early?.status !== "APPROVED" ? `Your day ends at ${hhmm(schedule.end)}. Leaving before that needs your Team Lead's permission.`
      : nowMin > schedule.overtimeAfter && ot?.status !== "APPROVED" ? `You are past ${hhmm(schedule.overtimeAfter)} without approved overtime: the extra time is not counted.`
      : null;
    const outWarningFull = outWarning && clientDay && nowMin < schedule.end ? `${outWarning} Marking out at a client: your day ends at ${hhmm(clientDay.end)}.` : outWarning;
    const needsRules = !hasAcceptedRules(emp.rulesAcknowledgedAt, policyRow.updatedAt);

    return (
      <div className="space-y-6">
        {needsRules && !attendanceOnly && (
          <Notice tone="info">
            Please read the <Link href="/app/rules" className="font-medium underline">Leave, Timing and Office Decorum rules</Link> and accept them. They decide how every day below is counted.
          </Notice>
        )}
        <MyLocationPasses ctx={ctx} />
        <div className="grid gap-6 lg:grid-cols-[1fr_2fr]">
          <Card title={`Today · ${formatDate(day)}`}>
            <div className="mb-3 border-b border-line pb-4"><LiveClock timeZone={tz} /></div>
            <p className="mb-4 text-xs text-muted">
              {TEAM_WORDS[myTeam]}{myTeam === "ONSITE" && emp.siteName ? ` · ${emp.siteName}` : ""}: <strong className="text-ink">{hhmm(schedule.start)}–{hhmm(schedule.end)}</strong>
              {clientDay && <> ({hhmm(clientDay.start)}–{hhmm(clientDay.end)} on a day at a client)</>}
              {" "}· grace till {hhmm(schedule.graceUntil)} · not in by {hhmm(schedule.absentAt)} = absent
              {myTeam === "DRIVER" && <> · overtime after {Math.round(((schedule.end - schedule.start) / 60) * 100) / 100} h at ₹{policy.numbers.driverOvertimeRate ?? 100}/h, counted from your check-in and check-out</>}
            </p>
            {emp.reportingOverride && (
              <Notice tone="info">Your reporting time today was changed to <strong>{emp.reportingOverride}</strong> by the administrator. You are not late if you mark in by {hhmm(schedule.graceUntil)}.</Notice>
            )}
            {fixedWeek && !fixedWeek.off && <p className="mb-3 text-xs text-muted">Timing of {fixedWeek.client} today: <strong className="text-ink">{fixedWeek.opens}–{fixedWeek.closes}</strong>.</p>}
            {otherWork && !todayRec?.timeIn && <div className="mb-3"><Notice tone="info">Your senior gave you other work today: <strong>{otherWork}</strong>. Check in there as usual; the late start is not counted.</Notice></div>}
            {closedForm?.status === "PENDING" && <div className="mb-3"><Notice tone="info">Your client holiday request for today is waiting{closedForm.approverEmployeeId ? "" : " with the administrators"}. You are not marked absent while it waits.</Notice></div>}
            {closedClient && !todayRec?.timeIn ? (
              <Notice tone="ok">Today is a <strong>client holiday</strong> ({closedClient}): paid, not leave. If you work today, mark in as usual.</Notice>
            ) : todayRec?.autoAbsentAt || (todayRec?.status === "ABSENT" && !todayRec.timeIn) ? (
              <Notice tone="danger">
                You were marked <strong>Absent</strong> by the ERP at {formatTime(todayRec.autoAbsentAt ?? todayRec.updatedAt, tz)}.{" "}
                {lateOk
                  ? <>Your late / half-day form is with your Team Lead. Once it is approved, the Absent mark is removed and you can mark in with your actual time.</>
                  : <>Coming late or for a half day? <Link href="/app/attendance?tab=requests&kind=LATE_ARRIVAL" className="font-medium underline">{lateForm?.status === "REJECTED" ? "Send the late / half-day form again" : "Send a late / half-day form"}</Link>; when your Team Lead approves it (even after {hhmm(schedule.absentAt)}), you can mark in.{" "}
                    {!leaveToday && <>Not coming? <Link href="/app/attendance?tab=leave" className="font-medium underline">Raise a leave request</Link>.</>}</>}
              </Notice>
            ) : todayRec?.status === "LEAVE" || (leaveToday && !todayRec?.timeIn && !leaveToday.isHalfDay) ? (
              <Notice tone="info">You are on leave today{leaveToday?.status === "PENDING" ? " (request waiting for your Team Lead)" : ""}.</Notice>
            ) : off && !todayRec?.timeIn ? (
              <Notice tone="info">{weeklyOff ? "Today is your weekly off (approved)." : fixedWeek?.off ? `Today is the weekly off of ${fixedWeek.client}.` : "Today is a Sunday or office holiday."} If you are working, you can still mark in{weeklyOff ? "" : " — send the “Worked on Sunday / holiday” form to have it paid as an extra day"}.</Notice>
            ) : null}
            {(() => {
              const canMarkIn = !todayRec?.timeIn && !todayRec?.autoAbsentAt && todayRec?.status !== "LEAVE" && (!pastCutoff || !!leaveToday || lateOk || !!otherWork || !!closedClient);
              if (!todayRec?.timeIn && !canMarkIn) {
                return !todayRec && pastCutoff && !off && closedForm?.status !== "PENDING" ? (
                  <Notice tone="danger">It is past {hhmm(schedule.absentAt)} and you have not marked in, so today counts as <strong>Absent</strong>. <Link href="/app/attendance?tab=leave" className="font-medium underline">Raise a leave request</Link> if you are on leave, or <Link href="/app/attendance?tab=requests&kind=LATE_ARRIVAL" className="font-medium underline">send a late / half-day form</Link> if you are coming.</Notice>
                ) : null;
              }
              const inAt = todayRec?.timeIn ?? null;
              const outAt = todayRec?.timeOut ?? null;
              const inPlace = todayRec?.workLocation ? placeText(todayRec.workLocation, todayRec.workPlace) : null;
              const outLoc = todayRec?.timeOutWorkLocation ?? todayRec?.workLocation ?? null;
              const outPlace = outLoc ? placeText(outLoc, todayRec?.timeOutWorkPlace ?? (outLoc === todayRec?.workLocation ? todayRec?.workPlace : null)) : null;
              const onLunch = !!todayRec?.lunchOutAt && !todayRec.lunchInAt;
              const worked = inAt && outAt ? minutesToHhmm((outAt.getTime() - inAt.getTime()) / 60000) : null;
              const dayScore = scoreBy.get(today);
              return (
                <>
                  <DayFlow>
                    {/* 1 · Mark in */}
                    <DayStep n={1} title="Mark in" state={inAt ? "done" : "active"} hint={inAt ? undefined : `Day ${hhmm(schedule.start)}–${hhmm(schedule.end)}`}
                      summary={inAt ? <>
                        <span className="font-medium">{formatTime(inAt, tz)}</span>{inPlace && <> · {inPlace}</>}
                        {todayRec?.timeInProxyBy && <span className="block text-xs">Recorded for you by {todayRec.timeInProxyBy.name} with your photo.</span>}
                        {todayRec?.markedOnRequest && <span className="block text-xs">Marked on your request.</span>}
                        {!outAt && dayScore && <span className="mt-1 block"><DayFlags s={dayScore} halfDayAt={hhmm(schedule.halfDayBefore)} /></span>}
                      </> : undefined}>
                      {nowMin < schedule.start && !form("LATE_ARRIVAL") && (
                        <p className="mb-3 text-sm">Running late? <Link href="/app/attendance?tab=requests&kind=LATE_ARRIVAL" className="font-medium text-brand-700 hover:underline">Inform your Team Lead before {hhmm(schedule.start)}</Link>.</p>
                      )}
                      {lateForm && <p className="mb-3 text-sm text-muted">You told your Team Lead you would arrive at {lateForm.atTime}{lateForm.status === "REJECTED" ? " (not accepted)" : ""}.</p>}
                      {!pastCutoff && (() => {
                        const markForm = form("MARK_ATTENDANCE");
                        return markForm?.status === "PENDING" ? (
                          <div className="mb-3"><Notice tone="info">Your request to mark your attendance (reached {markForm.atTime}) is with {markForm.escalatedAt ? "the administrators" : "your seniors"}. It must be marked before {hhmm(schedule.absentAt)}. <Link href="/app/attendance?tab=requests" className="font-medium underline">{markForm.escalatedAt ? "See it" : "Send it to the admin"}</Link></Notice></div>
                        ) : markForm?.status === "REJECTED" ? (
                          <p className="mb-3 text-sm text-danger">Your request to mark attendance was not accepted{markForm.decisionNote ? `: ${markForm.decisionNote}` : ""}. Mark in yourself below.</p>
                        ) : (
                          <p className="mb-3 text-sm">Forgot, or can&apos;t mark in (phone, location, network)? <Link href="/app/attendance?tab=requests&kind=MARK_ATTENDANCE" className="font-medium text-brand-700 hover:underline">Ask your seniors to mark your attendance</Link> — before {hhmm(schedule.absentAt)}.</p>
                        );
                      })()}
                      {emp.allowedWorkLocations.length > 0 && <p className="mb-2 text-xs text-muted">Your Team Lead has set where you work: {myPlaces.map((l) => labels[l]).join(", ")}.</p>}
                      <MarkCard action={markAction.bind(null, "in")} kind="in" showLateReason={lateNow} labels={myLabels} clients={clientNames} firmStart={policyRow.officeStart} photo={policyRow.attendancePhoto} defaultLocation={myPlaces.length === 1 ? myPlaces[0] : emp.attendanceProfile === "ONSITE" && myPlaces.includes("CLIENT_OFFICE") ? "CLIENT_OFFICE" : null} defaultPlace={emp.siteName} team={myTeam}
                        warning={lateNow ? `It is past ${hhmm(schedule.graceUntil)}, so this counts as a late arrival${nowMin - schedule.start > policy.numbers.veryLateAfterMinutes ? " of more than an hour (a half day)" : ""}.` : null} />
                    </DayStep>

                    {/* 2 · Lunch */}
                    <DayStep n={2} title="Lunch" hint={`${lunchFrom}–${lunchTo} · ${lunchAllowance} min${todayRec?.lunchShiftedTo ? " · moved by your Team Lead" : ""}`}
                      state={!inAt ? "locked" : outAt || todayRec?.lunchInAt ? "done" : "active"}
                      summary={!inAt ? <>Opens after you mark in.<br /><LockedButton><UtensilsCrossed className="size-4" aria-hidden /> Start lunch</LockedButton></>
                        : todayRec?.lunchInAt ? <>
                          <span className="font-medium">{formatTime(todayRec.lunchOutAt, tz)} – {formatTime(todayRec.lunchInAt, tz)}</span> · {minutesToHhmm(lunchTaken ?? 0)}
                          {lunchOverMinutes(lunchTaken, lunchAllowance) > 0 && <> · <Badge tone="warn">{minutesToHhmm(lunchOverMinutes(lunchTaken, lunchAllowance))} over</Badge></>}
                        </>
                        : outAt ? "No lunch break taken."
                        : onLunch ? <>On lunch since <strong className="text-ink">{formatTime(todayRec!.lunchOutAt, tz)}</strong> ({minutesToHhmm(lunchTaken ?? 0)} so far).</>
                        : <>Never more than {lunchAllowance} minutes.</>}>
                      <LunchButton action={lunchAction.bind(null, onLunch ? "in" : "out")} kind={onLunch ? "in" : "out"} />
                    </DayStep>

                    {/* 3 · Mark out */}
                    <DayStep n={3} title="Mark out" last state={!inAt ? "locked" : outAt ? "done" : "active"} hint={outAt ? undefined : `Day ends ${hhmm(schedule.end)}`}
                      summary={!inAt ? <>Opens after you mark in. Choose where you are at the end of the day — it can be another place.<br /><LockedButton tone="out"><MapPin className="size-4" aria-hidden /> Mark out</LockedButton></>
                        : outAt ? <><span className="font-medium">{formatTime(outAt, tz)}</span>{outPlace && <> · {outPlace}</>} · worked <strong className="text-ink">{worked}</strong></>
                        : undefined}>
                      {reminderDue && <div className="mb-3"><Notice tone="warn">It is past {policyRow.markOutReminderAt}. Remember to mark out before you leave, so your hours and salary are worked out correctly.</Notice></div>}
                      <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                        {early ? <span className="text-muted">Leave early at {early.atTime}: <StatusBadge status={early.status} /></span>
                          : nowMin < schedule.end && <Link href="/app/attendance?tab=requests&kind=EARLY_LEAVE" className="font-medium text-brand-700 hover:underline">Need to leave early?</Link>}
                        {ot ? <span className="text-muted">Overtime{ot.atTime ? ` till ${ot.atTime}` : ""}: <StatusBadge status={ot.status} /></span>
                          : nowMin < schedule.overtimeAfter && <Link href="/app/attendance?tab=requests&kind=OVERTIME" className="font-medium text-brand-700 hover:underline">Need to stay after {hhmm(schedule.overtimeAfter)}?</Link>}
                      </div>
                      {onLunch && <p className="mb-3 rounded-lg bg-info-bg px-3 py-2 text-xs text-info">You are on lunch: marking out also ends your lunch break.</p>}
                      <MarkCard action={markAction.bind(null, "out")} kind="out" showLateReason={false} labels={outLabels} clients={clientNames} firmStart={policyRow.officeStart} photo={policyRow.attendancePhoto} defaultLocation={todayRec?.workLocation ?? null} defaultPlace={todayRec?.workPlace ?? null} warning={outWarningFull} team={myTeam}
                        early={{ endsAt: zonedDateTime(today, schedule.end, tz).getTime(), endText: hhmm(schedule.end), halfDayAt: zonedDateTime(today, schedule.halfDayBefore, tz).getTime(), halfDayText: hhmm(schedule.halfDayBefore),
                          atClient: clientDay ? { endsAt: zonedDateTime(today, clientDay.end, tz).getTime(), endText: hhmm(clientDay.end), halfDayAt: zonedDateTime(today, clientDay.halfDayBefore, tz).getTime(), halfDayText: hhmm(clientDay.halfDayBefore) } : null,
                          permission: early ? (early.status === "APPROVED" ? "APPROVED" : early.status === "PENDING" ? "PENDING" : early.status === "REJECTED" ? "REJECTED" : null) : null, permissionAt: early?.atTime ?? null, tz }} />
                    </DayStep>
                  </DayFlow>
                  {outAt && inAt && (
                    <div className="mt-4 rounded-xl border border-ok/25 bg-ok-bg/50 p-3.5">
                      <p className="flex items-center gap-2 text-sm font-semibold text-ok"><CircleCheck className="size-4" aria-hidden /> Day complete</p>
                      <p className="mt-1 text-sm text-ink">{formatTime(inAt, tz)} – {formatTime(outAt, tz)} · <strong>{worked}</strong> worked{todayRec?.lunchInAt ? <> · lunch {minutesToHhmm(lunchTaken ?? 0)}</> : null}</p>
                      {dayScore && <div className="mt-2"><DayFlags s={dayScore} halfDayAt={hhmm(schedule.halfDayBefore)} /></div>}
                    </div>
                  )}
                </>
              );
            })()}
            {!todayRec?.timeIn && !closedClient && !off && todayRec?.status !== "LEAVE" && closedForm?.status !== "PENDING" && route && route.clients.length > 0 && (
              <ClientHolidayButton action={raiseClientHolidayAction} route={route} today={today} min={toIsoDate(addDays(day, -7))} />
            )}
          </Card>
          <div className="space-y-4">
            {/* Client visits sit beside the day card (client, 3 Dec 2026: the space there was empty). */}
            {!attendanceOnly && (markedInOpen || visits.length > 0 || travels.length > 0) && (
            <Card title="Client visits & travel today" icon={<MapPin />} actions={travelled > 0 && <Badge tone="info">Travel {minutesToHhmm(travelled)}</Badge>}>
              {(visits.length > 0 || legs.length > 0) && (
                <ol className="mb-4 space-y-1.5 text-sm">
                  {[
                    ...visits.map((v) => ({ at: v.startedAt, id: v.id, v, l: null })),
                    ...legs.map((l) => ({ at: l.start, id: `t${l.start.getTime()}`, v: null, l })),
                  ].sort((a, b) => a.at.getTime() - b.at.getTime()).map(({ id, v, l }) => v ? (
                    <li key={id} className="flex flex-wrap items-center gap-x-2">
                      <MapPin className="size-3.5 text-muted" aria-hidden />
                      <strong>{v.placeName}</strong>
                      <span className="text-xs text-muted">{formatTime(v.startedAt, tz)} – {v.endedAt ? formatTime(v.endedAt, tz) : "now"}{v.endedAt && ` · ${minutesToHhmm((v.endedAt.getTime() - v.startedAt.getTime()) / 60000)}`}</span>
                      {!v.endedAt && <Badge tone="info">You are here</Badge>}
                    </li>
                  ) : <LegLine key={id} leg={l!} tz={tz} />)}
                </ol>
              )}
              {currentVisit && pendency && (pendency.tasks.length > 0 || pendency.pending.length > 0) && (
                <div className="mb-4 rounded-lg border border-info/25 bg-info-bg p-3 text-sm">
                  <p className="mb-1 font-medium text-info">Pending for {currentVisit.placeName}</p>
                  <ul className="list-disc space-y-0.5 pl-5">
                    {pendency.tasks.map((t) => <li key={t.id}><Link href={`/app/tasks/${t.id}`} className="hover:underline">{t.title}</Link>{t.dueAt && <span className="text-xs text-muted"> · due {formatDate(t.dueAt)}</span>}</li>)}
                    {pendency.pending.map((p) => <li key={p.id}>{p.requestDescription}<span className="text-xs text-muted"> · {p.pendingWith === "CLIENT" ? "from the client" : "with you"}{p.dueBy && `, due ${formatDate(p.dueBy)}`}</span></li>)}
                  </ul>
                </div>
              )}
              {markedInOpen ? (
                <div className="space-y-3">
                  {where.kind === "moving" ? (
                    <>
                      <p className="rounded-lg border border-info/25 bg-info-bg p-3 text-sm">On the way to <strong>{where.place}</strong> since {formatTime(where.since, tz)}. This time counts as travel, not free time.</p>
                      <ReachedForm action={reachedAction} place={where.place} />
                      <details className="text-sm"><summary className="cursor-pointer text-brand-700">Going somewhere else instead?</summary><div className="pt-3"><MoveForm action={moveToAction} clients={clients} mode="moving" /></div></details>
                    </>
                  ) : where.kind === "reached" ? (
                    <>
                      <p className="text-sm">You reached <strong>{where.place}</strong> at {formatTime(where.since, tz)}. Check in to start your visit.</p>
                      <CheckInHereForm action={startVisitAction} place={where.place} clientId={reachedClientId} />
                      <details className="text-sm"><summary className="cursor-pointer text-brand-700">Going somewhere else instead?</summary><div className="pt-3"><MoveForm action={moveToAction} clients={clients} mode="free" /></div></details>
                    </>
                  ) : (
                    <>
                      <p className="text-xs text-muted">{where.kind === "at"
                        ? "Finished here? Choose where you go next: it checks you out and your travel time starts."
                        : "Visiting clients today? Press Move to when you leave and Reached when you arrive, then check in. The time in between counts as travel. Your office can see where you are, and you see what is pending for that client."}</p>
                      <MoveForm key={where.kind} action={moveToAction} clients={clients} mode={where.kind} />
                      {where.kind === "at" && <VisitEndForm action={endVisitAction} />}
                    </>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted">Visits and travel end automatically when you mark out.</p>
              )}
            </Card>
          )}
            {s && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Days present" value={s.worked + s.halfDays * 0.5} icon={<UserCheck />} tone="ok" />
                <Stat label="Leave" value={s.paidLeave + s.unpaidLeave + s.excessLeave + s.sandwichDays} hint={`${s.paidLeave} paid of ${policy.numbers.paidLeavesPerMonth} allowed`} icon={<CalendarOff />} tone="info" />
                {s.clientHolidays ? <Stat label="Client holidays" value={s.clientHolidays} hint="Paid, not leave" icon={<Building2 />} tone="info" /> : null}
                <Stat label="Late arrivals" value={s.lateArrivals + s.veryLateArrivals} hint={`${s.lateArrivals % policy.numbers.lateArrivalsPerHalfDay} of ${policy.numbers.lateArrivalsPerHalfDay} toward the next ½ day${s.lateExcused ? ` · ${s.lateExcused} excused` : ""}`} icon={<Clock4 />} tone={s.lateArrivals + s.veryLateArrivals ? "warn" : "neutral"} />
                <Stat label="Deducted (days)" value={s.unpaidDays} hint={s.unpaidDays ? "Absences, half days, unpaid leave" : "Nothing deducted"} tone={s.unpaidDays ? "danger" : "ok"} href="/app/payroll" />
                <Stat label="Approved overtime" value={minutesToHhmm(s.overtimeMinutes)} hint={s.stayedUnapprovedMinutes ? `${minutesToHhmm(s.stayedUnapprovedMinutes)} not approved` : "Real minutes after 6:45 PM"} icon={<MoonStar />} />
                {s.requestMarked > 0 && <Stat label="Marked on request" value={s.requestMarked} hint={`${Math.min(s.requestMarked, policyRow.requestMarksPerMonth)} of ${policyRow.requestMarksPerMonth} allowed${s.requestHalfDays ? ` · ${s.requestHalfDays} counted as ½ day` : ""}`} tone={s.requestHalfDays ? "danger" : "info"} />}
                <Stat label="Absent" value={s.absent} hint={s.absentUnrequested ? `${s.absentUnrequested} without a request (counts double)` : undefined} tone={s.absent ? "danger" : "neutral"} />
                {plans && <Stat label="EOD fines" value={`₹${row.fines.eodMissed.length * policyRow.eodPenaltyRupees}`} hint={row.fines.eodMissed.length ? `${row.fines.eodMissed.length} not filed in time` : "All filed in time"} tone={row.fines.eodMissed.length ? "danger" : "neutral"} href="/app/timesheet?tab=plan" />}
                {(() => { const b = noLeaveBonusDays(s, policy.numbers); return <Stat label="No-leave bonus" value={b ? `+${b} day${b === 1 ? "" : "s"}` : "—"} hint={!s.leaveTaken ? "On track: no leave so far" : b ? `${s.leaveTaken} day${s.leaveTaken === 1 ? "" : "s"} of leave so far` : "Not this month (leave taken)"} tone={b === policy.numbers.noLeaveBonusDays ? "ok" : "neutral"} />; })()}
              </div>
            )}
            {plans && (
              <Card title="Morning plan & EOD" actions={<Link href="/app/timesheet?tab=plan" className="text-xs font-medium text-brand-700 hover:underline">Open</Link>}>
                <ul className="space-y-1.5 text-sm">
                  <li>Morning plan (due {policyRow.morningPlanBy}): {plans.today.plan?.planSubmittedAt ? <><Badge tone={plans.today.planLate ? "warn" : "ok"}>{plans.today.planLate ? "Sent late" : "Sent"} {formatTime(plans.today.plan.planSubmittedAt, tz)}</Badge>{plans.today.plan.approvedAt && <> <Badge tone="ok">Approved</Badge></>}</> : <Badge tone={now > plans.today.planDueBy ? "danger" : "warn"}>Not sent yet</Badge>}</li>
                  <li>Today&apos;s EOD report: {plans.today.plan?.eodSubmittedAt ? <Badge tone="ok">Filed</Badge> : <span className="text-muted">file it today (or next morning within 1 hour of marking in)</span>}</li>
                  {plans.previous && (
                    <li className="text-danger">EOD for {formatDate(dateOnly(plans.previous.iso))} {plans.previous.view.state === "MISSED" ? `was not filed in time (₹${policyRow.eodPenaltyRupees} fine).` : plans.previous.view.deadlines.openUntil > plans.previous.view.deadlines.fileBy ? "is still due: file it within 1 hour of marking in today." : `is still due: file it before ${formatDateTime(plans.previous.view.deadlines.fileBy, tz)}.`} <Link href={`/app/timesheet?tab=plan&date=${plans.previous.iso}`} className="font-medium underline">File it now</Link></li>
                  )}
                </ul>
              </Card>
            )}
          </div>
        </div>
        {missed.length > 0 && (
          <Notice tone="warn">
            No time out on {missed.map((m) => formatDate(m.attendanceDate)).join(", ")}. Attendance cannot be changed by hand, so hours and overtime for {missed.length === 1 ? "that day" : "those days"} cannot be counted. Always mark out before you leave.
          </Notice>
        )}
        <Card title={`My attendance — ${new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })}`} padded={false}
          actions={<form className="flex items-center gap-2"><input type="month" name="month" defaultValue={month} max={today.slice(0, 7)} aria-label="Month" className="h-8 rounded-md border border-line bg-surface px-2 text-xs" /><button className="h-8 rounded-md border border-line px-2 text-xs hover:bg-subtle">Show</button></form>}>
          {records.length === 0 ? (
            <p className="p-4 text-sm text-muted">No attendance recorded this month.</p>
          ) : (
            <Table minWidth={820}>
              <thead><tr><Th>Date</Th><Th>Status</Th><Th>Where</Th><Th>In</Th><Th>Out</Th><Th>Hours</Th><Th>Lunch</Th><Th>Location</Th><Th>How it counts</Th></tr></thead>
              <tbody>
                {records.map((r) => {
                  const iso = toIsoDate(r.attendanceDate);
                  const sc = scoreBy.get(iso);
                  const lunch = r.lunchInAt ? lunchMinutes(r.lunchOutAt, r.lunchInAt) : null;
                  return (
                    <tr key={r.id}>
                      <Td className="whitespace-nowrap">{formatDate(r.attendanceDate)}</Td>
                      <Td><StatusBadge status={r.status} />{r.autoAbsentAt && <div className="text-xs text-muted">by the ERP at {formatTime(r.autoAbsentAt, tz)}</div>}</Td>
                      <Td className="text-xs"><WhereCell r={r} /></Td>
                      <Td>{formatTime(r.timeIn, tz)}</Td>
                      <Td>{formatTime(r.timeOut, tz)}</Td>
                      <Td>{sc?.times?.workedMinutes != null ? minutesToHhmm(sc.times.workedMinutes) : "—"}</Td>
                      <Td>{lunch !== null ? <>{minutesToHhmm(lunch)}{lunchOverMinutes(lunch, lunchAllowance) > 0 && <div><Badge tone="warn">Long lunch</Badge></div>}</> : "—"}</Td>
                      <Td><LocationCell r={r} /></Td>
                      <Td className="text-xs">
                        {sc && <DayFlags s={sc} halfDayAt={hhmm(scheduleOf(policy, emp, r).halfDayBefore)} />}
                        {r.photoReview && <div className="mt-1"><Badge tone="info">Marked by a colleague</Badge> <ReviewBadge review={r.photoReview === "PENDING" ? null : r.photoReview} /></div>}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
          {s && (s.sandwichDays > 0 || s.days.some((d) => d.kind === "ABSENT" && !records.some((r) => toIsoDate(r.attendanceDate) === d.iso))) && (
            <p className="border-t border-line p-3 text-xs text-muted">
              Also counted: {[
                ...s.days.filter((d) => d.kind === "ABSENT" && !records.some((r) => toIsoDate(r.attendanceDate) === d.iso)).map((d) => `${formatDate(dateOnly(d.iso))} not marked${d.absentUnrequested ? " (no request: counts double)" : ""}`),
                ...s.days.filter((d) => d.sandwiched).map((d) => `${formatDate(dateOnly(d.iso))} counts as leave (Sunday/holiday inside a leave)`),
              ].join(" · ")}
            </p>
          )}
        </Card>
      </div>
    );
  }

  async function Requests() {
    const kind = typeof sp.kind === "string" ? sp.kind : undefined;
    const day = dateOnly(today);
    const [mine, toDecide, emp, markQueue, placeClients, todayRec, usedMarks, route, following] = await Promise.all([
      myRequests(ctx),
      decides ? requestsToDecide(ctx) : Promise.resolve([]),
      ctx.employee ? prisma.employee.findUnique({ where: { id: ctx.employee.id }, select: { id: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true, allowedWorkLocations: true } }).then((e) => (e ? withDay(ctx.organization.id, e, dateOnly(today)) : null)) : Promise.resolve(null),
      markRequestsToDecide(ctx),
      ctx.employee ? placeClientOptions() : Promise.resolve([]),
      ctx.employee ? prisma.attendanceRecord.findFirst({ where: { employeeId: ctx.employee.id, attendanceDate: day } }) : Promise.resolve(null),
      ctx.employee ? requestMarksThisMonth(ctx.employee.id, day) : Promise.resolve(0),
      routeForm(ctx),
      withOtherSeniors(ctx),
    ]);
    const s = scheduleOf(policy, emp, todayRec);
    const nowMin = minutesOfDayInTz(new Date(), tz);
    const markInfo = { cutoff: hhmm(s.absentAt), used: usedMarks, limit: policyRow.requestMarksPerMonth, pastCutoff: nowMin >= s.absentAt, markedIn: !!todayRec?.timeIn };
    const cutoffs = new Map(await Promise.all(markQueue.map(async (r) => [r.id, await cutoffFor(ctx, r.employeeId, r)] as const)));
    const waiting = toDecide.filter((r) => r.status === "PENDING" && r.kind !== "LATE_ARRIVAL");
    const lateNotes = toDecide.filter((r) => r.kind === "LATE_ARRIVAL");
    const when = (d: Date) => (toIsoDate(d) === today ? "Today" : formatDate(d));
    return (
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          {ctx.employee && (
            <Card title="Inform or ask your senior">
              <RequestForm route={route} action={raiseRequestAction} today={today} initialKind={kind} clients={placeClients} officeLabel={labels.OFFICE} firmStart={policyRow.officeStart} markInfo={markInfo} places={allowedWorkLocations(emp?.allowedWorkLocations)} team={emp?.attendanceProfile}
                defaults={{ arrival: hhmm(s.start + 30), leaving: hhmm(s.halfDayBefore), overtimeUntil: hhmm(s.overtimeAfter + 60), monthBack: toIsoDate(addDays(dateOnly(today), -31)), reachedAt: hhmm(Math.min(nowMin, s.start)) }} />
            </Card>
          )}
          <Card title="My requests">
            {mine.length === 0 ? <p className="text-sm text-muted">Nothing raised yet.</p> : (
              <ul className="divide-y divide-line text-sm">
                {mine.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                    <span className="min-w-0">
                      <span className="font-medium">{KIND_LABEL[r.kind]}</span> · {when(r.requestDate)}{r.atTime && ` · ${r.atTime}`}
                      {!r.inAdvance && <> · <Badge tone="warn">not in advance</Badge></>}
                      <span className="block text-xs text-muted">{r.kind === "OVERTIME" ? `${r.task} — ${r.whyNotTomorrow}` : r.reason}</span>
                      {r.decidedBy && <span className="block text-xs text-muted">{r.decidedBy.name}{r.decisionNote ? `: ${r.decisionNote}` : ""}</span>}
                      {r.kind === "CLIENT_HOLIDAY" && r.status === "REJECTED" && r.task && <span className="block text-xs text-info">Other work given: {r.task}</span>}
                      {r.status === "PENDING" && <span className="block text-xs text-muted">With {r.approver ? nameOf(r.approver) : "the administrators"}{r.client ? ` · for ${r.client.tradeName}` : ""}</span>}
                    </span>
                    <span className="flex items-center gap-1">
                      <StatusBadge status={r.kind === "MARK_ATTENDANCE" && r.status === "PENDING" && (toIsoDate(r.requestDate) < today || markInfo.pastCutoff) ? "EXPIRED" : r.status} label={r.kind === "LATE_ARRIVAL" ? (r.status === "REJECTED" ? "Not accepted" : r.status === "APPROVED" ? "Accepted" : "Informed") : r.kind === "MARK_ATTENDANCE" ? (r.status === "APPROVED" ? "Marked" : r.status === "REJECTED" ? "Not marked" : toIsoDate(r.requestDate) < today || markInfo.pastCutoff ? "Too late (after cut-off)" : "Waiting") : undefined} />
                      {r.kind === "MARK_ATTENDANCE" && r.status === "PENDING" && toIsoDate(r.requestDate) === today && !markInfo.pastCutoff && (r.escalatedAt
                        ? <Badge tone="info">With the admin</Badge>
                        : <ActionButton variant="secondary" action={escalateMarkRequestAction.bind(null, r.id)} confirm="Send this request to the administrators now?">Send to admin</ActionButton>)}
                      {r.status === "PENDING" && <ActionButton variant="ghost" action={cancelRequestAction.bind(null, r.id)} confirm="Withdraw this request?">Withdraw</ActionButton>}
                      {(r.status === "PENDING" || r.status === "REJECTED") && r.kind !== "CLIENT_HOLIDAY" && toIsoDate(r.requestDate) >= today && <Link href={`/app/attendance?tab=requests&kind=${r.kind}`} className="text-xs font-medium text-brand-700 hover:underline">Send again</Link>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        {decides && (
          <div className="space-y-6">
            {markQueue.length > 0 && (
              <Card title={`Please mark attendance — today (${markQueue.length})`}>
                <p className="mb-3 text-xs text-muted">Team members who forgot or could not mark in. They come to you as the immediate senior and move one level up every half hour — only until the cut-off (12:00); after that nobody can and the day counts as absent. More than {policyRow.requestMarksPerMonth} such days in a month: each extra one counts as a half day.</p>
                {markQueue.length === 0 ? <p className="text-sm text-muted">No request waiting.</p> : (
                  <ul className="space-y-3">
                    {markQueue.map((r) => {
                      const cut = cutoffs.get(r.id) ?? policyRow.autoAbsentAt;
                      const late = nowMin >= hhmmToMinutes(cut);
                      return (
                        <li key={r.id} className="rounded-md border border-line p-3 text-sm">
                          <p className="font-medium">{nameOf(r.employee)}{r.employee.designation ? <span className="font-normal text-muted"> · {r.employee.designation.name}</span> : null} · reached {r.atTime} · {r.workLocation === "OFFICE" || !r.workLocation ? labels.OFFICE : `${labels[r.workLocation as "CLIENT_OFFICE" | "CLIENT_VISIT"]}${r.workPlace ? ` (${r.workPlace})` : ""}`}{r.escalatedAt && <> <Badge tone="info">Sent to admin</Badge></>}</p>
                          <p className="mt-1">{r.reason}</p>
                          {late
                            ? <p className="mt-1 text-xs text-danger">Past {cut}: it can no longer be marked.</p>
                            : <><p className="mt-1 text-xs text-muted">Mark before {cut}. They are marked in at {r.atTime}; they mark out themselves.</p><div className="mt-2"><RequestDecisionForm action={decideMarkRequestAction.bind(null, r.id)} late={false} approveLabel="Mark present" rejectLabel="Don't mark" /></div></>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            )}
            {decides && <>
            <Card title={`Waiting for your decision (${waiting.length})`}>
              {waiting.length === 0 ? <p className="text-sm text-muted">Nothing waiting. Leave requests are on the Leave tab.</p> : (
                <ul className="space-y-4">
                  {waiting.map((r) => (
                    <li key={r.id} className="rounded-md border border-line p-3 text-sm">
                      <p className="font-medium">{nameOf(r.employee)} · {KIND_LABEL[r.kind]} · {when(r.requestDate)}{r.atTime && (r.kind === "OVERTIME" ? ` till ${r.atTime}` : ` at ${r.atTime}`)}</p>
                      {r.kind === "OVERTIME" ? (
                        <dl className="mt-1 space-y-0.5 text-xs"><div><dt className="inline font-medium">Task: </dt><dd className="inline">{r.task}</dd></div><div><dt className="inline font-medium">Why it can&apos;t wait: </dt><dd className="inline">{r.whyNotTomorrow}</dd></div></dl>
                      ) : <p className="mt-1">{r.reason}</p>}
                      {r.kind === "EARLY_LEAVE" && r.atTime && hhmmToMinutes(r.atTime) < hhmmToMinutes(policyRow.halfDayIfLeavingBefore) && <p className="mt-1 text-xs text-warn">Before {policyRow.halfDayIfLeavingBefore}: it counts as a half day even if you approve.</p>}
                      {r.kind === "OVERTIME" && <p className="mt-1 text-xs text-muted">You are answerable for team members working late. Approve only if it is really urgent.</p>}
                      <RouteLine r={r} />
                      <div className="mt-2">{r.kind === "CLIENT_HOLIDAY" ? <ClientHolidayDecision action={decideClientHolidayAction.bind(null, r.id)} /> : <RequestDecisionForm action={decideRequestAction.bind(null, r.id)} late={false} />}</div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Late-arrival intimations (last 7 days)">
              <p className="mb-3 text-xs text-muted">Informed before the reporting time, the first late arrival of the month is a warning only. Mark a reason &ldquo;not genuine&rdquo; to count the day as late.</p>
              {lateNotes.length === 0 ? <p className="text-sm text-muted">None.</p> : (
                <ul className="space-y-3">
                  {lateNotes.map((r) => (
                    <li key={r.id} className="rounded-md border border-line p-3 text-sm">
                      <p className="font-medium">{nameOf(r.employee)} · {when(r.requestDate)} · arriving {r.atTime} {!r.inAdvance && <Badge tone="warn">after the reporting time</Badge>}</p>
                      <p className="mt-1">{r.reason}</p>
                      <p className="mt-1 text-xs text-muted">{r.status === "PENDING" ? `Not decided yet: no Absent mark while it waits. Accept to confirm${toIsoDate(r.requestDate) === today ? "; if the ERP already marked today Absent, accepting removes it so they can mark in" : ""}.` : r.status === "APPROVED" ? `Accepted by ${r.decidedBy?.name}` : `Not accepted by ${r.decidedBy?.name}`}</p>
                      <RouteLine r={r} />
                      <div className="mt-2"><RequestDecisionForm action={decideRequestAction.bind(null, r.id)} late /></div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <FollowingCard rows={following} tz={tz} />
            </>}
          </div>
        )}
      </div>
    );
  }

  async function Team({ scope }: { scope: "team" | "myteam" }) {
    // Hierarchy (tracker S.No. 97): a lead without the firm-wide right sees everyone in their line.
    const f = { ...parseTeamFilters(sp, today), ...(scope === "myteam" ? { onlyEmployeeIds: myTeam } : !firmAttendance ? { onlyEmployeeIds: await lineIds(ctx) } : {}) };
    const [{ rows, counts, employeeCount }, departments, visitGroups] = await Promise.all([
      teamAttendanceRows(ctx, policy, f),
      prisma.department.findMany({ where: { organizationId: ctx.organization.id, isActive: true, forStaff: true }, orderBy: [{ code: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
      // Client stops, shown per person and day (a single day keeps this cheap; ranges show them too).
      prisma.clientVisit.findMany({
        where: { organizationId: ctx.organization.id, visitDate: { gte: dateOnly(f.from), lte: dateOnly(f.to) } },
        orderBy: { startedAt: "asc" },
        select: { employeeId: true, visitDate: true, placeName: true, startedAt: true, endedAt: true, startFence: true, startDistanceM: true, startLatitude: true, startLongitude: true, startAddress: true, endFence: true, endDistanceM: true, endLatitude: true, endLongitude: true, endAddress: true },
      }),
    ]);
    const travel = await travelByDay(ctx.organization, f.from, f.to);
    const visitsBy = new Map<string, typeof visitGroups>();
    for (const v of visitGroups) {
      const k = `${v.employeeId}|${toIsoDate(v.visitDate)}`;
      visitsBy.set(k, [...(visitsBy.get(k) ?? []), v]);
    }
    const person = f.employeeId ? rows[0]?.employee : null;
    const singleDay = f.from === f.to;
    const nameChoices = await staffSuggestions({ organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" }, ...(f.onlyEmployeeIds ? { id: { in: f.onlyEmployeeIds } } : {}) });

    const query = (extra: Record<string, string>) => {
      const p = new URLSearchParams({ tab: scope, from: f.from, to: f.to, ...(f.q && { q: f.q }), ...(f.departmentId && { department: f.departmentId }), ...(f.employeeId && { employee: f.employeeId }), ...(f.status && { status: f.status }), ...extra });
      for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
      return p.toString();
    };
    const tile = (status: AttendanceFilter | "") => `/app/attendance?${query({ status })}#attendance-list`;
    const exportHref = `/app/attendance/export?${query({ tab: "", ...(scope === "myteam" ? { scope: "mine" } : {}) })}`;
    const LIST_TITLE: Record<string, string> = { PRESENT: "Present", ABSENT: "Absent", HALF_DAY: "Half day", LEAVE: "On leave", CLIENT_HOLIDAY: "Client holiday", NOT_MARKED: "Not marked", LATE: "Late arrivals", NO_OUT: "No time out", PROXY: "Marked by a colleague", STAYING: "Staying late without approval", "": "All team members" };
    const monthStart = `${today.slice(0, 7)}-01`;
    const personHref = (id: string) => `/app/attendance?tab=${scope}&employee=${id}&from=${monthStart}&to=${today}`;

    return (
      <div className="space-y-6">
        <form className="flex flex-wrap items-end gap-2" aria-label="Filter attendance">
          <input type="hidden" name="tab" value={scope} />
          <label className="text-sm">
            <span className="mb-1 block font-medium">From</span>
            <input type="date" name="from" defaultValue={f.from} max={today} className="h-10 rounded-md border border-line bg-surface px-3 text-sm" />
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium">To</span>
            <input type="date" name="to" defaultValue={f.to} max={today} className="h-10 rounded-md border border-line bg-surface px-3 text-sm" />
          </label>
          <label className="min-w-44 flex-1 text-sm sm:max-w-xs">
            <span className="mb-1 block font-medium">Employee name</span>
            <SearchBox key={f.q} defaultValue={f.q} placeholder="Search by name or ID" ariaLabel="Employee name" options={nameChoices} className="w-full" />
          </label>
          <label className="text-sm">
            <span className="mb-1 block font-medium">Status</span>
            <select name="status" defaultValue={f.status} className="h-10 rounded-md border border-line bg-surface px-2 text-sm">
              <option value="">All statuses</option>
              <option value="PRESENT">Present</option>
              <option value="ABSENT">Absent</option>
              <option value="HALF_DAY">Half day</option>
              <option value="LEAVE">On leave</option>
              <option value="CLIENT_HOLIDAY">Client holiday</option>
              <option value="NOT_MARKED">Not marked</option>
              <option value="LATE">Late arrivals</option>
              <option value="NO_OUT">No time out</option>
              <option value="STAYING">Staying late without approval</option>
            </select>
          </label>
          {departments.length > 0 && (
            <label className="text-sm">
              <span className="mb-1 block font-medium">Department</span>
              <select name="department" defaultValue={f.departmentId} className="h-10 max-w-44 rounded-md border border-line bg-surface px-2 text-sm">
                <option value="">All departments</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
          )}
          <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Apply</button>
          <a href={`/app/attendance?tab=${scope}`} className="flex h-10 items-center px-2 text-sm text-muted hover:text-ink">Clear</a>
          <span className="ml-auto"><DownloadButton href={exportHref}>Export to Excel</DownloadButton></span>
        </form>

        {person && (
          <Notice tone="info">
            Showing only <strong>{person.firstName} {person.lastName}</strong>. Change the dates above to see another period.{" "}
            <Link href={`/app/attendance?tab=${scope}&from=${f.from}&to=${f.to}`} className="font-medium underline">Show everyone</Link>
          </Notice>
        )}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-5">
          <Stat label="Team" value={singleDay ? employeeCount : counts.total} hint={singleDay ? "Click to see everyone" : "Person-days in this period"} href={tile("")} active={!f.status} icon={<Users />} />
          <Stat label="Present" value={counts.PRESENT} hint="Click to see who" href={tile("PRESENT")} active={f.status === "PRESENT"} icon={<UserCheck />} tone="ok" />
          <Stat label="Not marked yet" value={counts.NOT_MARKED} hint={`Absent automatically at ${policyRow.autoAbsentAt}`} href={tile("NOT_MARKED")} active={f.status === "NOT_MARKED"} icon={<CircleSlash />} tone={counts.NOT_MARKED ? "warn" : "neutral"} />
          <Stat label="On leave" value={counts.LEAVE} href={tile("LEAVE")} active={f.status === "LEAVE"} icon={<CalendarOff />} tone="info" />
          <Stat label="Client holiday" value={counts.CLIENT_HOLIDAY} hint="Paid, not leave" href={tile("CLIENT_HOLIDAY")} active={f.status === "CLIENT_HOLIDAY"} icon={<Building2 />} tone={counts.CLIENT_HOLIDAY ? "info" : "neutral"} />
          <Stat label="Absent" value={counts.ABSENT} href={tile("ABSENT")} active={f.status === "ABSENT"} icon={<CalendarCheck2 />} tone={counts.ABSENT ? "danger" : "neutral"} />
          <Stat label="Late arrivals" value={counts.LATE} hint={`After ${policyRow.reportingGraceUntil}`} href={tile("LATE")} active={f.status === "LATE"} icon={<Clock4 />} tone={counts.LATE ? "warn" : "neutral"} />
          <Stat label="Staying late, not approved" value={counts.STAYING} hint={`After ${policyRow.leavingGraceUntil}: you are answerable`} href={tile("STAYING")} active={f.status === "STAYING"} icon={<MoonStar />} tone={counts.STAYING ? "danger" : "neutral"} />
          <Stat label="No time out" value={counts.NO_OUT} hint={counts.NO_OUT ? "Hours can't be counted" : `Reminder at ${policyRow.markOutReminderAt}`} href={tile("NO_OUT")} active={f.status === "NO_OUT"} icon={<LogOut />} tone={counts.NO_OUT ? "danger" : "neutral"} />
          <Stat label="Marked by a colleague" value={counts.PROXY} hint="Photo attendance" href={tile("PROXY")} active={f.status === "PROXY"} icon={<Camera />} tone={counts.PROXY ? "info" : "neutral"} />
        </div>

        <section id="attendance-list" className="scroll-mt-24 space-y-3">
          <h2 className="text-sm font-semibold text-ink">
            {LIST_TITLE[f.status]} ({rows.length})
            <span className="ml-2 font-normal text-muted">{singleDay ? formatDate(dateOnly(f.from)) : `${formatDate(dateOnly(f.from))} – ${formatDate(dateOnly(f.to))}`}</span>
          </h2>
          {rows.length === 0 ? (
            <EmptyState kind="calendar" title="Nobody here">No attendance matches these filters.</EmptyState>
          ) : (
            <Table minWidth={1260}>
              <thead><tr>{!singleDay && <Th>Date</Th>}<Th>Team member</Th><Th>Status</Th><Th>Where</Th><Th>In</Th><Th>Out</Th><Th>Hours</Th><Th>Lunch</Th><Th>Client visits</Th><Th>Location</Th><Th>Photo</Th><Th>Notes</Th></tr></thead>
              <tbody>
                {rows.map((x) => {
                  const { key, date, employee: e, record: r, approvedLeave, missingTimeOut, lunchMinutes: lunch, lunchOver, onLunch } = x;
                  const stops = visitsBy.get(key) ?? [];
                  return (
                    <tr key={key}>
                      {!singleDay && <Td className="whitespace-nowrap text-xs">{formatDate(date)}</Td>}
                      <Td>
                        {f.employeeId ? <span className="font-medium">{e.firstName} {e.lastName}</span> : <Link href={personHref(e.id)} className="font-medium hover:underline" title="See all of this person's attendance this month">{e.firstName} {e.lastName}</Link>}
                        <div className="text-xs text-muted">{e.designation?.name}{x.schedule.site && ` · site ${hhmm(x.schedule.start)}`}</div>
                      </Td>
                      <Td>
                        {x.clientHoliday ? <><Badge tone="info">Client holiday</Badge><div className="text-xs text-muted">{x.clientHoliday}</div></> : r ? <StatusBadge status={r.status} /> : approvedLeave ? <StatusBadge status="LEAVE" label={x.halfDayLeave ? "Half-day leave" : "Approved leave"} /> : <span className="text-xs text-muted">Not marked</span>}
                        {r?.autoAbsentAt && !x.clientHoliday && <div className="text-xs text-muted">by the ERP</div>}
                      </Td>
                      <Td className="text-xs">{r ? <WhereCell r={r} /> : "—"}</Td>
                      <Td>
                        {formatTime(r?.timeIn, tz)}
                        {x.isLate && <div><Badge tone={x.lateBand === "VERY_LATE" ? "danger" : "warn"}>Late {x.lateMinutes} min</Badge></div>}
                        {x.lateIntimation && <div className="text-xs text-muted">{x.lateIntimation.inAdvance ? "Informed" : "Informed late"}: {x.lateIntimation.reason}</div>}
                      </Td>
                      <Td>
                        {formatTime(r?.timeOut, tz)}
                        {x.earlyHalfDay ? <div><Badge tone="danger">½ day (early)</Badge></div> : x.leftEarly && <div><Badge tone={x.earlyApproved ? "neutral" : "warn"}>{x.earlyApproved ? "Early, permitted" : "Early, no permission"}</Badge></div>}
                        {x.stayedMinutes > 0 && <div><Badge tone={x.otApproved ? "ok" : "warn"}>{x.otApproved ? "OT" : "Late stay"} {minutesToHhmm(x.stayedMinutes)}</Badge></div>}
                        {x.driverOtMinutes > 0 && <div><Badge tone="ok">Driver OT {minutesToHhmm(x.driverOtMinutes)} · ₹{x.driverOtAmount.toLocaleString("en-IN")}</Badge></div>}
                        {x.stayingNow && !x.otApproved && <div><Badge tone="danger">Still in · {x.otRequested ? "OT not approved yet" : "no OT request"}</Badge></div>}
                        {missingTimeOut && <div><Badge tone="danger">No time out</Badge></div>}
                      </Td>
                      <Td>{x.workedMinutes != null ? minutesToHhmm(x.workedMinutes) : "—"}</Td>
                      <Td className="text-xs">{onLunch ? <Badge tone="info">On lunch</Badge> : lunch != null ? minutesToHhmm(lunch) : "—"}{lunchOver > 0 && <div><Badge tone="warn">+{minutesToHhmm(lunchOver)}</Badge></div>}{r?.lunchShiftedTo && <div className="text-muted">moved to {r.lunchShiftedTo}</div>}</Td>
                      <Td className="text-xs">
                        {travel.has(key) && <div className="mb-0.5"><Badge tone="info">Travel {minutesToHhmm(travel.get(key)!.minutes)}</Badge>{travel.get(key)!.legs.filter((l) => !l.end).map((l) => <div key={l.start.getTime()} className="text-info">On the way to {l.to}</div>)}</div>}
                        {stops.length === 0 ? (travel.has(key) ? null : "—") : (
                          <ul className="space-y-0.5">
                            {stops.map((v, i) => <li key={i}><span className="font-medium text-ink">{v.placeName}</span> <span className="text-muted">{formatTime(v.startedAt, tz)}</span> <VisitFence fence={v.startFence} distanceM={v.startDistanceM} lat={v.startLatitude} lng={v.startLongitude} address={v.startAddress} /> <span className="text-muted">– {v.endedAt ? formatTime(v.endedAt, tz) : "now"}</span>{v.endedAt && <> <VisitFence fence={v.endFence} distanceM={v.endDistanceM} lat={v.endLatitude} lng={v.endLongitude} address={v.endAddress} /></>}</li>)}
                          </ul>
                        )}
                      </Td>
                      <Td>{r ? <LocationCell r={r} /> : "—"}</Td>
                      <Td>
                        {r?.photoReview ? (
                          <div className="space-y-1">
                            <span className="flex gap-1"><Thumb fileId={r.timeInPhotoFileId} label={`${e.firstName} – time in`} size="sm" canDelete={canDeleteFiles(ctx)} />{r.timeOutPhotoFileId && <Thumb fileId={r.timeOutPhotoFileId} label={`${e.firstName} – time out`} size="sm" canDelete={canDeleteFiles(ctx)} />}</span>
                            <div className="text-xs text-muted">by {r.timeInProxyBy?.name ?? r.timeOutProxyBy?.name ?? "a colleague"}</div>
                            <Link href={`/app/attendance?tab=photos&show=ALL&employee=${e.id}&from=${toIsoDate(date)}&to=${toIsoDate(date)}`} className="inline-block"><ReviewBadge review={r.photoReview} /></Link>
                          </div>
                        ) : r?.timeInPhotoFileId ? <span className="inline-flex items-center gap-1"><a href={`/api/files/${r.timeInPhotoFileId}`} target="_blank" rel="noopener noreferrer" className="text-xs text-brand-700 hover:underline">View</a>{canDeleteFiles(ctx) && <DeleteFileButton fileId={r.timeInPhotoFileId} what="photo" compact />}</span> : "—"}
                      </Td>
                      <Td className="max-w-48 text-xs text-muted">
                        {r?.lateReason ?? (r?.autoAbsentAt ? "" : r?.remarks) ?? ""}
                        {correctRight && e.id !== ctx.employee?.id && <div><Link href={`/app/attendance?tab=correct&employee=${e.id}&date=${toIsoDate(date)}`} className="font-medium text-brand-700 hover:underline">Correct</Link></div>}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </section>
        <p className="text-xs text-muted">Attendance is system-driven: nobody marks or changes it by hand (office rule 1). Absences are marked by the ERP at the cut-off; leave approved later still counts as leave in payroll.</p>
      </div>
    );
  }

  async function Schedules() {
    const rows = await scheduleRows(ctx);
    // Only each person's allocated clients (tracker S.No. 124), current or starting later.
    const allocs = rows.length ? await prisma.teamAllocation.findMany({
      where: { organizationId: ctx.organization.id, employeeId: { in: rows.map((r) => r.id) }, status: { in: ["ACTIVE", "PLANNED"] } },
      select: { employeeId: true, client: { select: { tradeName: true, officeOpensAt: true } } },
    }) : [];
    const clientsByEmployee: Record<string, { name: string; opens: string | null; mine: boolean }[]> = {};
    for (const a of allocs) {
      const list = (clientsByEmployee[a.employeeId] ??= []);
      if (!list.some((c) => c.name === a.client.tradeName)) list.push({ name: a.client.tradeName, opens: a.client.officeOpensAt, mine: true });
    }
    for (const list of Object.values(clientsByEmployee)) list.sort((x, y) => x.name.localeCompare(y.name));
    // What is set for a person now; with no places set they may mark in anywhere, so all three are ticked.
    const settingsOf = (r: (typeof rows)[number]) => ({
      team: teamOf(r.attendanceProfile), places: allowedWorkLocations(r.allowedWorkLocations),
      time: r.siteReportingTime ?? undefined, site: r.siteName ?? undefined,
    });
    const editId = typeof sp.edit === "string" ? sp.edit : "";
    const editing = rows.find((r) => r.id === editId);
    const options = rows.map((r) => ({ value: r.id, label: nameOf(r) + (r.designation ? ` — ${r.designation.name}` : "") }));
    const inToday = rows.filter((r) => r.today?.timeIn && !r.today.timeOut && !r.today.lunchOutAt).map((r) => ({ value: r.id, label: nameOf(r) }));
    // Driver policy (3 Dec 2026): only Admin / Management set drivers' timings and move a day's reporting time.
    const timeRight = can(ctx, "attendance.reporting_time");
    const overrides = timeRight ? await recentOverrides(ctx) : [];
    const overridePeople = timeRight
      ? (await prisma.employee.findMany({ where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, orderBy: [{ attendanceProfile: "desc" }, { firstName: "asc" }], select: { id: true, firstName: true, lastName: true, attendanceProfile: true } }))
          .sort((a, b) => Number(b.attendanceProfile === "DRIVER") - Number(a.attendanceProfile === "DRIVER") || a.firstName.localeCompare(b.firstName))
          .map((e) => ({ value: e.id, label: nameOf(e) + (e.attendanceProfile === "DRIVER" ? " — Driver" : "") }))
      : [];
    return (
      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <Card title="Team timings" padded={false}>
          {rows.length === 0 ? <p className="p-4 text-sm text-muted">Nobody reports to you yet. Reporting is set on each employee&apos;s record (Whom to report).</p> : (
            <Table minWidth={620}>
              <thead><tr><Th>Team member</Th><Th>Team</Th><Th>Day</Th><Th>Marks in at</Th><Th>Today&apos;s lunch</Th><Th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <Td className="font-medium">{nameOf(r)}<div className="text-xs font-normal text-muted">{r.designation?.name}</div></Td>
                    <Td className="text-xs">
                      <Badge tone={teamOf(r.attendanceProfile) === "STANDARD" ? "neutral" : "info"}>{TEAM_WORDS[teamOf(r.attendanceProfile)]}</Badge>
                      {teamOf(r.attendanceProfile) === "ONSITE" && r.siteName && <div className="mt-0.5">{r.siteName}</div>}
                    </Td>
                    <Td className="whitespace-nowrap text-xs">{hhmm(r.schedule.start)}–{hhmm(r.schedule.end)} · {Math.round(((r.schedule.end - r.schedule.start) / 60) * 100) / 100} h
                      {teamOf(r.attendanceProfile) === "MULTI_CLIENT" && (() => { const c = daySchedule(policy.times, r, { inLocation: "CLIENT_VISIT" }); return <div>At a client {hhmm(c.start)}–{hhmm(c.end)} · {Math.round(((c.end - c.start) / 60) * 100) / 100} h</div>; })()}
                      <div className="text-muted">grace {hhmm(r.schedule.graceUntil)}</div></Td>
                    <Td className="text-xs">
                      {r.allowedWorkLocations.length ? <span className="flex flex-wrap gap-1">{allowedWorkLocations(r.allowedWorkLocations).map((l) => <span key={l}>{labels[l]}</span>).reduce<React.ReactNode[]>((a, x, i) => (i ? [...a, ", ", x] : [x]), [])}</span> : <span className="text-muted">Any place</span>}
                    </Td>
                    <Td className="text-xs">{r.today?.lunchShiftedTo ? `Moved to ${r.today.lunchShiftedTo}` : r.today?.timeIn ? `${policyRow.lunchStart}–${policyRow.lunchEnd}` : "—"}</Td>
                    <Td><Link href={`/app/attendance?tab=schedules&edit=${r.id}#timing`} className="text-xs font-medium text-brand-700 hover:underline">Change</Link></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        {timeRight && (
          <Card title={`Reporting time changes (${overrides.length})`} padded={false} className="lg:col-start-1">
            {overrides.length === 0 ? <p className="p-4 text-sm text-muted">No day&apos;s reporting time has been changed in the last month.</p> : (
              <Table minWidth={620}>
                <thead><tr><Th>Date</Th><Th>Person</Th><Th>Reporting time</Th><Th>Reason</Th><Th>Changed by</Th><Th /></tr></thead>
                <tbody>
                  {overrides.map((o) => (
                    <tr key={o.id}>
                      <Td className="whitespace-nowrap">{formatDate(o.workDate)}</Td>
                      <Td className="font-medium">{nameOf(o.employee)}{o.employee.attendanceProfile === "DRIVER" && <span className="ml-1 text-xs font-normal text-muted">Driver</span>}</Td>
                      <Td className="font-medium">{o.reportingTime}</Td>
                      <Td className="text-xs">{o.reason}</Td>
                      <Td className="text-xs">{o.setBy?.name ?? "—"}<div className="text-muted">{formatDateTime(o.updatedAt, tz)}</div></Td>
                      <Td><ActionButton action={removeReportingOverrideAction.bind(null, o.id)} confirm="Remove this change? The usual reporting time applies that day." variant="ghost">Remove</ActionButton></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        )}
        <div className="space-y-6 lg:col-start-2 lg:row-start-1 lg:row-span-2">
          <Card title="Set team and timing">
            <p id="timing" className="mb-3 scroll-mt-24 text-xs text-muted">The team decides the working hours; grace, half-day and overtime times move with the day.</p>
            <ScheduleForm key={editId} action={setScheduleAction} employees={options} outsourcingMinutes={policyRow.onsiteRequiredMinutes} clientsByEmployee={clientsByEmployee}
              labels={labels}
              teams={TEAMS.filter((t) => t !== "DRIVER" || timeRight).map((t) => ({ value: t, label: TEAM_WORDS[t], hint: teamHoursText(t, policy.times) }))}
              driver={timeRight ? { minutes: policyRow.driverDutyMinutes, usual: policyRow.driverReportingTime } : undefined}
              current={Object.fromEntries(rows.map((r) => [r.id, settingsOf(r)]))}
              defaults={editing ? { employeeId: editing.id, ...settingsOf(editing) } : undefined} />
          </Card>
          {timeRight && (
            <Card title="Reporting time for a day">
              <p id="reporting-time" className="mb-3 scroll-mt-24 text-xs text-muted">
                Someone (usually a driver) reports late because of late-night duty or work given the day before? Set that day&apos;s reporting time here.
                Their attendance shows the new time and they are not marked late against it. Only administrators can do this; every change keeps who, when and why.
              </p>
              <ReportingOverrideForm action={setReportingOverrideAction} employees={overridePeople} defaultDate={today} />
            </Card>
          )}
          <Card title="Move today's lunch (urgent work)">
            <p className="mb-3 text-xs text-muted">Lunch is {policyRow.lunchStart}–{policyRow.lunchEnd}. You may shift it for urgent work; it is never more than {lunchAllowance} minutes.</p>
            {inToday.length === 0 ? <p className="text-sm text-muted">Nobody in your team is in and yet to take lunch.</p> : <LunchShiftForm action={shiftLunchAction} employees={inToday} defaultTime="14:00" />}
          </Card>
        </div>
      </div>
    );
  }

  /** Administrator: correct a day by hand (client, 8 Dec 2026), and the history of corrections. */
  async function Correct() {
    const empParam = typeof sp.employee === "string" && /^[0-9a-f-]{36}$/i.test(sp.employee) ? sp.employee : undefined;
    const dateParam = typeof sp.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && sp.date <= today ? sp.date : today;
    const [people, current, history] = await Promise.all([
      employeeOptions(ctx),
      empParam ? dayForCorrection(ctx, empParam, dateParam) : Promise.resolve(null),
      recentCorrections(ctx),
    ]);
    const options = people.filter((p) => p.value !== ctx.employee?.id || ctx.role === "OWNER").map((p) => ({ value: p.value, label: p.label }));
    const who = empParam ? people.find((p) => p.value === empParam)?.label : null;
    const valText = (v: unknown) => {
      const x = (v ?? {}) as { status?: string | null; timeIn?: string | null; timeOut?: string | null };
      return `${x.status ? (CORRECT_STATUS_LABEL[x.status as keyof typeof CORRECT_STATUS_LABEL] ?? humanize(x.status)) : "Not marked"}${x.timeIn ? ` · in ${x.timeIn}` : ""}${x.timeOut ? ` · out ${x.timeOut}` : ""}`;
    };
    return (
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Correct a day's attendance">
          <p className="mb-3 text-xs text-muted">Set the status and the mark-in / mark-out times by hand when the ERP record is wrong (phone or network trouble, a wrong Absent, a forgotten mark-out). Late, half day, hours and payroll follow the corrected values. The old values, who corrected it and why are kept below, and the person is told.</p>
          {who && current && (
            <Notice tone="info">
              <strong>{who}</strong> on {formatDate(dateOnly(dateParam))}: now <strong>{valText(current)}</strong>{current.auto ? " (marked Absent by the ERP)" : ""}.
            </Notice>
          )}
          <div className="mt-3">
            <CorrectAttendanceForm action={correctAttendanceAction} employees={options} today={today}
              defaults={{ employeeId: empParam, date: dateParam, status: current?.status ?? "PRESENT", timeIn: current?.timeIn, timeOut: current?.timeOut }} />
          </div>
        </Card>
        <Card title="Corrections made" padded={false}>
          {history.length === 0 ? <p className="p-4 text-sm text-muted">No corrections yet.</p> : (
            <ul className="divide-y divide-line text-sm">
              {history.map((h) => (
                <li key={h.id} className="px-4 py-3">
                  <p><span className="font-medium">{nameOf(h.attendanceRecord.employee)}</span> · {formatDate(h.attendanceRecord.attendanceDate)}</p>
                  <p className="text-xs">{valText(h.originalValues)} → <strong>{valText(h.newValues)}</strong></p>
                  <p className="text-xs text-muted">{h.reason} — {h.actor?.name ?? "—"}, {formatDateTime(h.createdAt, tz)}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    );
  }

  async function Leave() {
    const [mine, pending, used, cancels, route] = await Promise.all([
      ctx.employee
        ? prisma.leaveRequest.findMany({ where: { employeeId: ctx.employee.id }, orderBy: { fromDate: "desc" }, take: 20, include: { approver: { select: { firstName: true, lastName: true } } } })
        : Promise.resolve([]),
      // One senior decides each request; it moves up when not acted on (S.No. 231).
      prisma.leaveRequest.findMany({
        where: { organizationId: ctx.organization.id, status: "PENDING", ...mineToDecide(ctx) },
        orderBy: { fromDate: "asc" },
        include: { employee: { select: { firstName: true, lastName: true } } },
      }),
      leaveUsedThisMonth(ctx),
      leaveCancelsToDecide(ctx),
      routeForm(ctx),
    ]);
    const decide = decides || cancels.length > 0;
    const senior = isSeniorManagement(ctx);
    const passed = decide && senior ? await passedLeavesToChange(ctx) : [];
    const notice = policyRow.plannedLeaveNoticeDays;
    const monthAgo = addDays(dateOnly(today), -31);
    const earliestPlanned = toIsoDate(addDays(dateOnly(today), notice));
    return (
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          {ctx.employee && (
            <Card title="Request leave">
              <ul className="mb-4 space-y-1 rounded-lg border border-line bg-paper p-3 text-xs text-muted">
                <li>This month: <strong className="text-ink">{used} of {policy.numbers.paidLeavesPerMonth}</strong> leave used. One leave a month is paid when asked for before your reporting time.</li>
                <li>No leave all month adds <strong className="text-ink">{policy.numbers.noLeaveBonusDays} days</strong> to your salary; each day of leave takes one day off it (one day of leave: {Math.max(0, policy.numbers.noLeaveBonusDays - 1)} day{policy.numbers.noLeaveBonusDays - 1 === 1 ? "" : "s"}).</li>
                <li>Absent without a request in the ERP counts as <strong className="text-ink">double</strong> absent.</li>
                <li>Planned leave: request it at least {notice} days ahead. Sundays and holidays inside a continuous leave count as leave (Sat + Mon makes Sunday leave too).</li>
              </ul>
              <LeaveRequestForm route={route} action={requestLeaveAction} today={today} plannedNotice={notice} earliestPlanned={earliestPlanned} />
            </Card>
          )}
          <Card title="My leave requests">
            {mine.length === 0 ? <p className="text-sm text-muted">No leave requests.</p> : (
              <ul className="divide-y divide-line text-sm">
                {mine.map((l) => (
                  <li key={l.id} className="py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>{formatDate(l.fromDate)}{l.toDate.getTime() !== l.fromDate.getTime() && ` – ${formatDate(l.toDate)}`} · {humanize(l.leaveType)}{l.isHalfDay && ` (half day${l.halfDaySession === "SECOND" ? " – second half" : l.halfDaySession === "FIRST" ? " – first half" : ""})`}{!l.withIntimation && <> · <Badge tone="warn">without prior intimation</Badge></>}</span>
                      <span className="flex items-center gap-1">
                        <StatusBadge status={l.status} label={l.status === "CANCELLED" && l.cancelStatus === "APPROVED" ? "Cancelled (not taken)" : l.status === "CANCELLED" ? "Withdrawn" : undefined} />
                        {l.cancelStatus === "PENDING" && <Badge tone="info">Cancellation waiting</Badge>}
                        {l.status === "PENDING" && <ActionButton variant="ghost" action={withdrawLeaveAction.bind(null, l.id)} confirm="Withdraw this leave request?">Withdraw</ActionButton>}
                        {canDelete(ctx, "leave") && <DeleteButton entity="leave" id={l.id} variant="ghost" />}
                      </span>
                    </div>
                    {(l.status === "PENDING" || l.cancelStatus === "PENDING") && <p className="mt-1 text-xs text-muted">With {l.approver ? nameOf(l.approver) : "the administrators"}</p>}
                    {l.cancelStatus === "REJECTED" && <p className="mt-1 text-xs text-muted">Cancellation not accepted{l.cancelNote ? `: ${l.cancelNote}` : ""}.</p>}
                    {/* Client, 8 Dec 2026: once the leave's date has come it cannot be changed by the person — only by senior management. */}
                    {l.status === "APPROVED" && l.cancelStatus !== "PENDING" && toIsoDate(l.fromDate) < today && l.toDate >= monthAgo && (
                      <p className="mt-1 text-xs text-muted">The date of this leave has passed, so it can no longer be changed here. Any change needs senior management&apos;s approval.</p>
                    )}
                    {l.status === "APPROVED" && l.cancelStatus !== "PENDING" && toIsoDate(l.fromDate) >= today && (
                      <details className="mt-1 text-sm">
                        <summary className="cursor-pointer text-xs font-medium text-brand-700">Didn&apos;t take this leave? Cancel it</summary>
                        <div className="mt-2 rounded-md border border-line bg-paper p-3"><LeaveCancelRequestForm route={route} action={requestLeaveCancelAction.bind(null, l.id)} /></div>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        {decide && (
          <div className="space-y-6">
          {cancels.length > 0 && (
            <Card title={`Leave cancellations to decide (${cancels.length})`}>
              <ul className="space-y-4">
                {cancels.map((l) => (
                  <li key={l.id} className="rounded-md border border-line p-3 text-sm">
                    <p className="font-medium">{l.employee.firstName} {l.employee.lastName} · cancel leave of {formatDate(l.fromDate)}{l.toDate.getTime() !== l.fromDate.getTime() && ` – ${formatDate(l.toDate)}`}</p>
                    <p className="mt-1">{l.cancelReason}</p>
                    <p className="mt-1 text-xs text-muted">Approving gives the leave back. Days they marked in count as worked{toIsoDate(l.fromDate) < today ? "; tick below to also record past working days without a mark-in as present" : ""}.</p>
                    {toIsoDate(l.fromDate) < today && !senior
                      ? <p className="mt-2 text-xs text-warn">This leave&apos;s date has passed: only senior management can approve changing it.</p>
                      : <div className="mt-2"><LeaveCancelDecisionForm action={decideLeaveCancelAction.bind(null, l.id)} pastDays={toIsoDate(l.fromDate) < today} /></div>}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {senior && passed.length > 0 && (
            <Card title={`Leave already taken — change (${passed.length})`}>
              <p className="mb-3 text-xs text-muted">Approved leave whose date has passed (last month). Staff and Team Leads can no longer change these; as senior management you can cancel one, with the reason. The person is told.</p>
              <ul className="space-y-2">
                {passed.map((l) => (
                  <li key={l.id} className="rounded-md border border-line p-3 text-sm">
                    <details>
                      <summary className="cursor-pointer"><span className="font-medium">{l.employee.firstName} {l.employee.lastName}</span> · {formatDate(l.fromDate)}{l.toDate.getTime() !== l.fromDate.getTime() && ` – ${formatDate(l.toDate)}`} · {humanize(l.leaveType)}{l.isHalfDay && " (half day)"}</summary>
                      <div className="mt-2"><SeniorLeaveCancelForm action={seniorCancelLeaveAction.bind(null, l.id)} /></div>
                    </details>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card title={`Requests to decide (${pending.length})`}>
            {pending.length === 0 ? <p className="text-sm text-muted">Nothing waiting.</p> : (
              <ul className="space-y-4">
                {pending.map((l) => {
                  const days = noticeDays(today, toIsoDate(l.fromDate));
                  const decideBy = addDays(l.fromDate, -notice);
                  return (
                    <li key={l.id} className="rounded-md border border-line p-3 text-sm">
                      <p className="font-medium">{l.employee.firstName} {l.employee.lastName}</p>
                      <p className="text-muted">
                        {formatDate(l.fromDate)} – {formatDate(l.toDate)} · {humanize(l.leaveType)}{l.isHalfDay && ` · half day${l.halfDaySession === "SECOND" ? " (second half)" : l.halfDaySession === "FIRST" ? " (first half)" : ""}`}{!l.withIntimation && " · asked after the reporting time"}
                      </p>
                      {l.leaveType === "PLANNED" && (
                        <p className={`mt-1 text-xs ${days < notice ? "text-danger" : "text-muted"}`}>Planned leave should be approved {notice} days ahead: decide by {formatDate(decideBy)}{days < notice ? " (already past)" : ""}.</p>
                      )}
                      {l.reason && <p className="mt-1">{l.reason}</p>}
                      <RouteLine r={l} />
                      <div className="mt-2"><LeaveDecisionForm action={decideLeaveAction.bind(null, l.id)} /></div>
                      {canDelete(ctx, "leave") && <div className="mt-2"><DeleteButton entity="leave" id={l.id} variant="ghost" label="Delete request" /></div>}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          </div>
        )}
      </div>
    );
  }
}
