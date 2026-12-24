import Link from "next/link";
import { MessageSquareWarning } from "lucide-react";
import { MultiSelect } from "@/components/multi-select";
import { Badge, DownloadButton, EmptyState, PageHeader, Stat, StatusBadge, Table, Td, Th } from "@/components/ui";
import { dateOnly, formatDate } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { clientPendingItems } from "@/lib/services/client-pending";
import { lineEmployeeOptions, visibleClientOptions } from "@/lib/services/lookups";
import { observationFilters } from "@/lib/services/observation-filters";
import { observationReport } from "@/lib/services/observations";
import type { AppContext } from "@/lib/session";

const day = "h-10 rounded-md border border-line bg-surface px-2 text-sm";

/** Client Observation report (tracker S.No. 210), next to the Client Pending Report, with a task from every line. */
export async function ObservationReport({ ctx, sp }: { ctx: AppContext; sp: Record<string, string | string[] | undefined> }) {
  const f = observationFilters(sp, ctx.organization.timezone);
  const manager = can(ctx, "observations.manage");
  const [all, clients, people, pending] = await Promise.all([
    observationReport(ctx, { ...f, state: "all" }), manager ? visibleClientOptions(ctx) : [], manager ? lineEmployeeOptions(ctx) : [],
    can(ctx, "timesheet.fill_own") ? clientPendingItems(ctx).catch(() => []) : [],
  ]);
  const rows = all.filter((r) => f.state === "all" || r.open === (f.state === "open"));
  const waiting = new Map<string, number>();
  for (const p of pending) waiting.set(p.client.toLowerCase(), (waiting.get(p.client.toLowerCase()) ?? 0) + 1);
  const qs = (state: string) => {
    const q = new URLSearchParams({ tab: "report", state, from: f.from, to: f.to });
    f.clients.forEach((c) => q.append("client", c));
    f.people.forEach((p) => q.append("person", p));
    return q.toString();
  };
  const open = all.filter((r) => r.open);
  const canTask = can(ctx, "tasks.create") && !ctx.viewOnly;
  const taskHref = (r: (typeof rows)[number]) => `/app/tasks/new?${new URLSearchParams({ client: r.clientId, title: `Client observation: ${r.details}`.replace(/\s+/g, " ").slice(0, 160), details: r.details.slice(0, 1500), observation: r.id })}`;
  return (
    <>
      <PageHeader icon={<MessageSquareWarning />} title="Client observation report" back={{ href: "/app/observations", label: "Client observations" }}
        description="What clients said about our work, who answers it, how long it has been open and what came of it."
        actions={<><Link href="/app/timesheet?tab=report" className="inline-flex h-10 items-center rounded-md border border-line bg-surface px-4 text-sm font-medium hover:bg-subtle">Client Pending Report</Link><DownloadButton href={`/app/observations/export?${qs(f.state)}`}>Excel</DownloadButton></>} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Open" value={open.length} href={`/app/observations?${qs("open")}`} active={f.state === "open"} tone={open.length ? "warn" : "neutral"} hint={`${open.filter((r) => r.days > 7).length} open over 7 days`} />
        <Stat label="Resolved & closed" value={all.length - open.length} href={`/app/observations?${qs("closed")}`} active={f.state === "closed"} />
        <Stat label="All" value={all.length} href={`/app/observations?${qs("all")}`} active={f.state === "all"} hint={`${all.filter((r) => r.fromClient).length} raised by the client`} />
        <Stat label="Open without a task" value={open.filter((r) => !r.task).length} hint="Create task on the line" />
      </div>
      <form className="mb-4 flex flex-wrap items-end gap-2" role="search">
        <input type="hidden" name="tab" value="report" /><input type="hidden" name="state" value={f.state} />
        <label className="text-sm"><span className="mb-1 block font-medium">From</span><input type="date" name="from" defaultValue={f.from} className={day} /></label>
        <label className="text-sm"><span className="mb-1 block font-medium">To</span><input type="date" name="to" defaultValue={f.to} className={day} /></label>
        {manager && <MultiSelect name="client" label="Client" allLabel="All clients" defaultValue={f.clients} options={clients} className="w-52" />}
        {manager && <MultiSelect name="person" label="Responsible" allLabel="Everyone" defaultValue={f.people} options={people} className="w-52" />}
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Show</button>
      </form>
      <details className="mb-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium">What is in this report, from where, and who sees it</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">
          <li><strong className="text-ink">From the client:</strong> &ldquo;Raise observations&rdquo; on work we shared in the client portal, or &ldquo;Observations raised&rdquo; set on a task in the client&apos;s report.</li>
          <li><strong className="text-ink">From the team:</strong> &ldquo;Log an observation&rdquo; on the Client observations page, after a call, a mail or a visit.</li>
          <li><strong className="text-ink">Task:</strong> &ldquo;Create task&rdquo; opens a new task with the client and the text filled in. The task is linked here and the observation becomes &ldquo;in progress&rdquo;.</li>
          <li><strong className="text-ink">Who sees it:</strong> administrators see all; a Team Lead the clients of their line; everyone else the observations given to them.</li>
          <li><strong className="text-ink">Client Pending Report</strong> is the other side: what we wait for from the client. &ldquo;Also pending&rdquo; shows how many such items that client has.</li>
        </ul>
      </details>
      {rows.length === 0 ? <EmptyState kind="done" title={f.state === "open" ? "No open observation in this period" : "No observation in this period"} /> : (
        <Table minWidth={1120}>
          <thead><tr><Th>Client</Th><Th>Date</Th><Th>Observation</Th><Th>Responsible</Th><Th>Status</Th><Th>Days</Th><Th>Latest / resolution</Th><Th>Task</Th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <Td><Link href={`/app/clients/${r.clientId}`} className="font-medium text-brand-700 hover:underline">{r.client}</Link>{!!waiting.get(r.client.toLowerCase()) && <div className="text-xs"><Link href={`/app/timesheet?${new URLSearchParams({ tab: "report", client: r.client })}`} className="text-muted hover:underline">Also pending: {waiting.get(r.client.toLowerCase())}</Link></div>}</Td>
                <Td className="whitespace-nowrap">{formatDate(r.observedOn)}</Td>
                <Td className="max-w-sm"><Link href={`/app/observations/${r.id}`} className="line-clamp-3 hover:underline">{r.details}</Link><div className="mt-1"><Badge tone={r.fromClient ? "warn" : "neutral"}>{r.fromClient ? "From client" : "Logged by team"}</Badge></div></Td>
                <Td>{r.responsible ?? <span className="text-muted">Unassigned</span>}</Td>
                <Td><StatusBadge status={r.status} /></Td>
                <Td className={`tabular-nums ${r.open && r.days > 7 ? "font-semibold text-danger" : ""}`}>{r.days}</Td>
                <Td className="max-w-xs text-xs">{r.resolution ?? r.latest?.note ?? "—"}</Td>
                <Td className="max-w-48">{r.task ? <><Link href={`/app/tasks/${r.task.id}`} className="line-clamp-2 text-brand-700 hover:underline">{r.task.title}</Link><StatusBadge status={r.task.status} /></> : r.open && canTask ? <Link href={taskHref(r)} className="whitespace-nowrap font-medium text-brand-700 hover:underline">Create task</Link> : "—"}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <p className="mt-3 text-xs text-muted">{formatDate(dateOnly(f.from))} to {formatDate(dateOnly(f.to))}</p>
    </>
  );
}
