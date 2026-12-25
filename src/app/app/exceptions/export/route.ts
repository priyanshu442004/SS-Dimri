import { NextResponse } from "next/server";
import { getContext } from "@/lib/session";
import { canUseModule } from "@/lib/permissions";
import { dateOnly, isoDateInTz } from "@/lib/dates";
import { isUuid, listParam, queryRecord } from "@/lib/list-params";
import { xlsxResponse } from "@/lib/xlsx";
import { EOD_EXCEPTION_LABEL, eodExceptions, exceptionScope, locationExceptions, parseExceptionFilters, pendingFor, pendingPlanApprovals, pendingReasons, planCheckExceptions } from "@/lib/services/exception-reports";
import { CHECK_LABEL } from "@/lib/domain/plan-checks";
import { mapLink } from "@/lib/domain/geofence";
import { hoursUtilisation } from "@/lib/services/hours-utilisation";
import { clientHolidayReport } from "@/lib/services/client-calendar";
import { unallocatedClients } from "@/lib/services/tracker-registers";

/** Exception reports as Excel (tracker S.No. 174–176): the tab and filters of the page. */
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !canUseModule(ctx, "timesheet")) return new NextResponse("Not found", { status: 404 });
  const scope = await exceptionScope(ctx);
  if (!scope) return new NextResponse("Not found", { status: 404 });
  const sp = queryRecord(request.url);
  const tz = ctx.organization.timezone;
  const f = parseExceptionFilters(sp, tz, isUuid, listParam);
  const local = (d: Date | null) => (d ? `${isoDateInTz(d, tz)} ${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz }).format(d)}` : "");
  const firm = ctx.organization.tradeName;
  const period = `${f.from} to ${f.to}`;
  const reasonSheet = (rows: Awaited<ReturnType<typeof pendingReasons>>) => ({
    name: "Pending work & reasons", title: `${firm} · Pending and carried-forward work with reasons · ${period}`,
    rows: [["Date", "Employee", "Team leader", "Team", "Task", "Clients", "Client names", "Status", "Pending with", "Reason"],
      ...rows.map((r) => [dateOnly(r.date), r.employee, r.teamLeader ?? "", r.department ?? "", r.task, r.clients.length, r.clients.join(", "), r.status === "PENDING" ? "Pending" : "Carried forward", r.pendingWith === "CLIENT" ? "Client" : r.pendingWith === "TEAM" ? "Our team" : "", r.reason])],
  });
  const checkSheet = (rows: Awaited<ReturnType<typeof planCheckExceptions>>) => ({
    name: "Morning & 2 pm updates", title: `${firm} · Morning plan and 2 pm progress update, late or not sent · ${period}`,
    rows: [["Date", "Employee", "Team leader", "Team", "Morning plan", "Sent at", "2 pm update", "Sent at", "What they wrote"],
      ...rows.map((r) => [dateOnly(r.date), r.name, r.teamLeader ?? "", r.department ?? "", CHECK_LABEL[r.morning], local(r.planAt), CHECK_LABEL[r.progress], local(r.progressAt), r.note ?? ""])],
  });
  const clientSheet = (rows: Awaited<ReturnType<typeof unallocatedClients>>) => ({
    name: "No coordinator", title: `${firm} · Active clients with a compliance and no coordinator`,
    rows: [["Client ID", "Client", "Departments", "Compliances", "Open compliance tasks", "Coordinator"], ...rows.map((r) => [r.code ?? "", r.name, r.departments.join(", "), r.compliances, r.open, "Not allocated"])],
  });
  const holidaySheet = (rows: Awaited<ReturnType<typeof clientHolidayReport>>) => ({
    name: "Client holidays", title: `${firm} · Client holidays, client-wise · ${period}`,
    rows: [["Client ID", "Client", "Date", "Reason", "For", "From", "Approved by"], ...rows.map((r) => [r.code ?? "", r.client, dateOnly(isoDateInTz(r.date, "UTC")), r.reason, r.who, r.source, r.by ?? ""])],
  });
  if (sp.tab === "clients") return xlsxResponse("clients-without-coordinator.xlsx", [clientSheet(await unallocatedClients(ctx))]);
  if (sp.tab === "holidays") return xlsxResponse(`client-holidays-${f.from}-to-${f.to}.xlsx`, [holidaySheet(await clientHolidayReport(ctx, dateOnly(f.from), dateOnly(f.to)))]);
  if (sp.tab === "reasons") return xlsxResponse(`pending-work-reasons-${f.from}-to-${f.to}.xlsx`, [reasonSheet((await pendingReasons(ctx, scope, f)).filter((r) => sp.later === "1" || !r.notDue))]);
  if (sp.tab === "checks") return xlsxResponse(`daily-updates-${f.from}-to-${f.to}.xlsx`, [checkSheet(await planCheckExceptions(ctx, scope, f))]);
  // "Exception report" button of Timesheet → Team daily log (client, 8 Dec 2026): every exception in one file.
  if (sp.tab === "all") {
    const [eod, plans, loc, hours, allReasons, checks, noTeam, closed] = await Promise.all([
      eodExceptions(ctx, scope, f), pendingPlanApprovals(ctx, scope, f), locationExceptions(ctx, scope, f), hoursUtilisation(ctx, f.from, f.to, f.employees.length === 1 ? f.employees[0] : undefined),
      pendingReasons(ctx, scope, f), planCheckExceptions(ctx, scope, f),
      unallocatedClients(ctx), clientHolidayReport(ctx, dateOnly(f.from), dateOnly(f.to)),
    ]);
    const reasons = allReasons.filter((r) => !r.notDue);
    const inScope = (id: string) => scope === "ALL" || scope.includes(id);
    const unused = hours.rows.filter((r) => r.remaining > 0 && r.available > 0 && inScope(r.employeeId));
    const h = (m: number) => Math.round((m / 60) * 100) / 100;
    return xlsxResponse(`exception-report-${f.from}-to-${f.to}.xlsx`, [
      {
        name: "Summary", title: `${firm} · Exception report · ${period}`,
        rows: [["Exception", "Count"],
          ["EOD report not filed", eod.filter((r) => r.kind === "MISSED").length],
          ["EOD report filed late (after the window)", eod.filter((r) => r.kind === "FILED_LATE").length],
          ["EOD report filed after check-out (within the window)", eod.filter((r) => r.kind === "AFTER_CHECKOUT").length],
          ["EOD report not filed yet (window open)", eod.filter((r) => r.kind === "DUE").length],
          ["Pending / carried-forward work, with reasons", reasons.length],
          ["Morning plan not sent or late", checks.filter((r) => r.morning === "MISSING" || r.morning === "LATE").length],
          ["2 pm progress update not sent or late", checks.filter((r) => r.progress === "MISSING" || r.progress === "LATE").length],
          ["Morning plans waiting for approval", plans.length],
          ["Attendance / client check-in outside the location range", loc.length],
          ["Person-days with unutilised hours", unused.length],
          ["Clients without a coordinator", noTeam.length],
          ["Client holidays", closed.length]],
      },
      {
        name: "EOD report", title: `${firm} · EOD report exceptions · ${period}`,
        rows: [["Date", "Employee", "Team leader", "Team", "Exception", "Marked out", "EOD filed", "Due by", "Fine – employee (Rs)", "Fine – Team Lead (Rs)", "Penalty status"],
          ...eod.map((r) => [dateOnly(r.date), r.employee, r.teamLeader ?? "", r.department ?? "", EOD_EXCEPTION_LABEL[r.kind], local(r.markOut), local(r.filedAt), local(r.fileBy), r.personPenalty, r.leadPenalty, r.penaltyStatus])],
      },
      reasonSheet(reasons),
      checkSheet(checks),
      {
        name: "Plan approval", title: `${firm} · Morning plans pending approval · ${period}`,
        rows: [["Date", "Employee", "Team", "Approver", "Submitted at", "Pending for", "Tasks", "Reminder sent"],
          ...plans.map((r) => [dateOnly(r.date), r.employee, r.department ?? "", r.approvers, local(r.submittedAt), pendingFor(r.pendingMinutes), r.lines, local(r.remindedAt)])],
      },
      {
        name: "Location", title: `${firm} · Attendance outside the place's range · ${period}`,
        rows: [["Date", "Employee", "Team", "What", "Place chosen", "Time", "Distance (m)", "Map link"],
          ...loc.map((r) => [dateOnly(r.date), r.employee, r.department ?? "", r.what, r.place ?? "", local(r.at), r.distanceM ?? "", r.latitude != null && r.longitude != null ? mapLink(r.latitude, r.longitude) : ""])],
      },
      {
        name: "Unutilised hours", title: `${firm} · Unutilised hours (available ${h(hours.dayMinutes)} h a day) · ${period}`,
        rows: [["Date", "Employee", "Attendance", "Available (Hrs)", "Utilised (Hrs)", "Unutilised (Hrs)", "Utilisation %", "Timesheet entries", "Travel between clients (Hrs)"],
          ...unused.map((r) => [dateOnly(r.date), r.name, r.attendance === "HALF_DAY" ? "Half day" : "Present", h(r.available), h(r.utilised), h(r.remaining), r.percent, r.entries, h(r.travel)])],
      },
      clientSheet(noTeam),
      holidaySheet(closed),
    ]);
  }
  if (sp.tab === "plans") {
    const rows = await pendingPlanApprovals(ctx, scope, f);
    return xlsxResponse(`morning-plan-approvals-${f.from}-to-${f.to}.xlsx`, [{
      name: "Plans pending approval", title: `${firm} · Morning plans pending approval · ${period}`,
      rows: [["Date", "Employee", "Team", "Approver", "Submitted at", "Pending for", "Tasks", "Reminder sent"],
        ...rows.map((r) => [dateOnly(r.date), r.employee, r.department ?? "", r.approvers, local(r.submittedAt), pendingFor(r.pendingMinutes), r.lines, local(r.remindedAt)])],
    }]);
  }
  if (sp.tab === "location") {
    const rows = await locationExceptions(ctx, scope, f);
    return xlsxResponse(`attendance-location-exceptions-${f.from}-to-${f.to}.xlsx`, [{
      name: "Outside range", title: `${firm} · Attendance outside the place's range · ${period}`,
      rows: [["Date", "Employee", "Team", "What", "Place chosen", "Time", "Distance (m)", "Map link"],
        ...rows.map((r) => [dateOnly(r.date), r.employee, r.department ?? "", r.what, r.place ?? "", local(r.at), r.distanceM ?? "", r.latitude != null && r.longitude != null ? mapLink(r.latitude, r.longitude) : ""])],
    }]);
  }
  const rows = await eodExceptions(ctx, scope, f);
  return xlsxResponse(`eod-exceptions-${f.from}-to-${f.to}.xlsx`, [{
    name: "EOD exceptions", title: `${firm} · EOD report exceptions · ${period}`,
    rows: [["Date", "Employee", "Team leader", "Team", "Exception", "Marked out", "EOD filed", "Due by", "Fine – employee (Rs)", "Fine – Team Lead (Rs)", "Penalty status"],
      ...rows.map((r) => [dateOnly(r.date), r.employee, r.teamLeader ?? "", r.department ?? "", EOD_EXCEPTION_LABEL[r.kind], local(r.markOut), local(r.filedAt), local(r.fileBy), r.personPenalty, r.leadPenalty, r.penaltyStatus])],
  }]);
}
