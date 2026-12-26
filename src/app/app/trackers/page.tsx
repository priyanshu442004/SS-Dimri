import { SearchBox } from "@/components/suggest-input";
import type { Metadata } from "next";
import Link from "next/link";
import { ListChecks } from "lucide-react";
import clsx from "clsx";
import { requireCapability } from "@/lib/session";
import { can } from "@/lib/permissions";
import { AutoSubmitSelect } from "@/components/auto-submit";
import { ApplicabilityList, CreateMissing, FiledCell, NotApplicable, StepCell } from "./cells";
import { formatDate, isoDateInTz } from "@/lib/dates";
import { CELL_LABELS, monthName, periodsText, TRACKER_STATUS_LABELS, TRACKER_STATUS_ORDER, TRACKER_TABS, type CellState, type TrackerStatus } from "@/lib/domain/trackers";
import { applicabilityView, parseTrackerFilters, trackerOwners, trackerView } from "@/lib/services/trackers";
import { billsHref } from "@/lib/domain/utility-bills";
import { hasBillAccess } from "@/lib/services/utility-bills";
import { PORTAL_LABELS } from "@/lib/domain/tracker-registers";
import { LoginCell } from "./register-cells";
import { BillsPanel } from "../utility-bills/bills-panel";
import { registersOfTab } from "@/lib/domain/tracker-registers";
import { RegisterChips, RegisterPanel } from "./register-panel";
import { Badge, Card, DownloadButton, EmptyState, PageHeader, Pagination, Stat, TabNav, Table, Td, Th } from "@/components/ui";

export const metadata: Metadata = { title: "Trackers" };
const PAGE_SIZE = 50;
const selectCls = "h-10 rounded-md border border-line bg-surface px-2 text-sm";
const STATUS_TONE: Record<TrackerStatus, "ok" | "info" | "neutral" | "danger" | "warn"> = { done: "ok", working: "info", not_started: "neutral", overdue: "danger", waiting: "warn" };
const CELL_CLS: Record<CellState, string> = {
  done: "bg-ok/80 text-white", working: "bg-info/80 text-white", overdue: "bg-danger text-white", todo: "bg-subtle text-muted", na: "bg-line text-muted",
};
const CELL_MARK: Record<CellState, string> = { done: "✓", working: "…", overdue: "!", todo: "", na: "–" };

// Trackers (tracker S.No. 133): all clients' returns and compliances, step by step, in one place. The status
// follows the task's work steps by itself; clicking a tile filters the list, clicking a client opens its task.
export default async function TrackersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("app.use");
  const sp = await searchParams;
  const bills = await hasBillAccess(ctx);
  // Someone without the tasks module who pays or checks a bill opens the Utility bills tab only.
  const steps = can(ctx, "tasks.use");
  if (!steps && !bills) await requireCapability("tasks.use");
  const f = parseTrackerFilters(steps ? sp : { ...sp, tab: "utility" }, isoDateInTz(new Date(), ctx.organization.timezone).slice(0, 7));
  const tabs = TRACKER_TABS.filter((t) => (t.key === "utility" ? bills : steps));
  const utility = f.tab === "utility" && bills;
  // The client's own trackers (25 Dec 2026) open first; the step-by-step grid of the tasks is "Work steps".
  const registers = registersOfTab(f.tab);
  const asked = typeof sp.reg === "string" ? sp.reg : undefined;
  const register = utility || asked === "steps" ? null : registers.find((r) => r.key === asked)?.key ?? (!asked && (f.step || f.view || f.workflow || f.status || f.item || f.owner) ? null : registers[0]?.key ?? null);
  const stepsTab = f.tab !== "iec";
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const all = { tab: f.tab, reg: registers.length ? "steps" : undefined, view: f.view, show: f.show, workflow: f.workflow, item: f.item, month: f.month ?? (f.step ? undefined : "all"), owner: f.owner, q: f.q, status: f.status, step: f.step ? String(f.step) : undefined, ...patch };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return `/app/trackers?${p.toString()}`;
  };

  return (
    <>
      <PageHeader icon={<ListChecks />} title="Trackers"
        description={steps ? "Every client's returns and compliances by period: who is on it, what is due, what is filed. Change the status right in the row; click a client for the other details. The firm's own bills are in Utility bills." : "The utility bills you pay, check or own."}
        actions={f.tab !== "utility" && <DownloadButton href={register ? `/app/trackers/export?${new URLSearchParams({ ...Object.fromEntries(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === "string")), tab: f.tab, reg: register }).toString()}` : qs({}).replace("/app/trackers?", "/app/trackers/export?")}>Export to Excel</DownloadButton>} />
      <TabNav current={f.tab} tabs={tabs.map((t) => ({ key: t.key, label: t.label, href: t.key === "utility" ? billsHref() : `/app/trackers?tab=${t.key}` }))} />
      {!utility && registers.length > 0 && <RegisterChips tab={f.tab} current={register ?? "steps"} steps={stepsTab} />}
      {utility ? <BillsPanel ctx={ctx} sp={sp} /> : register ? <RegisterPanel ctx={ctx} tab={f.tab} reg={register} sp={sp} /> : <Steps />}
    </>
  );

  async function Steps() {
    const [v, owners] = await Promise.all([trackerView(ctx, f, { page: Math.max(1, Number(sp.page) || 1), size: PAGE_SIZE }), trackerOwners(ctx)]);
    const today = isoDateInTz(new Date(), ctx.organization.timezone);
    const thisMonth = today.slice(0, 7);
    const manage = can(ctx, "compliance.manage");
    const filterForm = (
      <form className="flex flex-wrap items-end gap-2" role="search">
        <input type="hidden" name="tab" value={f.tab} />
        {registers.length > 0 && <input type="hidden" name="reg" value="steps" />}
        {f.view && <input type="hidden" name="view" value={f.view} />}
        {f.show && <input type="hidden" name="show" value={f.show} />}
        {f.status && <input type="hidden" name="status" value={f.status} />}
        {f.step && <input type="hidden" name="step" value={f.step} />}
        {v.items.length > 0 && (
          <label className="text-xs text-muted">Return / compliance
            <AutoSubmitSelect name="item" defaultValue={v.item?.itemId ?? ""} className={`${selectCls} block max-w-72`} aria-label="Return / compliance">
              <option value="">All in {v.tab.label}</option>
              {v.workflows.map((w) => {
                const mine = v.items.filter((i) => i.workflowCode === w.code);
                return mine.length ? <optgroup key={w.code} label={w.label}>{mine.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.clients} client{i.clients === 1 ? "" : "s"})</option>)}</optgroup> : null;
              })}
            </AutoSubmitSelect>
          </label>
        )}
        <label className="text-xs text-muted">Due in (month)
          <input type="month" name="month" key={f.month ?? ""} defaultValue={f.month ?? ""} className={`${selectCls} block`} />
        </label>
        <label className="text-xs text-muted">Maker
          <AutoSubmitSelect name="owner" defaultValue={f.owner ?? ""} className={`${selectCls} block`} aria-label="Owner">
            <option value="">Everyone I can see</option>
            {owners.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </AutoSubmitSelect>
        </label>
        <SearchBox key={f.q ?? ""} defaultValue={f.q ?? ""} placeholder="Client, GSTIN or PAN" ariaLabel="Search client, GSTIN or PAN" kinds={["clients"]} className="w-56" />
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Apply</button>
        {f.month !== thisMonth && <Link href={qs({ month: thisMonth })} className="flex h-10 items-center rounded-md border border-line px-3 text-sm hover:bg-subtle">This month</Link>}
        {f.month && <Link href={qs({ month: "all" })} className="flex h-10 items-center rounded-md border border-line px-3 text-sm hover:bg-subtle">All months</Link>}
        {f.step && v.workflow && <Badge tone="info">Waiting at step {f.step}: {v.workflow.stages[f.step - 1]?.name} · <Link href={qs({ step: undefined })} className="underline">show all steps</Link></Badge>}
        {((f.month && f.month !== thisMonth) || f.owner || f.q || f.status || f.workflow || f.item || f.step) && <Link href={`/app/trackers?tab=${f.tab}${registers.length ? "&reg=steps" : ""}`} className="text-xs text-muted hover:text-ink">Clear filters</Link>}
      </form>
    );
    const switcher = v.item && (
      <div className="flex flex-wrap items-center gap-2 text-sm" role="tablist" aria-label="View">
        <Link href={qs({ view: undefined, show: undefined })} role="tab" aria-selected={f.view !== "apply"} className={clsx("rounded-md border px-3 py-1.5", f.view !== "apply" ? "border-brand-700 bg-brand-50 font-medium text-brand-700" : "border-line hover:bg-subtle")}>Status of {v.item.name}</Link>
        <Link href={qs({ view: "apply", status: undefined, step: undefined })} role="tab" aria-selected={f.view === "apply"} className={clsx("rounded-md border px-3 py-1.5", f.view === "apply" ? "border-brand-700 bg-brand-50 font-medium text-brand-700" : "border-line hover:bg-subtle")}>Applicable to which clients? (Yes / No)</Link>
      </div>
    );
    if (v.item && f.view === "apply") {
      const a = await applicabilityView(ctx, v.item.itemId, { q: f.q, show: f.show });
      if (!a) return <EmptyState kind="documents" title="Return not found">Choose another return.</EmptyState>;
      return (
        <div className="space-y-4">
          {filterForm}
          {switcher}
          <div className="grid grid-cols-3 gap-3 md:max-w-xl">
            <Stat label="All clients" value={a.total} href={qs({ show: undefined })} active={!f.show} />
            <Stat label="Applicable (Yes)" value={a.yes} tone="ok" href={qs({ show: "yes" })} active={f.show === "yes"} />
            <Stat label="Not applicable (No)" value={a.no} href={qs({ show: "no" })} active={f.show === "no"} />
          </div>
          <p className="text-sm text-muted">Yes adds <b>{a.rule.name}</b> to the client&apos;s compliances ({a.rule.department}) so its tasks are created and it shows in the tracker; No takes it off and closes its open tasks, with the reason.{a.rule.needsDate && ` This one runs from a date: enter the ${a.rule.dateLabel.toLowerCase()} with Yes.`}{a.capped && " The first 1,000 clients are shown: search to narrow."}</p>
          <ApplicabilityList itemId={a.rule.itemId} rows={a.rows.map((r) => ({ ...r, date: r.date ? formatDate(r.date) : null }))} needsDate={a.rule.needsDate} dateLabel={a.rule.dateLabel} canEdit={manage} />
        </div>
      );
    }
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {TRACKER_STATUS_ORDER.map((s) => (
            <Stat key={s} label={TRACKER_STATUS_LABELS[s]} value={v.counts[s]} tone={v.counts[s] ? STATUS_TONE[s] : "neutral"} hint={s === "done" && v.noNumber ? `${v.noNumber} without the number (ARN / Ack. / Token / SRN)` : undefined} href={qs({ status: f.status === s ? undefined : s })} active={f.status === s} />
          ))}
        </div>
        {filterForm}
        {switcher}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-line bg-paper px-3 py-2 text-sm">
          <span>Showing: <b>{f.month ? `due in ${monthName(f.month)}` : "all months"}</b></span>
          {v.earlier > 0 && <span className="text-warn"><b>{v.earlier}</b> from earlier months {v.earlier === 1 ? "is" : "are"} still open · <Link href={qs({ month: "all", status: undefined })} className="font-medium underline">Show all months</Link></span>}
        </div>
        {f.month && v.rows.length > 0 && <p className="text-sm text-muted">Only returns with a due date in <b className="text-ink">{monthName(f.month)}</b>{periodsText(v.rows.map((r) => r.period)) && <> · period: <b className="text-ink">{periodsText(v.rows.map((r) => r.period))}</b></>}. A monthly return is due in the month after its period.</p>}
        <div className="flex flex-wrap gap-3 text-xs text-muted" aria-label="Key">
          {(["done", "working", "overdue", "todo", "na"] as CellState[]).map((c) => <span key={c} className="inline-flex items-center gap-1"><span className={clsx("grid size-4 place-items-center rounded text-[10px]", CELL_CLS[c])}>{CELL_MARK[c]}</span>{CELL_LABELS[c]}</span>)}
          <span>· Click a step on an open task to tick it done.</span>
        </div>
        {v.missing > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
            <span><b>{v.missing}</b> {v.missing === 1 ? "return has" : "returns have"} no task yet{f.month ? ` (due in ${monthName(f.month)})` : " (due last month or this month)"}: shown as <b>No task yet</b>. Overdue ones are past their due date.</span>
            {manage && <CreateMissing picks={v.rows.flatMap((r) => (r.pick ? [r.pick] : [])).slice(0, 500)} label={`Create ${Math.min(v.missing, 500)} task${v.missing === 1 ? "" : "s"}`} confirm={`Create ${Math.min(v.missing, 500)} task(s) for the client teams now?`} />}
          </div>
        )}
        {v.total === 0 && f.tab === "notices" ? (
          <EmptyState kind="documents" title="No notice recorded yet">Record each GST / Income-tax notice under <Link href="/app/reminders?tab=notices" className="font-medium text-brand-700 underline">Reminders → Notices</Link>: it gets a task with the reply steps and shows here with its client.</EmptyState>
        ) : v.total === 0 && !v.item && (f.tab === "appeals" || f.tab === "refunds") ? (
          <EmptyState kind="documents" title="No client marked yet">Choose the return above (GST appeal, refund …), then <b>Applicable to which clients?</b> — mark the clients with Yes and enter the order date: their tasks are created and they show here.</EmptyState>
        ) : v.total === 0 ? (
          <EmptyState kind="documents" title={v.item ? `No ${v.item.name} for any client${f.month ? ` due in ${monthName(f.month)}` : ""}` : "Nothing to track here yet"}>{v.item ? <>No client has this return, or none falls due in this period. Use <Link href={qs({ view: "apply" })} className="font-medium text-brand-700 underline">Applicable to which clients?</Link> to mark the clients with Yes, or choose another month.</> : "Returns appear here from the compliances ticked for each client — with their task once it is created, and as No task yet before that."}</EmptyState>
        ) : v.groups.every((g) => g.rows.length === 0) ? (
          <EmptyState kind="documents" title="Nothing matches">Try another filter.</EmptyState>
        ) : v.groups.filter((g) => g.rows.length).map((g) => (
          <Card key={g.workflow.code} title={`${v.item ? v.item.name : `${g.workflow.label} — ${g.workflow.usedFor}`} (${g.total})`} padded={false}>
            <Table minWidth={1140 + g.workflow.stages.length * 34}>
              <thead>
                <tr>
                  <Th>Client</Th><Th>Login &amp; password</Th><Th>Coordinator</Th><Th>Return</Th><Th>Period</Th>
                  {g.workflow.stages.map((s, i) => <Th key={i} className="px-0.5 text-center"><span title={`${i + 1}. ${s.name} (${s.doneBy})`} className="cursor-help">{i + 1}</span></Th>)}
                  <Th>Status</Th><Th>Filed on / ARN</Th><Th>Maker</Th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r) => (
                  <tr key={r.key}>
                    <Td>
                      {r.taskId ? <Link href={`/app/tasks/${r.taskId}`} className="font-medium text-ink hover:underline">{r.client}</Link>
                        : r.clientId ? <Link href={`/app/clients/${r.clientId}`} className="font-medium text-ink hover:underline">{r.client}</Link> : <span className="font-medium">{r.client}</span>}
                      <div className="max-w-56 truncate text-xs text-muted" title={r.title}>{r.gstin ?? r.title}</div>
                    </Td>
                    <Td className="text-xs">{r.login && r.clientId ? <LoginCell clientId={r.clientId} client={r.client} portal={r.login.portal} label={PORTAL_LABELS[r.login.portal]} loginId={r.login.loginId} hasPassword={r.login.hasPassword} status={r.login.status} reveal={!!r.reveal} /> : "—"}</Td>
                    <Td className="text-xs">{!r.clientId ? "—" : r.coordinator ?? <span className="font-medium text-danger">Not allocated</span>}</Td>
                    <Td className="max-w-44 text-xs">{r.returnName ?? r.title}</Td>
                    <Td className="whitespace-nowrap text-xs">{r.period ?? "—"}{r.due && <div className="text-muted">due {formatDate(r.due)}</div>}</Td>
                    {r.cells.map((c, i) => (
                      <Td key={i} className="px-0.5 text-center">
                        <StepCell taskId={r.taskId} n={i + 1} name={g.workflow.stages[i].name} state={c} label={CELL_LABELS[c]} cls={CELL_CLS[c]} mark={CELL_MARK[c]} last={i + 1 === r.stageNo} tickable={r.open} needs={r.needs} filedAt={r.filedAt} />
                      </Td>
                    ))}
                    <Td className="text-xs"><Badge tone={r.status === "done" && r.needs ? "warn" : STATUS_TONE[r.status]}>{r.status === "done" && r.needs ? "Filed – number pending" : r.pick && r.status === "not_started" ? "No task yet" : TRACKER_STATUS_LABELS[r.status]}</Badge><div className="mt-1 max-w-52 truncate text-muted" title={r.stepLabel}>{r.pick && r.taskDate && r.status === "not_started" ? `Task on ${formatDate(r.taskDate)}` : r.stepLabel}</div>
                      {r.pick && manage && <div className="mt-1 flex gap-1 whitespace-nowrap"><CreateMissing picks={[r.pick]} label="Create task" /><NotApplicable itemId={r.pick.itemId} clientId={r.pick.clientId} /></div>}</Td>
                    <Td className="whitespace-nowrap text-xs"><FiledCell taskId={r.canReference ? r.taskId : null} client={r.client} filedOn={r.filedOn ? isoDateInTz(r.filedOn, ctx.organization.timezone) : null} filedText={r.filedOn ? formatDate(r.filedOn) : "—"} evidence={r.evidence} today={today} refLabel={r.refLabel ?? "Reference"} /></Td>
                    <Td className="text-xs">{r.maker ?? "—"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        ))}
        <Pagination page={v.page} pageSize={PAGE_SIZE} total={v.matching} hrefFor={(p) => qs({ page: String(p) })} />
      </div>
    );
  }
}
