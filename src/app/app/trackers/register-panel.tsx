import clsx from "clsx";
import Link from "next/link";
import { AutoSubmitSelect } from "@/components/auto-submit";
import { SearchBox } from "@/components/suggest-input";
import { Badge, Card, EmptyState, LinkButton, Notice, Pagination, Stat, Table, Td, Th } from "@/components/ui";
import { formatDate, toIsoDate } from "@/lib/dates";
import { daysText, daysTone, ENTRY_STATUSES, filedStage, referenceLabel, GST_RETURNS, PORTAL_LABELS, registersOfTab, statusOf, type RegisterDef } from "@/lib/domain/tracker-registers";
import { hrefOfTarget, registerView, type RegFilters, type RegRow } from "@/lib/services/tracker-registers";
import type { AppContext } from "@/lib/session";
import { can } from "@/lib/permissions";
import { StepCell } from "./cells";
import { LoginCell, StatusCell } from "./register-cells";

const selectCls = "h-10 rounded-md border border-line bg-surface px-2 text-sm";
const PAGE_SIZE = 50;
type SP = Record<string, string | string[] | undefined>;

export function parseRegFilters(reg: string, sp: SP): RegFilters {
  const s = (k: string, max = 80) => (typeof sp[k] === "string" && sp[k] ? (sp[k] as string).trim().slice(0, max) : undefined);
  return { reg, ret: s("ret", 10), period: s("period", 10), lead: s("lead", 36), coord: s("coord", 36), status: s("st", 24), state: s("state"), overdue: s("overdue") === "1", q: s("q") };
}
export function regQuery(tab: string, f: RegFilters, patch: Partial<Record<string, string | undefined>> = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ tab, reg: f.reg, ret: f.ret, period: f.period, lead: f.lead, coord: f.coord, st: f.status, state: f.state, overdue: f.overdue ? "1" : undefined, q: f.q, ...patch })) if (v) p.set(k, v);
  return p.toString();
}
export const statusOptions = (reg: RegisterDef) => Object.entries(reg.statuses ?? ENTRY_STATUSES).filter(([, x]) => !("auto" in x && x.auto)).map(([value, x]) => ({ value, label: x.label, tone: x.tone }));

/** The registers of a tab (GST returns, refund, LUT …) and the older step-by-step view of its tasks. */
export function RegisterChips({ tab, current, steps }: { tab: string; current: string; steps: boolean }) {
  const list = registersOfTab(tab);
  if (list.length + (steps ? 1 : 0) < 2) return null;
  const chip = (key: string, label: string) => (
    <Link key={key} href={`/app/trackers?tab=${tab}&reg=${key}`} aria-current={current === key ? "page" : undefined}
      className={clsx("rounded-full border px-3 py-1 text-sm whitespace-nowrap", current === key ? "border-ink bg-ink font-medium text-paper" : "border-line bg-surface hover:bg-subtle")}>{label}</Link>
  );
  return <nav aria-label="Tracker" className="mb-4 flex flex-wrap gap-2">{list.map((r) => chip(r.key, r.label))}{steps && chip("steps", "Work steps")}</nav>;
}

export async function RegisterPanel({ ctx, tab, reg, sp }: { ctx: AppContext; tab: string; reg: string; sp: SP }) {
  const f = parseRegFilters(reg, sp);
  const v = await registerView(ctx, f);
  const r = v.reg, today = toIsoDate(v.today);
  const href = (patch: Partial<Record<string, string | undefined>>) => `/app/trackers?${regQuery(tab, f, patch)}`;
  const options = statusOptions(r), extra = v.ret === "GSTR-3B" ? ["GSTR-1 of the period"] : r.columns;
  const stages = r.key === "audit" ? v.rows.find((x) => x.stages.length)?.stages ?? [] : [];
  const askFiled = r.source === "entries" ? ["FILED", "FILED_NIL"] : [], askReason = r.source === "entries" ? ["HOLD", "PENDING_PREV", "NA"] : [];
  const s = v.summary, entries = r.source === "entries";
  const periodCol = r.key === "gst" || r.key === "itr" || r.key === "tdsret" || r.key === "lut" || r.key === "roc" || r.key === "trust" || r.key === "audit";
  const dueCol = entries || r.key !== "itdemand" && r.key !== "tdsdemand";
  const refCol = !!r.refLabel;
  const pages = Math.max(1, Math.ceil(v.rows.length / PAGE_SIZE)), page = Math.min(pages, Math.max(1, Number(sp.page) || 1)), first = (page - 1) * PAGE_SIZE;
  const active = !!(f.lead || f.coord || f.status || f.state || f.overdue || f.q);
  // A register with many columns of its own shows the due date and status first, so they are seen without scrolling.
  const searchHint = r.idLabel === "PAN" ? "Client or PAN" : `Client, ${r.idLabel} or PAN`;
  const wide = extra.length + stages.length > 3;
  const detailHead = <>{extra.map((c) => <Th key={c}>{c}</Th>)}{stages.map((x) => <Th key={x.n} className="px-0.5 text-center"><span title={`${x.n}. ${x.name}`} className="cursor-help">{x.n}</span></Th>)}</>;
  const detailCells = (x: RegRow) => <>
    {extra.map((c, k) => { const cell = x.cells[k]; return <Td key={c} className="max-w-44 text-xs"><span className={clsx(cell?.tone && CELL_TONE[cell.tone])}>{cell?.text ?? "—"}</span>{cell?.sub && <div className="text-muted">{cell.sub}</div>}</Td>; })}
    {stages.length > 0 && stages.map((_, k) => { const g = x.stages[k]; return <Td key={k} className="px-0.5 text-center"><StepCell taskId={x.taskId} n={k + 1} name={`${g?.name ?? ""}${g?.on ? ` (${g.on}${g.by ? `, ${g.by}` : ""})` : ""}`} state={g?.done ? "done" : "todo"} label={g?.done ? "Done" : "Not done"} cls={g?.done ? "bg-ok/80 text-white" : "bg-subtle text-muted"} mark={g?.done ? "✓" : ""} last={k + 1 === x.stageNo} tickable={x.taskOpen} needs={x.reference ? null : referenceLabel(x.code)} filedAt={r.key === "audit" ? filedStage("WF_TAXAUDIT") : null} /></Td>; })}
  </>;
  return (
    <div className="space-y-4">
      {r.key === "gst" && (
        <nav aria-label="GST return" className="flex flex-wrap gap-1.5">
          {GST_RETURNS.map((g) => <Link key={g.key} href={href({ ret: g.key, period: undefined, st: undefined })} aria-current={v.ret === g.key ? "page" : undefined} className={clsx("rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap", v.ret === g.key ? "border-brand-700 bg-brand-50 text-brand-700" : "border-line bg-surface hover:bg-subtle")}>{g.key}</Link>)}
        </nav>
      )}
      <div className={clsx("grid grid-cols-2 gap-3", entries ? "md:grid-cols-3 xl:grid-cols-6" : "md:grid-cols-5")}>
        <Stat label="Total" value={s.total} href={href({ st: undefined, overdue: undefined })} active={!f.status} />
        <Stat label={entries ? "Filed" : r.source === "records" ? "Closed" : r.key === "einvoice" ? "Checked" : r.key === "iec" ? "Active" : "OK"} value={s.done} tone="ok" href={href({ st: f.status === "done" ? undefined : "done" })} active={f.status === "done"} />
        {entries && <Stat label="Filed – number pending" value={s.noNumber} hint={s.noNumber ? `Enter the ${r.refLabel}` : undefined} tone={s.noNumber ? "warn" : "neutral"} href={href({ st: f.status === "FILED_PENDING" ? undefined : "FILED_PENDING" })} active={f.status === "FILED_PENDING"} />}
        <Stat label="Pending" value={s.pending} tone={s.pending ? "info" : "neutral"} href={href({ st: f.status === "pending" ? undefined : "pending" })} active={f.status === "pending"} />
        <Stat label="Overdue" value={s.overdue} tone={s.overdue ? "danger" : "neutral"} href={href({ st: f.status === "overdue" ? undefined : "overdue" })} active={f.status === "overdue"} />
        <Stat label="On hold" value={s.hold} tone={s.hold ? "warn" : "neutral"} href={href({ st: f.status === "hold" ? undefined : "hold" })} active={f.status === "hold"} />
      </div>
      <form className="flex flex-wrap items-end gap-2" role="search">
        <input type="hidden" name="tab" value={tab} /><input type="hidden" name="reg" value={r.key} />
        {v.ret && <input type="hidden" name="ret" value={v.ret} />}
        {v.period.kind === "month" && <label className="text-xs text-muted">{r.periodLabel}<input type="month" name="period" defaultValue={v.period.value} className={`${selectCls} block`} /></label>}
        {(v.period.kind === "year" || v.period.kind === "quarter") && (
          <label className="text-xs text-muted">{r.key === "gst" ? "Due in year" : r.periodLabel}<AutoSubmitSelect name="period" key={v.period.value} defaultValue={v.period.value} className={`${selectCls} block`}>{v.period.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</AutoSubmitSelect></label>
        )}
        <label className="text-xs text-muted">Team lead<AutoSubmitSelect name="lead" defaultValue={f.lead ?? ""} className={`${selectCls} block max-w-44`}><option value="">All</option>{v.people.leads.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}{v.people.noLead && <option value="none">Not allocated</option>}</AutoSubmitSelect></label>
        <label className="text-xs text-muted">Coordinator<AutoSubmitSelect name="coord" defaultValue={f.coord ?? ""} className={`${selectCls} block max-w-44`}><option value="">All</option>{v.people.coordinators.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}{v.people.noCoordinator && <option value="none">Not allocated</option>}</AutoSubmitSelect></label>
        <label className="text-xs text-muted">Status<AutoSubmitSelect name="st" key={f.status ?? ""} defaultValue={f.status ?? ""} className={`${selectCls} block max-w-52`}><option value="">All</option><option value="pending">All pending</option><option value="done">All {entries ? "filed" : "done"}</option>{Object.entries(r.statuses ?? ENTRY_STATUSES).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}</AutoSubmitSelect></label>
        {v.people.states.length > 1 && <label className="text-xs text-muted">State<AutoSubmitSelect name="state" defaultValue={f.state ?? ""} className={`${selectCls} block max-w-40`}><option value="">All</option>{v.people.states.map((x) => <option key={x}>{x}</option>)}</AutoSubmitSelect></label>}
        <SearchBox key={f.q ?? ""} defaultValue={f.q ?? ""} placeholder={searchHint} ariaLabel={`Search ${searchHint.toLowerCase()}`} kinds={["clients"]} className="w-56" />
        <label className="flex h-10 items-center gap-1.5 text-sm"><input type="checkbox" name="overdue" value="1" defaultChecked={f.overdue} className="size-4 accent-ink" />Overdue only</label>
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Apply</button>
        {active && <Link href={`/app/trackers?${regQuery(tab, { reg: r.key, ret: v.ret ?? undefined, period: f.period })}`} className="text-xs text-muted hover:text-ink">Clear filters</Link>}
        {r.source === "records" && !ctx.viewOnly && <span className="ml-auto"><LinkButton href={`/app/trackers/row?new=${r.key}`}>+ {r.addLabel}</LinkButton></span>}
      </form>

      {v.leads.length > 0 && (
        <details className="rounded-lg border border-line bg-surface" open={v.leads.length <= 6}>
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Team-lead-wise summary</summary>
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full min-w-[520px] text-sm">
              <thead className="bg-paper text-left text-xs text-muted"><tr>{["Team lead", "Total", entries ? "Filed" : "Done", ...(entries ? ["Number pending"] : []), "Pending", "Overdue", "On hold"].map((h, i) => <th key={h} className={clsx("px-3 py-1.5 font-medium", i && "text-right")}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-line">
                {v.leads.map((l) => (
                  <tr key={l.id}>
                    <td className="px-3 py-1.5"><Link href={href({ lead: f.lead === l.id ? undefined : l.id })} className={clsx("hover:underline", l.id === "none" ? "font-medium text-danger" : "text-brand-700", f.lead === l.id && "font-semibold")}>{l.name}</Link></td>
                    {[l.total, l.done, ...(entries ? [l.noNumber] : []), l.pending, l.overdue, l.hold].map((n, i) => <td key={i} className={clsx("px-3 py-1.5 text-right tabular-nums", i === (entries ? 4 : 3) && n > 0 && "font-semibold text-danger")}>{n}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {v.undated.length > 0 && <Notice tone="warn">Ticked for clients but not shown yet, because their date is missing: {v.undated.map((u, i) => <span key={u.itemId}>{i > 0 && ", "}<Link href={`/app/trackers?tab=${tab}&reg=steps&item=${u.itemId}&view=apply&show=yes`} className="font-medium underline">{u.name} ({u.n})</Link></span>)}. Enter the date there.</Notice>}
      {r.key === "trust" && <TrustNote />}

      {v.rows.length === 0 ? (
        <EmptyState kind="documents" title={s.total ? "Nothing matches" : r.source === "records" ? `No ${r.label.toLowerCase()} recorded yet` : "No client here for this period"}>
          {s.total ? "Try another filter." : r.source === "records" ? <>Add the first one with <b>{r.addLabel}</b>.</> : <>A client appears here only when this work is ticked in its profile (Client → Registration details → Departments &amp; compliances){can(ctx, "tasks.use") && v.items.length > 0 && <>, or from <Link href={`/app/trackers?tab=${registersOfTab(tab)[0] ? tab : "others"}&reg=steps&item=${v.items[0].id}&view=apply`} className="font-medium text-brand-700 underline">Applicable to which clients?</Link></>}.</>}
        </EmptyState>
      ) : (
        <Card title={`${v.ret ?? r.label} (${v.rows.length}${v.rows.length !== s.total ? ` of ${s.total}` : ""})`} padded={false}>
          <Table minWidth={1180 + extra.length * 112 + stages.length * 34}>
            <thead>
              <tr>
                <Th>S.No</Th><Th className="left-0 z-10 bg-paper">Client</Th><Th>{PORTAL_LABELS[r.portal]} login &amp; password</Th><Th>Coordinator</Th>
                {periodCol && <Th>Period</Th>}
                {!wide && detailHead}
                {dueCol && <Th>{r.key === "refund" ? "Next deadline" : "Internal due / due date"}</Th>}{dueCol && <Th>Days left</Th>}
                <Th>Status</Th>{entries && <Th>Reason (hold / pending)</Th>}{refCol && <Th>{r.source === "records" && r.key !== "refund" ? "Paid on / challan" : `Filed on / ${r.refLabel}`}</Th>}{wide && detailHead}<Th>Remark</Th>
              </tr>
            </thead>
            <tbody>
              {v.rows.slice(first, first + PAGE_SIZE).map((x, i) => (
                <tr key={x.key}>
                  <Td className="text-xs text-muted tabular-nums">{first + i + 1}</Td>
                  <Td className="sticky left-0 z-[1] max-w-52 min-w-44 bg-surface">
                    <Link href={hrefOfTarget(x.target)} className="font-medium text-ink hover:underline">{x.client}</Link>
                    <div className="font-mono text-[11px] text-muted">{x.idNo ?? `No ${r.idLabel}`}</div>
                    {x.alerts.map((a) => <div key={a.text} className={clsx("mt-0.5 text-[11px] font-medium", a.tone === "danger" ? "text-danger" : "text-warn")}>{a.text}</div>)}
                  </Td>
                  <Td className="text-xs"><LoginCell clientId={x.clientId} client={x.client} portal={r.portal} label={PORTAL_LABELS[r.portal]} loginId={x.login?.loginId ?? null} hasPassword={!!x.login?.hasPassword} status={x.login?.status ?? null} reveal={x.reveal} /></Td>
                  <Td className="text-xs">{x.coordinator?.name ?? <span className="font-medium text-danger">Not allocated</span>}</Td>
                  {periodCol && <Td className="text-xs whitespace-nowrap">{x.period}{x.periodicity && <div className="text-muted">{x.periodicity}</div>}</Td>}
                  {!wide && detailCells(x)}
                  {dueCol && <Td className="text-xs whitespace-nowrap">{x.internalDue && <div className="text-muted">{formatDate(x.internalDue)}</div>}{x.due ? formatDate(x.due) : "—"}</Td>}
                  {dueCol && <Td className="text-xs whitespace-nowrap">{x.late > 0 ? <Badge tone="warn">Filed {x.late} day{x.late === 1 ? "" : "s"} late</Badge> : x.daysLeft === null ? "—" : <Badge tone={daysTone(x.daysLeft)}>{daysText(x.daysLeft)}</Badge>}</Td>}
                  <Td className="text-xs">
                    {options.length ? <StatusCell target={x.target} client={x.client} status={x.status} options={options} reason={x.reason} reference={x.reference} filedOn={x.filedOn ? toIsoDate(x.filedOn) : null} refLabel={(entries && referenceLabel(x.code)) || r.refLabel} current={{ value: x.status, ...statusOf(r, x.status) }} today={today} askFiled={askFiled} askReason={askReason} /> : <Badge tone={statusOf(r, x.status).tone}>{statusOf(r, x.status).label}</Badge>}
                    {x.stage && <div className="mt-0.5 max-w-48 truncate text-[11px] text-muted" title={x.stage}>{x.stage}</div>}
                  </Td>
                  {entries && <Td className="max-w-44 text-xs">{x.reason ?? "—"}</Td>}
                  {refCol && <Td className="text-xs whitespace-nowrap">{x.filedOn ? formatDate(x.filedOn) : "—"}{x.reference && <div className="max-w-40 truncate font-mono text-[11px] text-muted" title={x.reference}>{x.reference}</div>}</Td>}
                  {wide && detailCells(x)}
                  <Td className="max-w-48 text-xs">{x.remark ? <span className="line-clamp-2" title={x.remark}>{x.remark}</span> : "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="px-3 pb-3"><Pagination page={page} pageSize={PAGE_SIZE} total={v.rows.length} hrefFor={(p) => href({ page: String(p) })} /></div>
        </Card>
      )}
      <p className="text-xs text-muted">Click a client to open its line: the other details, documents, fee and next action are there. The coordinator comes from Team allocation; passwords are never in the Excel export.</p>
    </div>
  );
}
const CELL_TONE = { ok: "font-medium text-ok", info: "font-medium text-info", warn: "font-medium text-warn", danger: "font-medium text-danger", neutral: "" } as const;
const TrustNote = () => <p className="text-sm text-muted">The 12AB and 80G registrations of a trust, with their renewal dates, are on its line (click the trust).</p>;

/** The Excel export of a register: the same rows and columns, without logins and passwords. */
export function registerSheet(v: Awaited<ReturnType<typeof registerView>>) {
  const r = v.reg, extra = v.ret === "GSTR-3B" ? ["GSTR-1 of the period"] : r.columns, audit = r.key === "audit";
  const names = audit ? v.rows.find((x) => x.stages.length)?.stages.map((s) => s.name) ?? [] : [];
  return [
    ["S.No", "Client", r.idLabel, "State", "Registration type", "Return", "Period", "Periodicity", "Team lead", "Coordinator", "Checker", ...extra, ...names, "Internal due date", "Due date", "Days left / overdue", "Status", "Current stage", "Hold / pending reason", r.refLabel ? "Filed on" : "Date", r.refLabel || "Reference", "Late by (days)", "Remark"],
    ...v.rows.map((x: RegRow, i) => [i + 1, x.client, x.idNo ?? "", x.state ?? "", x.regType ?? "", x.returnName, x.period, x.periodicity ?? "", x.lead?.name ?? "", x.coordinator?.name ?? "Not allocated", x.checker?.name ?? "", ...extra.map((_, k) => [x.cells[k]?.text, x.cells[k]?.sub].filter(Boolean).join(" · ")), ...names.map((_, k) => (x.stages[k]?.done ? x.stages[k].on ?? "Done" : "")), x.internalDue, x.due, x.daysLeft ?? "", statusOf(r, x.status).label, x.stage ?? "", x.reason ?? "", x.filedOn, x.reference ?? "", x.late || "", x.remark ?? ""]),
  ];
}
