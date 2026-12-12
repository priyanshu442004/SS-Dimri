import { SearchBox } from "@/components/suggest-input";
import type { Metadata } from "next";
import Link from "next/link";
import { ListChecks } from "lucide-react";
import clsx from "clsx";
import { requireCapability } from "@/lib/session";
import { formatDate, isoDateInTz } from "@/lib/dates";
import { CELL_LABELS, TRACKER_STATUS_LABELS, TRACKER_STATUS_ORDER, TRACKER_TABS, type CellState, type TrackerStatus } from "@/lib/domain/trackers";
import { parseTrackerFilters, trackerOwners, trackerView } from "@/lib/services/trackers";
import { billCounts, hasBillAccess } from "@/lib/services/utility-bills";
import { Badge, Card, DownloadButton, EmptyState, PageHeader, Stat, TabNav, Table, Td, Th } from "@/components/ui";

export const metadata: Metadata = { title: "Trackers" };
const selectCls = "h-10 rounded-md border border-line bg-surface px-2 text-sm";
const STATUS_TONE: Record<TrackerStatus, "ok" | "info" | "neutral" | "danger" | "warn"> = { done: "ok", working: "info", not_started: "neutral", overdue: "danger", waiting: "warn" };
const CELL_CLS: Record<CellState, string> = {
  done: "bg-ok/80 text-white", working: "bg-info/80 text-white", overdue: "bg-danger text-white", todo: "bg-subtle text-muted", na: "bg-line text-muted",
};
const CELL_MARK: Record<CellState, string> = { done: "✓", working: "…", overdue: "!", todo: "", na: "–" };

// Trackers (tracker S.No. 133): all clients' returns and compliances, step by step, in one place. The status
// follows the task's work steps by itself; clicking a tile filters the list, clicking a client opens its task.
export default async function TrackersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("tasks.use");
  const sp = await searchParams;
  const f = parseTrackerFilters(sp);
  const bills = await hasBillAccess(ctx);
  const tabs = TRACKER_TABS.filter((t) => t.key !== "utility" || bills);
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const all = { tab: f.tab, workflow: f.workflow, month: f.month, owner: f.owner, q: f.q, status: f.status, step: f.step ? String(f.step) : undefined, ...patch };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return `/app/trackers?${p.toString()}`;
  };

  return (
    <>
      <PageHeader icon={<ListChecks />} title="Trackers"
        description="Every client's returns and compliances with the step each one has reached. The status updates by itself as the team moves the steps on the task — there is nothing to fill in here."
        actions={f.tab !== "utility" && <DownloadButton href={qs({}).replace("/app/trackers?", "/app/trackers/export?")}>Export to Excel</DownloadButton>} />
      <TabNav current={f.tab} tabs={tabs.map((t) => ({ key: t.key, label: t.label, href: t.key === "utility" ? "/app/trackers?tab=utility" : `/app/trackers?tab=${t.key}${f.month ? `&month=${f.month}` : ""}` }))} />
      {f.tab === "utility" ? <Utility /> : <Steps />}
    </>
  );

  async function Utility() {
    const c = await billCounts(ctx);
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Stat label="Overdue" value={c.overdue} tone={c.overdue ? "danger" : "neutral"} href="/app/utility-bills?show=OVERDUE" />
          <Stat label="To pay now" value={c.overdue + c.dueNow} tone={c.dueNow ? "warn" : "neutral"} href="/app/utility-bills?show=action" />
          <Stat label="Coming up (7 days)" value={c.upcoming} tone="info" href="/app/utility-bills?show=UPCOMING" />
          <Stat label="Paid, to verify" value={c.unverified} href="/app/utility-bills?tab=payments&show=unverified" />
          <Stat label="All bills" value={c.total} href="/app/utility-bills" />
        </div>
        <p className="text-sm"><Link href="/app/utility-bills" className="font-medium text-brand-700 hover:underline">Open the utility bill tracker →</Link></p>
      </div>
    );
  }

  async function Steps() {
    const [v, owners] = await Promise.all([trackerView(ctx, f), trackerOwners(ctx)]);
    const thisMonth = isoDateInTz(new Date(), ctx.organization.timezone).slice(0, 7);
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {TRACKER_STATUS_ORDER.map((s) => (
            <Stat key={s} label={TRACKER_STATUS_LABELS[s]} value={v.counts[s]} tone={v.counts[s] ? STATUS_TONE[s] : "neutral"} href={qs({ status: f.status === s ? undefined : s })} active={f.status === s} />
          ))}
        </div>
        <form className="flex flex-wrap items-end gap-2" role="search">
          <input type="hidden" name="tab" value={f.tab} />
          {f.status && <input type="hidden" name="status" value={f.status} />}
          {f.step && <input type="hidden" name="step" value={f.step} />}
          {v.workflows.length > 1 && (
            <select name="workflow" defaultValue={f.workflow ?? ""} className={selectCls} aria-label="Return / work">
              <option value="">All in {v.tab.label}</option>
              {v.workflows.map((w) => <option key={w.code} value={w.code}>{w.label}</option>)}
            </select>
          )}
          <label className="text-xs text-muted">Period (due in)
            <input type="month" name="month" defaultValue={f.month ?? ""} className={`${selectCls} block`} />
          </label>
          <select name="owner" defaultValue={f.owner ?? ""} className={selectCls} aria-label="Owner">
            <option value="">Everyone I can see</option>
            {owners.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <SearchBox key={f.q ?? ""} defaultValue={f.q ?? ""} placeholder="Client, GSTIN or PAN" ariaLabel="Search client, GSTIN or PAN" kinds={["clients"]} className="w-56" />
          <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Apply</button>
          {!f.month && <Link href={qs({ month: thisMonth })} className="text-xs text-muted hover:text-ink">This month only</Link>}
          {f.step && v.workflow && <Badge tone="info">Waiting at step {f.step}: {v.workflow.stages[f.step - 1]?.name} · <Link href={qs({ step: undefined })} className="underline">show all steps</Link></Badge>}
          {(f.month || f.owner || f.q || f.status || f.workflow || f.step) && <Link href={`/app/trackers?tab=${f.tab}`} className="text-xs text-muted hover:text-ink">Clear filters</Link>}
        </form>
        <div className="flex flex-wrap gap-3 text-xs text-muted" aria-label="Key">
          {(["done", "working", "overdue", "todo", "na"] as CellState[]).map((c) => <span key={c} className="inline-flex items-center gap-1"><span className={clsx("grid size-4 place-items-center rounded text-[10px]", CELL_CLS[c])}>{CELL_MARK[c]}</span>{CELL_LABELS[c]}</span>)}
        </div>
        {v.total === 0 ? (
          <EmptyState kind="documents" title="Nothing to track here yet">Tasks with these work steps appear here as soon as they are created — automatically from the compliances ticked for each client, or when a task is given the steps.</EmptyState>
        ) : v.groups.every((g) => g.rows.length === 0) ? (
          <EmptyState kind="documents" title="Nothing matches">Try another filter.</EmptyState>
        ) : v.groups.filter((g) => g.rows.length).map((g) => (
          <Card key={g.workflow.code} title={`${g.workflow.label} (${g.rows.length})`} padded={false}>
            <Table minWidth={760 + g.workflow.stages.length * 34}>
              <thead>
                <tr>
                  <Th>Client</Th><Th>Period</Th>
                  {g.workflow.stages.map((s, i) => <Th key={i} className="px-0.5 text-center"><span title={`${i + 1}. ${s.name} (${s.doneBy})`} className="cursor-help">{i + 1}</span></Th>)}
                  <Th>Status</Th><Th>Filed on / ARN</Th><Th>Maker</Th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r) => (
                  <tr key={r.taskId}>
                    <Td>
                      <Link href={`/app/tasks/${r.taskId}`} className="font-medium text-ink hover:underline">{r.client}</Link>
                      <div className="max-w-56 truncate text-xs text-muted" title={r.title}>{r.gstin ?? r.title}</div>
                    </Td>
                    <Td className="whitespace-nowrap text-xs">{r.period ?? "—"}{r.due && <div className="text-muted">due {formatDate(r.due)}</div>}</Td>
                    {r.cells.map((c, i) => (
                      <Td key={i} className="px-0.5 text-center">
                        <span title={`${i + 1}. ${g.workflow.stages[i].name}: ${CELL_LABELS[c]}`} className={clsx("mx-auto grid size-6 place-items-center rounded text-xs font-semibold", CELL_CLS[c])}>{CELL_MARK[c]}</span>
                      </Td>
                    ))}
                    <Td className="text-xs"><Badge tone={STATUS_TONE[r.status]}>{TRACKER_STATUS_LABELS[r.status]}</Badge><div className="mt-1 max-w-52 truncate text-muted" title={r.stepLabel}>{r.stepLabel}</div></Td>
                    <Td className="whitespace-nowrap text-xs">{r.filedOn ? formatDate(r.filedOn) : "—"}{r.evidence && <div className="max-w-40 truncate text-muted" title={r.evidence}>{r.evidence}</div>}</Td>
                    <Td className="text-xs">{r.maker ?? "—"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        ))}
      </div>
    );
  }
}
