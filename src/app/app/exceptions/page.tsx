import Link from "next/link";
import { notFound } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { requireCapability } from "@/lib/session";
import { formatDate, formatDateTime, dateOnly } from "@/lib/dates";
import { isUuid, listParam } from "@/lib/list-params";
import { MultiSelect } from "@/components/multi-select";
import { Badge, Card, DownloadButton, EmptyState, PageHeader, Stat, TabNav, Table, Td, Th } from "@/components/ui";
import {
  EOD_EXCEPTION_LABEL, eodExceptions, exceptionFilterOptions, exceptionScope, locationExceptions, parseExceptionFilters, pendingFor, pendingPlanApprovals,
  type ExceptionFilters,
} from "@/lib/services/exception-reports";
import { distanceText, mapLink } from "@/lib/domain/geofence";

const TABS = ["eod", "plans", "location"] as const;
type Tab = (typeof TABS)[number];

function query(tab: Tab, f: ExceptionFilters) {
  const p = new URLSearchParams({ tab, from: f.from, to: f.to });
  f.departments.forEach((x) => p.append("team", x));
  f.employees.forEach((x) => p.append("employee", x));
  f.approvers.forEach((x) => p.append("approver", x));
  return p.toString();
}

/**
 * Exception reports (client tracker S.No. 174–176, 8 Dec 2026): EOD report not filed / filed late, morning
 * plans waiting for approval, and attendance marked outside the place's range. Team Leads see their line;
 * the owner / administrators everyone.
 */
export default async function ExceptionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("timesheet.fill_own");
  const scope = await exceptionScope(ctx);
  if (!scope) notFound();
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(String(sp.tab)) ? (sp.tab as Tab) : "eod";
  const tz = ctx.organization.timezone;
  const f = parseExceptionFilters(sp, tz, isUuid, listParam);
  const options = await exceptionFilterOptions(ctx, scope);

  return (
    <>
      <PageHeader
        icon={<TriangleAlert />}
        title="Exception reports"
        description={scope === "ALL" ? "Deviations across the firm: EOD reports, morning plan approvals and attendance location." : "Deviations in your team: EOD reports, morning plan approvals and attendance location."}
        actions={<DownloadButton href={`/app/exceptions/export?${query(tab, f)}`}>Export to Excel</DownloadButton>}
      />
      <TabNav
        current={tab}
        tabs={[
          { key: "eod", label: "EOD report", href: `/app/exceptions?${query("eod", f)}` },
          { key: "plans", label: "Morning plan approval", href: `/app/exceptions?${query("plans", f)}` },
          { key: "location", label: "Attendance location", href: `/app/exceptions?${query("location", f)}` },
        ]}
      />
      <form className="mb-4 flex flex-wrap items-end gap-2" role="search">
        <input type="hidden" name="tab" value={tab} />
        <label className="text-sm"><span className="mb-1 block font-medium">From</span><input type="date" name="from" defaultValue={f.from} className="h-10 rounded-md border border-line bg-surface px-2 text-sm" /></label>
        <label className="text-sm"><span className="mb-1 block font-medium">To</span><input type="date" name="to" defaultValue={f.to} className="h-10 rounded-md border border-line bg-surface px-2 text-sm" /></label>
        <MultiSelect name="team" label="Team" allLabel="All teams" defaultValue={f.departments} options={options.departments} className="w-44" />
        <MultiSelect name="employee" label="Employee" allLabel="All employees" defaultValue={f.employees} options={options.employees} className="w-52" />
        {tab !== "location" && <MultiSelect name="approver" label={tab === "plans" ? "Approver" : "Team leader"} allLabel={tab === "plans" ? "All approvers" : "All team leaders"} defaultValue={f.approvers} options={options.approvers} className="w-52" />}
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Show</button>
      </form>
      {tab === "eod" && <Eod />}
      {tab === "plans" && <Plans />}
      {tab === "location" && <Location />}
    </>
  );

  async function Eod() {
    const rows = await eodExceptions(ctx, scope!, f);
    const count = (k: keyof typeof EOD_EXCEPTION_LABEL) => rows.filter((r) => r.kind === k).length;
    const fines = rows.reduce((s, r) => s + r.personPenalty + r.leadPenalty, 0);
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Not filed" value={count("MISSED")} tone={count("MISSED") ? "danger" : "neutral"} />
          <Stat label="Filed late" value={count("FILED_LATE")} tone={count("FILED_LATE") ? "warn" : "neutral"} />
          <Stat label="Filed after check-out" value={count("AFTER_CHECKOUT")} hint="Within the 1-hour window" tone={count("AFTER_CHECKOUT") ? "info" : "neutral"} />
          <Stat label="Not filed yet" value={count("DUE")} hint="Window still open" />
          <Stat label="Fines" value={`₹${fines.toLocaleString("en-IN")}`} tone={fines ? "danger" : "neutral"} />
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

  async function Plans() {
    const rows = await pendingPlanApprovals(ctx, scope!, f);
    const overDay = rows.filter((r) => r.pendingMinutes >= 1440).length;
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <Stat label="Plans waiting for approval" value={rows.length} tone={rows.length ? "warn" : "neutral"} />
          <Stat label="Waiting over a day" value={overDay} tone={overDay ? "danger" : "neutral"} />
          <Stat label="Reminded to the approver" value={rows.filter((r) => r.remindedAt).length} hint="Automatic reminder (Settings)" />
        </div>
        {rows.length === 0 ? <EmptyState kind="calendar" title="No morning plan is waiting for approval">Every plan sent in this period has been approved.</EmptyState> : (
          <Table minWidth={980}>
            <thead><tr><Th>Date</Th><Th>Employee</Th><Th>Team</Th><Th>Approver</Th><Th>Submitted at</Th><Th>Pending for</Th><Th>Tasks</Th><Th>Reminder</Th></tr></thead>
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
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    );
  }

  async function Location() {
    const rows = await locationExceptions(ctx, scope!, f);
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
