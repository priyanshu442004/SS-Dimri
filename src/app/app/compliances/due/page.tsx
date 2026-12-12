import { SearchBox } from "@/components/suggest-input";
import type { Metadata } from "next";
import Link from "next/link";
import { clsx } from "clsx";
import { AlertTriangle, CalendarClock } from "lucide-react";
import { prisma } from "@/lib/db";
import { clientScope } from "@/lib/services/clients";
import { formatDate, dateOnly } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { AGENDA_STATUS_LABELS, type AgendaStatus } from "@/lib/services/compliance-agenda";
import { DUE_WINDOWS, dueQuery, dueRows, parseDueView } from "@/lib/services/compliance-due-view";
import { itemsOf } from "@/lib/services/compliance-rules";
import { Badge, DownloadButton, EmptyState, Notice, PageHeader, Stat, TabNav, Table, Td, Th } from "@/components/ui";
import { DueCalendarSection } from "../../due-calendar-section";

export const metadata: Metadata = { title: "Compliance due dates" };

const TONE: Record<AgendaStatus, "danger" | "info" | "neutral" | "warn" | "ok"> = { overdue: "danger", open: "info", upcoming: "neutral", no_date: "warn", done: "ok" };
const KIND_LABEL = { compliance: "Compliance", notice: "Notice", utility: "Utility bill" } as const;
const selectCls = "h-10 rounded-md border border-line bg-surface px-2 text-sm";
const d = (iso: string | null) => (iso ? formatDate(dateOnly(iso)) : "—");

// Every compliance due date of the clients a person may see: overdue filings, what is coming (with or
// without its task yet), and a month calendar — the "See all" of the dashboard calendar (Dec 2026).
export default async function ComplianceDuePage({ searchParams }: PageProps<"/app/compliances/due">) {
  const ctx = await requireCapability("compliance.use");
  const v = parseDueView(await searchParams);
  const manage = can(ctx, "compliance.manage");
  const items = await prisma.complianceItem.findMany({ where: { AND: [itemsOf(ctx.organization.id), { isFirmOnly: false }] }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true, department: true } });
  const departments = [...new Set([...items.map((i) => i.department), "Office"])];
  const client = v.client ? await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: v.client }] }, select: { tradeName: true } }) : null;

  const filters = (
    <form className="mb-4 flex flex-wrap items-end gap-2" role="search">
      <input type="hidden" name="view" value={v.view} />
      {v.client && <input type="hidden" name="client" value={v.client} />}
      {v.view === "upcoming" && !v.from && (
        <select name="days" defaultValue={String(v.days)} className={selectCls} aria-label="Window">
          {DUE_WINDOWS.map((n) => <option key={n} value={n}>Next {n} days</option>)}
        </select>
      )}
      {v.view === "upcoming" && v.from && <><input type="hidden" name="from" value={v.from} /><input type="hidden" name="to" value={v.to} /></>}
      <select name="dept" defaultValue={v.dept} className={selectCls} aria-label="Department">
        <option value="">All departments</option>
        {departments.map((x) => <option key={x} value={x}>{x}</option>)}
      </select>
      <select name="item" defaultValue={v.item} className={clsx(selectCls, "max-w-64")} aria-label="Compliance">
        <option value="">All compliances</option>
        {items.filter((i) => !v.dept || i.department === v.dept).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
      </select>
      {v.view !== "calendar" && (
        <select name="status" defaultValue={v.status} className={selectCls} aria-label="Status">
          <option value="">Any status</option>
          {(Object.keys(AGENDA_STATUS_LABELS) as AgendaStatus[]).map((s) => <option key={s} value={s}>{AGENDA_STATUS_LABELS[s]}</option>)}
        </select>
      )}
      {!v.client && <SearchBox key={v.q} defaultValue={v.q} placeholder="Client name or code" ariaLabel="Client" kinds={["clients"]} className="w-56" />}
      <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Apply</button>
      {(v.dept || v.item || v.status || v.q || v.client || v.from) && <Link href={`/app/compliances/due${dueQuery({ ...v, dept: "", item: "", status: "", q: "", client: "", from: "", to: "" })}`} className="h-10 px-2 text-sm leading-10 text-muted hover:text-ink">Clear</Link>}
    </form>
  );

  return (
    <>
      <PageHeader
        icon={<CalendarClock />}
        title="Compliance due dates"
        back={{ href: "/app/compliances", label: "Compliance" }}
        description={manage
          ? "Every client's compliance due dates: filings overdue after their internal due date, what is coming with or without its task yet, notice replies and office bills."
          : "Due dates of the clients you work on and the filings you make, check or review."}
        actions={v.view !== "calendar" && <DownloadButton href={`/app/compliances/due/export${dueQuery(v)}`}>Export to Excel</DownloadButton>}
      />
      {client && <div className="mb-4"><Notice>Showing <strong>{client.tradeName}</strong> only. <Link href={`/app/compliances/due${dueQuery({ ...v, client: "" })}`} className="font-medium underline">Show all clients</Link></Notice></div>}
      <TabNav current={v.view} tabs={[
        { key: "overdue", label: "Overdue", href: `/app/compliances/due${dueQuery({ ...v, view: "overdue", status: "" })}` },
        { key: "upcoming", label: "Upcoming", href: `/app/compliances/due${dueQuery({ ...v, view: "upcoming" })}` },
        { key: "calendar", label: "Calendar", href: `/app/compliances/due${dueQuery({ ...v, view: "calendar" })}` },
      ]} />
      {filters}
      {v.view === "calendar" ? <DueCalendarSection ctx={ctx} month={v.cal} /> : <Rows />}
    </>
  );

  async function Rows() {
    const { rows, from, to } = await dueRows(ctx, v);
    const count = (s: AgendaStatus) => rows.filter((r) => r.status === s).length;
    const shown = rows.slice(0, 2000);
    return (
      <div className="space-y-4">
        {v.view === "upcoming" ? (
          <>
            <p className="text-sm text-muted">Due from <strong className="text-ink">{d(from)}</strong> to <strong className="text-ink">{d(to)}</strong> · {rows.length} due date{rows.length === 1 ? "" : "s"}</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="In progress (task created)" value={count("open")} tone="info" href={`/app/compliances/due${dueQuery({ ...v, status: v.status === "open" ? "" : "open" })}`} active={v.status === "open"} />
              <Stat label="Task on its date" value={count("upcoming")} href={`/app/compliances/due${dueQuery({ ...v, status: v.status === "upcoming" ? "" : "upcoming" })}`} active={v.status === "upcoming"} />
              <Stat label="Waits for a date" value={count("no_date")} tone={count("no_date") ? "warn" : "neutral"} href={`/app/compliances/due${dueQuery({ ...v, status: v.status === "no_date" ? "" : "no_date" })}`} active={v.status === "no_date"} />
              <Stat label="Done" value={count("done")} tone="ok" href={`/app/compliances/due${dueQuery({ ...v, status: v.status === "done" ? "" : "done" })}`} active={v.status === "done"} />
            </div>
          </>
        ) : (
          <p className="text-sm text-muted">Filings not done after their internal due date (2 days before the statutory due date), and notices not replied by their date: {rows.length}.</p>
        )}
        {rows.length === 0 ? (
          <EmptyState kind="calendar" title={v.view === "overdue" ? "Nothing overdue" : "Nothing due"}>
            {v.view === "overdue" ? "Every filing is on time." : "No due date in this window for these filters."}
          </EmptyState>
        ) : (
          <Table minWidth={1180}>
            <thead><tr><Th>Due date</Th><Th>Internal due</Th><Th>Task date</Th><Th>Client</Th><Th>Compliance</Th><Th>Period</Th><Th>Department</Th><Th>Status</Th><Th>Step</Th><Th>Maker</Th><Th /></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} className={clsx(r.status === "overdue" && "bg-danger-bg/40")}>
                  <Td className="whitespace-nowrap font-medium">{d(r.due)}</Td>
                  <Td className="whitespace-nowrap text-xs">{d(r.internalDue)}</Td>
                  <Td className="whitespace-nowrap text-xs">{d(r.taskDate)}</Td>
                  <Td>{r.clientId ? <Link href={`/app/clients/${r.clientId}`} className="font-medium hover:underline">{r.client}</Link> : <span className="text-muted">The firm</span>}</Td>
                  <Td>{r.title}{r.kind !== "compliance" && <span className="ml-1.5"><Badge tone={r.kind === "notice" ? "warn" : "neutral"}>{KIND_LABEL[r.kind]}</Badge></span>}{r.form && <div className="text-xs text-muted">{r.form}</div>}</Td>
                  <Td className="whitespace-nowrap text-xs">{r.period ?? "—"}</Td>
                  <Td className="text-xs">{r.department}</Td>
                  <Td><Badge tone={TONE[r.status]}>{AGENDA_STATUS_LABELS[r.status]}</Badge></Td>
                  <Td className="max-w-56 text-xs">{r.step ?? "—"}</Td>
                  <Td className="text-xs">{r.maker ?? "—"}{r.unallocated && <span className="ml-1 inline-flex items-center gap-0.5 text-warn" title="No team allocated: it went to the fallback person"><AlertTriangle className="size-3" aria-hidden />no team</span>}</Td>
                  <Td>{r.taskId ? <Link href={`/app/tasks/${r.taskId}`} className="text-sm font-medium text-brand-700 hover:underline">Task</Link> : r.status === "no_date" && r.clientId && manage ? <Link href={`/app/clients/${r.clientId}?tab=details`} className="text-xs text-brand-700 hover:underline">Set date</Link> : null}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {rows.length > shown.length && <p className="text-xs text-muted">Showing the first {shown.length} of {rows.length}: narrow the filters or export to Excel for all.</p>}
      </div>
    );
  }
}
