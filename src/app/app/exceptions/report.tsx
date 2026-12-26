import Link from "next/link";
import type { AppContext } from "@/lib/session";
import { ActionButton } from "@/components/action-button";
import { approvePlanAction } from "../timesheet/plan-actions";
import { formatDate, formatDateTime, dateOnly } from "@/lib/dates";
import { isUuid, listParam } from "@/lib/list-params";
import { MultiSelect } from "@/components/multi-select";
import { Badge, DownloadButton, EmptyState, Stat, TabNav, Table, Td, Th } from "@/components/ui";
import {
  EOD_EXCEPTION_LABEL, eodExceptions, exceptionFilterOptions, locationExceptions, parseExceptionFilters, pendingFor, pendingPlanApprovals, pendingReasons, planCheckExceptions,
  type EodException, type ExceptionFilters,
} from "@/lib/services/exception-reports";
import { CHECK_LABEL, type CheckState } from "@/lib/domain/plan-checks";
import { penaltiesHref } from "@/lib/domain/penalties";
import { distanceText, mapLink } from "@/lib/domain/geofence";
import { clientHolidayReport } from "@/lib/services/client-calendar";
import { unallocatedClients } from "@/lib/services/tracker-registers";

const TABS = ["eod", "reasons", "checks", "plans", "location", "clients", "holidays"] as const;
type Tab = (typeof TABS)[number];
type Params = Record<string, string | string[] | undefined>;

function query(tab: Tab, f: ExceptionFilters) {
  const p = new URLSearchParams({ tab, from: f.from, to: f.to });
  f.departments.forEach((x) => p.append("team", x));
  f.employees.forEach((x) => p.append("employee", x));
  f.approvers.forEach((x) => p.append("approver", x));
  return p.toString();
}

/**
 * The one Exception report (client, 18 Dec 2026, S.No. 195): the Exception reports page and Notifications →
 * Exception reports show this same report, with the same filters, figures and Excel file. Inside Notifications
 * ("embedded") the page's own tab is in the address already, so the report's tab is called "view".
 */
export async function ExceptionReport({ ctx, scope, sp, embedded = false }: { ctx: AppContext; scope: "ALL" | string[]; sp: Params; embedded?: boolean }) {
  const asked = String(embedded ? sp.view : sp.tab);
  const tab: Tab = (TABS as readonly string[]).includes(asked) ? (asked as Tab) : "eod";
  const tz = ctx.organization.timezone;
  const f = parseExceptionFilters(sp, tz, isUuid, listParam);
  const options = await exceptionFilterOptions(ctx, scope);
  const href = (t: Tab) => (embedded ? `/app/notifications?tab=exceptions&${query(t, f).replace("tab=", "view=")}` : `/app/exceptions?${query(t, f)}`);

  return (
    <section aria-label="Exception report">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">{scope === "ALL" ? "Everyone in the firm" : "The people in your line"} · {formatDate(dateOnly(f.from))} to {formatDate(dateOnly(f.to))}</p>
        <span className="flex flex-wrap gap-2">
          <DownloadButton href={`/app/exceptions/export?${query(tab, f)}${tab === "reasons" && sp.later === "1" ? "&later=1" : ""}`}>This tab (Excel)</DownloadButton>
          <DownloadButton href={`/app/exceptions/export?${query(tab, f).replace(/^tab=[a-z]+/, "tab=all")}`}>Full report (Excel)</DownloadButton>
        </span>
      </div>
      <TabNav
        current={tab}
        tabs={[
          { key: "eod", label: "EOD report", href: href("eod") },
          { key: "reasons", label: "Pending work & reasons", href: href("reasons") },
          { key: "checks", label: "Morning & 2 pm updates", href: href("checks") },
          { key: "plans", label: "Morning plan approval", href: href("plans") },
          { key: "location", label: "Attendance location", href: href("location") },
          { key: "clients", label: "Clients without a coordinator", href: href("clients") },
          { key: "holidays", label: "Client holidays", href: href("holidays") },
        ]}
      />
      {tab !== "clients" && <form className="mb-4 flex flex-wrap items-end gap-2" role="search">
        {embedded && <input type="hidden" name="tab" value="exceptions" />}
        <input type="hidden" name={embedded ? "view" : "tab"} value={tab} />
        <label className="text-sm"><span className="mb-1 block font-medium">From</span><input type="date" name="from" defaultValue={f.from} className="h-10 rounded-md border border-line bg-surface px-2 text-sm" /></label>
        <label className="text-sm"><span className="mb-1 block font-medium">To</span><input type="date" name="to" defaultValue={f.to} className="h-10 rounded-md border border-line bg-surface px-2 text-sm" /></label>
        {tab !== "holidays" && <><MultiSelect name="team" label="Team" allLabel="All teams" defaultValue={f.departments} options={options.departments} className="w-44" />
        <MultiSelect name="employee" label="Employee" allLabel="All employees" defaultValue={f.employees} options={options.employees} className="w-52" /></>}
        {tab !== "location" && tab !== "holidays" && <MultiSelect name="approver" label={tab === "plans" ? "Approver" : "Team leader"} allLabel={tab === "plans" ? "All approvers" : "All team leaders"} defaultValue={f.approvers} options={options.approvers} className="w-52" />}
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Show</button>
      </form>}
      {tab === "eod" && <Eod />}
      {tab === "reasons" && <Reasons />}
      {tab === "checks" && <Checks />}
      {tab === "plans" && <Plans />}
      {tab === "location" && <Location />}
      {tab === "clients" && <Clients />}
      {tab === "holidays" && <Holidays />}
    </section>
  );

  /** A compliance is chosen but nobody is allocated: trackers show "Not allocated" and tasks have no coordinator (S.No. 227). */
  async function Clients() {
    const rows = await unallocatedClients(ctx);
    const open = rows.reduce((n, r) => n + r.open, 0);
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Clients without a coordinator" value={rows.length} tone={rows.length ? "danger" : "ok"} />
          <Stat label="Their open compliance tasks" value={open} tone={open ? "warn" : "neutral"} />
        </div>
        {rows.length === 0 ? <EmptyState kind="people" title="Every client has a coordinator">Each active client with a compliance has someone in Team Allocation.</EmptyState> : (
          <Table minWidth={760}>
            <thead><tr><Th>Client</Th><Th>Departments</Th><Th>Compliances</Th><Th>Open tasks</Th><Th>Coordinator</Th><Th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <Td><Link href={`/app/clients/${r.id}`} className="font-medium text-brand-700 hover:underline">{r.name}</Link>{r.code && <div className="font-mono text-xs text-muted">{r.code}</div>}</Td>
                  <Td className="text-xs">{r.departments.join(", ") || "—"}</Td>
                  <Td>{r.compliances}</Td>
                  <Td>{r.open || "—"}</Td>
                  <Td className="font-medium text-danger">Not allocated</Td>
                  <Td><Link href={`/app/allocations?client=${r.id}`} className="text-xs font-medium text-brand-700 hover:underline">Allocate</Link></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    );
  }

  /** Client-wise client holidays (S.No. 229): the clients' holiday lists and the days approved for one person. */
  async function Holidays() {
    const rows = await clientHolidayReport(ctx, dateOnly(f.from), dateOnly(f.to));
    return rows.length === 0 ? <EmptyState kind="calendar" title="No client holidays in this period">Dates on a client&apos;s holiday list and approved &ldquo;Client office closed&rdquo; requests appear here.</EmptyState> : (
      <Table minWidth={860}>
        <thead><tr><Th>Client</Th><Th>Date</Th><Th>Reason</Th><Th>For</Th><Th>From</Th><Th>Approved by</Th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <Td><Link href={`/app/clients/${r.clientId}?tab=logins`} className="font-medium text-brand-700 hover:underline">{r.client}</Link>{r.code && <div className="font-mono text-xs text-muted">{r.code}</div>}</Td>
              <Td className="whitespace-nowrap">{formatDate(r.date)}</Td>
              <Td className="text-xs">{r.reason}{r.proof && <> · <a href={`/api/files/${r.proof}`} target="_blank" rel="noopener noreferrer" className="text-brand-700 hover:underline">Proof</a></>}</Td>
              <Td>{r.who}</Td>
              <Td><Badge tone={r.source === "Holiday list" ? "info" : "ok"}>{r.source}</Badge></Td>
              <Td className="text-xs">{r.by ?? "—"}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    );
  }

  async function Eod() {
    const all = await eodExceptions(ctx, scope, f);
    // A tile shows only its own rows; clicked again it shows all.
    const kind = String(sp.kind) in EOD_EXCEPTION_LABEL ? (sp.kind as EodException) : null;
    const rows = kind ? all.filter((r) => r.kind === kind) : all;
    const tile = (k: EodException) => ({ href: `${href("eod")}${kind === k ? "" : `&kind=${k}`}`, active: kind === k });
    const count = (k: EodException) => all.filter((r) => r.kind === k).length;
    const fines = all.reduce((s, r) => s + r.personPenalty + r.leadPenalty, 0);
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Not filed" {...tile("MISSED")} value={count("MISSED")} tone={count("MISSED") ? "danger" : "neutral"} />
          <Stat label="Filed late" {...tile("FILED_LATE")} value={count("FILED_LATE")} tone={count("FILED_LATE") ? "warn" : "neutral"} />
          <Stat label="Filed after check-out" {...tile("AFTER_CHECKOUT")} value={count("AFTER_CHECKOUT")} hint="Within the 1-hour window" tone={count("AFTER_CHECKOUT") ? "info" : "neutral"} />
          <Stat label="Not filed yet" {...tile("DUE")} value={count("DUE")} hint="Window still open" />
          <Stat label="Fines" href={penaltiesHref({ from: f.from, to: f.to })} hint="Who, when and why" value={`₹${fines.toLocaleString("en-IN")}`} tone={fines ? "danger" : "neutral"} />
        </div>
        {rows.length === 0 ? <EmptyState kind="calendar" title="No EOD exceptions in this period">Every EOD report of a day worked was filed before marking out.</EmptyState> : (
          <Table minWidth={1100}>
            <thead><tr><Th>Date</Th><Th>Employee</Th><Th>Team leader</Th><Th>Team</Th><Th>Exception</Th><Th>Marked out</Th><Th>EOD filed</Th><Th>Due by</Th><Th>Penalty status</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.employeeId}|${r.date}`}>
                  <Td className="whitespace-nowrap">{formatDate(dateOnly(r.date))}</Td>
                  <Td className="font-medium"><Link href={`/app/timesheet?tab=team-plans&date=${r.date}`} className="text-brand-700 hover:underline">{r.employee}</Link></Td>
                  <Td className="text-xs">{r.teamLeader ?? <span className="text-muted">Not set</span>}</Td>
                  <Td className="text-xs">{r.department ?? "—"}</Td>
                  <Td><Badge tone={r.kind === "MISSED" ? "danger" : r.kind === "FILED_LATE" ? "warn" : r.kind === "AFTER_CHECKOUT" ? "info" : "neutral"}>{EOD_EXCEPTION_LABEL[r.kind]}</Badge></Td>
                  <Td className="whitespace-nowrap text-xs">{r.markOut ? formatDateTime(r.markOut, tz) : "—"}</Td>
                  <Td className="whitespace-nowrap text-xs">{r.filedAt ? formatDateTime(r.filedAt, tz) : "—"}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(r.fileBy, tz)}</Td>
                  <Td className="text-xs">{r.personPenalty ? <span className="font-medium text-danger">{r.penaltyStatus}</span> : r.penaltyStatus}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    );
  }

  /** Every line left pending or carried forward in an EOD report, with its reason (tracker S.No. 209). */
  async function Reasons() {
    const all = await pendingReasons(ctx, scope, f);
    const later = sp.later === "1";
    const kind = sp.kind === "PENDING" || sp.kind === "CARRIED_FORWARD" ? sp.kind : null;
    const shown = all.filter((r) => later || !r.notDue);
    const rows = shown.filter((r) => !kind || r.status === kind);
    const here = (k: string | null, l = later) => `${href("reasons")}${k ? `&kind=${k}` : ""}${l ? "&later=1" : ""}`;
    const notDue = all.filter((r) => r.notDue).length;
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Pending" value={shown.filter((r) => r.status === "PENDING").length} href={here(kind === "PENDING" ? null : "PENDING")} active={kind === "PENDING"} />
          <Stat label="Carried forward" value={shown.filter((r) => r.status === "CARRIED_FORWARD").length} href={here(kind === "CARRIED_FORWARD" ? null : "CARRIED_FORWARD")} active={kind === "CARRIED_FORWARD"} />
          <Stat label="Waiting for the client" value={shown.filter((r) => r.pendingWith === "CLIENT").length} hint="Also in the Client Pending Report" href="/app/timesheet?tab=report" />
          <Stat label="Not due yet" value={notDue} hint={later ? "Shown below · click to hide" : "Hidden · click to show"} href={here(kind, !later)} active={later} />
        </div>
        {rows.length === 0 ? <EmptyState kind="done" title="No pending work in this period">Work left over in an EOD report is listed here with the reason the person gave. An EOD report cannot be filed without it.</EmptyState> : (
          <Table minWidth={1050}>
            <thead><tr><Th>Date</Th><Th>Employee</Th><Th>Team leader</Th><Th>Task</Th><Th>Client</Th><Th>Status</Th><Th>Reason</Th></tr></thead>
            <tbody>
              {rows.slice(0, 500).map((r) => (
                <tr key={r.key}>
                  <Td className="whitespace-nowrap">{formatDate(dateOnly(r.date))}</Td>
                  <Td className="font-medium"><Link href={`/app/timesheet?tab=team-plans&date=${r.date}`} className="text-brand-700 hover:underline">{r.employee}</Link></Td>
                  <Td className="text-xs">{r.teamLeader ?? <span className="text-muted">Not set</span>}</Td>
                  <Td className="max-w-sm">{r.taskId ? <Link href={`/app/tasks/${r.taskId}`} className="hover:underline">{r.task}</Link> : r.task}</Td>
                  <Td className="max-w-48 text-xs">{r.clients.length > 2 ? <details><summary className="cursor-pointer">{r.clients.length} clients</summary>{r.clients.join(", ")}</details> : r.clients.join(", ") || "—"}</Td>
                  <Td><Badge tone={r.status === "PENDING" ? "warn" : "info"}>{r.status === "PENDING" ? "Pending" : "Carried forward"}</Badge>{r.pendingWith && <div className="mt-1 text-xs text-muted">with {r.pendingWith === "CLIENT" ? "the client" : "our team"}</div>}</Td>
                  <Td className="max-w-sm whitespace-pre-line">{r.reason || <span className="text-muted">None (before the reason was compulsory)</span>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {rows.length > 500 && <p className="text-sm text-muted">The first 500 of {rows.length} rows are shown. The Excel file has all of them; or choose a shorter period.</p>}
      </div>
    );
  }

  /** Who did not send the morning plan by 10:00 or the 2 pm progress update (tracker S.No. 208). */
  async function Checks() {
    const rows = await planCheckExceptions(ctx, scope, f);
    const n = (which: "morning" | "progress", s: CheckState) => rows.filter((r) => r[which] === s).length;
    const tone = (s: CheckState) => (s === "MISSING" ? "danger" : s === "LATE" ? "warn" : s === "SENT" ? "ok" : "neutral");
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Morning plan not sent" value={n("morning", "MISSING")} tone={n("morning", "MISSING") ? "danger" : "neutral"} />
          <Stat label="Morning plan sent late" value={n("morning", "LATE")} tone={n("morning", "LATE") ? "warn" : "neutral"} />
          <Stat label="2 pm update not sent" value={n("progress", "MISSING")} tone={n("progress", "MISSING") ? "danger" : "neutral"} />
          <Stat label="2 pm update sent late" value={n("progress", "LATE")} tone={n("progress", "LATE") ? "warn" : "neutral"} />
        </div>
        {rows.length === 0 ? <EmptyState kind="calendar" title="Everyone updated in time in this period">People at work who send the morning plan or the 2 pm progress update late, or not at all, are listed here. Checked from 24 Dec 2026.</EmptyState> : (
          <Table minWidth={900}>
            <thead><tr><Th>Date</Th><Th>Employee</Th><Th>Team leader</Th><Th>Team</Th><Th>Morning plan</Th><Th>2 pm update</Th><Th>What they wrote</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.employeeId}|${r.date}`}>
                  <Td className="whitespace-nowrap">{formatDate(dateOnly(r.date))}</Td>
                  <Td className="font-medium"><Link href={`/app/timesheet?tab=team-plans&date=${r.date}`} className="text-brand-700 hover:underline">{r.name}</Link></Td>
                  <Td className="text-xs">{r.teamLeader ?? <span className="text-muted">Not set</span>}</Td>
                  <Td className="text-xs">{r.department ?? "—"}</Td>
                  <Td><Badge tone={tone(r.morning)}>{CHECK_LABEL[r.morning]}</Badge>{r.planAt && <div className="mt-1 text-xs text-muted">{formatDateTime(r.planAt, tz)}</div>}</Td>
                  <Td><Badge tone={tone(r.progress)}>{CHECK_LABEL[r.progress]}</Badge>{r.progressAt && <div className="mt-1 text-xs text-muted">{formatDateTime(r.progressAt, tz)}</div>}</Td>
                  <Td className="max-w-sm text-xs">{r.note ?? "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    );
  }

  async function Plans() {
    const rows = await pendingPlanApprovals(ctx, scope, f);
    const overDay = rows.filter((r) => r.pendingMinutes >= 1440).length;
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <Stat label="Plans waiting for approval" value={rows.length} tone={rows.length ? "warn" : "neutral"} />
          <Stat label="Waiting over a day" value={overDay} tone={overDay ? "danger" : "neutral"} />
          <Stat label="Reminded to the approver" value={rows.filter((r) => r.remindedAt).length} hint="Automatic reminder (Settings)" />
        </div>
        {rows.length > 0 && <p className="text-sm text-muted">A plan can be approved here also after its EOD report is filed; it then leaves this list.</p>}
        {rows.length === 0 ? <EmptyState kind="calendar" title="No morning plan is waiting for approval">Every plan sent in this period has been approved.</EmptyState> : (
          <Table minWidth={980}>
            <thead><tr><Th>Date</Th><Th>Employee</Th><Th>Team</Th><Th>Approver</Th><Th>Submitted at</Th><Th>Pending for</Th><Th>Tasks</Th><Th>Reminder</Th><Th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.planId}>
                  <Td className="whitespace-nowrap">{formatDate(dateOnly(r.date))}</Td>
                  <Td className="font-medium"><Link href={`/app/timesheet?tab=team-plans&date=${r.date}`} className="text-brand-700 hover:underline">{r.employee}</Link></Td>
                  <Td className="text-xs">{r.department ?? "—"}</Td>
                  <Td className="text-xs">{r.approvers}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(r.submittedAt, tz)}</Td>
                  <Td><Badge tone={r.pendingMinutes >= 1440 ? "danger" : r.pendingMinutes >= 120 ? "warn" : "neutral"}>{pendingFor(r.pendingMinutes)}</Badge></Td>
                  <Td className="tabular-nums">{r.lines}</Td>
                  <Td className="whitespace-nowrap text-xs">{r.remindedAt ? `Sent ${formatDateTime(r.remindedAt, tz)}` : "—"}</Td>
                  <Td>{r.employeeId !== ctx.employee?.id && <ActionButton action={approvePlanAction.bind(null, r.planId)}>Approve</ActionButton>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    );
  }

  async function Location() {
    const rows = await locationExceptions(ctx, scope, f);
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted">Attendance and client check-ins marked outside the range of the place chosen. Places and their range are set in <Link href="/app/settings?tab=locations" className="font-medium text-brand-700 hover:underline">Settings → Attendance locations</Link> and on each client&apos;s page.</p>
        {rows.length === 0 ? <EmptyState kind="calendar" title="No attendance outside the range in this period" /> : (
          <Table minWidth={900}>
            <thead><tr><Th>Date</Th><Th>Employee</Th><Th>Team</Th><Th>What</Th><Th>Place chosen</Th><Th>Time</Th><Th>Distance</Th><Th>Map</Th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <Td className="whitespace-nowrap">{formatDate(dateOnly(r.date))}</Td>
                  <Td className="font-medium">{r.employee}</Td>
                  <Td className="text-xs">{r.department ?? "—"}</Td>
                  <Td>{r.what}</Td>
                  <Td className="text-xs">{r.place ?? "—"}</Td>
                  <Td className="whitespace-nowrap text-xs">{r.at ? formatDateTime(r.at, tz) : "—"}</Td>
                  <Td><Badge tone="danger">{distanceText(r.distanceM)} away</Badge></Td>
                  <Td>{r.latitude != null && r.longitude != null ? <a href={mapLink(r.latitude, r.longitude)} target="_blank" rel="noreferrer" className="text-xs font-medium text-brand-700 hover:underline">Open map</a> : "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    );
  }
}
