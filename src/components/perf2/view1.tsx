import { Suspense } from "react";
import type { Scope } from "@/lib/perf/compute";
import { CHARTS2, KPIS2, sparkOf, type Chart2Id, type Kpi2Id } from "@/lib/perf/compute2";
import { STATUS_COLORS, type Kpi, type Status } from "@/lib/perf/types";
import { VIEW1_DIMS, VIEW1_PALETTES, countStatuses, focusAreas, insightOf, sectionStatus, tint, type DimDef, type DimNo, type Palette } from "@/lib/perf/view1";
import { ChartSkeleton, KpiSkeleton } from "@/components/perf/cards";
import { ChartCard2, Chip2, KpiCard2, Sparkline } from "./cards";
import { PageNav } from "./controls";

// View 1 of the dashboard (/new/dashboard, client wireframe "Dashboard by Dimension v2", 17 Dec 2026):
// page 1 = Resource Utilisation, Employee Productivity, Client & Engagement Productivity;
// page 2 = Operational Efficiency and the Critical Focus Areas & Action Plan. Every card streams in on its own.

const TALL: Chart2Id[] = ["weekheat", "scorecard", "top10clients", "unallocated", "missingcal"];
/**
 * The grid of each section and the cards that take more than one cell (17 Dec 2026). Charts with a row per
 * employee share a row of the grid or stand two rows high beside the smaller charts; the charts fill their cards.
 */
const GRID: Record<DimNo, string> = {
  1: "md:grid-cols-2 xl:grid-cols-6 2xl:grid-cols-5",
  2: "group/dim md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1.35fr] 2xl:grid-cols-4",
  3: "md:grid-cols-2 xl:grid-cols-3",
  4: "md:grid-cols-2 xl:grid-cols-4",
};
const CELL: Partial<Record<Chart2Id, string>> = {
  gauge: "md:col-span-2 2xl:col-span-1",
  hours: "xl:col-span-2 2xl:col-span-1",
  workload: "xl:col-span-2 2xl:col-span-1",
  weekheat: "xl:col-span-3 2xl:col-span-1",
  utillimits: "xl:col-span-3 2xl:col-span-1",
  scorecard: "md:col-span-2 xl:col-span-1 xl:row-span-2",
  // A week or a month has a row per employee in the tasks chart: it then stands two rows high, and the trend takes a full row.
  tasks: "xl:has-[[data-tall]]:row-span-2",
  ontimetrend: "xl:col-span-2 xl:group-has-[[data-cell=tasks]_[data-tall]]/dim:col-span-4",
  ageing: "xl:group-has-[[data-cell=tasks]_[data-tall]]/dim:col-span-2",
  missingcal: "md:col-span-2 xl:col-span-1 xl:row-span-2",
  latetrend: "md:col-span-2",
};

async function attempt<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    console.error(`view1 ${what} failed`, e instanceof Error ? e.message : e);
    return null;
  }
}
const kpisOf = async (scope: Scope, ids: Kpi2Id[]) => {
  const list = await Promise.all(ids.map((id) => attempt(`KPI ${id}`, () => KPIS2[id](scope))));
  return Object.fromEntries(ids.map((id, i) => [id, list[i]]).filter(([, k]) => !!k)) as Partial<Record<Kpi2Id, Kpi>>;
};

export function View1Page({ scope, page, print }: { scope: Scope; page: 1 | 2; print: boolean }) {
  const state = { period: scope.period.key, from: scope.period.cur.from, to: scope.period.cur.to, f: scope.f ?? {}, page, view: 1 as const };
  return (
    <div className="space-y-4">
      {!print && <div className="flex justify-end"><PageNav state={state} /></div>}
      {VIEW1_DIMS.filter((d) => d.page === page).map((d) => <DimSection key={d.no} scope={scope} dim={d} print={print} />)}
      {page === 2 && <FocusSection scope={scope} />}
    </div>
  );
}

function DimSection({ scope, dim, print }: { scope: Scope; dim: DimDef; print: boolean }) {
  const pal = VIEW1_PALETTES[dim.no];
  const k = scope.rid;
  const kpiCols = print ? "grid-cols-7" : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-7";
  return (
    <section aria-label={dim.title} data-dimension={dim.no} className="space-y-2.5">
      <Suspense key={`${k}-head${dim.no}`} fallback={<HeadFrame dim={dim} pal={pal} />}>
        <SectionHead scope={scope} dim={dim} pal={pal} />
      </Suspense>
      <div className={`grid gap-2.5 ${kpiCols}`}>
        {dim.kpis.map((id) => <Suspense key={`${k}-${id}`} fallback={<KpiSkeleton />}><KpiSlot scope={scope} id={id} print={print} /></Suspense>)}
        {dim.summary && (
          <div className={dim.summary === "wide" ? `col-span-2 sm:col-span-3 ${dim.no === 1 ? "lg:col-span-4" : "lg:col-span-1"} 2xl:col-span-3` : "col-span-1"}>
            <Suspense key={`${k}-sum${dim.no}`} fallback={<KpiSkeleton />}><SummaryCard scope={scope} dim={dim} pal={pal} /></Suspense>
          </div>
        )}
      </div>
      <div className={`grid grid-flow-row-dense grid-cols-1 gap-2.5 ${GRID[dim.no]}`}>
        {dim.charts.map((id) => (
          <div key={id} data-cell={id} className={`min-w-0 ${CELL[id] ?? ""}`}>
            <Suspense key={`${k}-${id}`} fallback={<ChartSkeleton tall={TALL.includes(id)} />}><ChartSlot scope={scope} id={id} pal={pal} print={print} /></Suspense>
          </div>
        ))}
      </div>
    </section>
  );
}

function HeadFrame({ dim, pal, insight, status }: { dim: DimDef; pal: Palette; insight?: string; status?: Status }) {
  return (
    <div className="relative flex flex-wrap items-center justify-between gap-x-6 gap-y-2 overflow-hidden rounded-[8px] py-2.5 pr-4 pl-5" style={{ background: pal.band }} data-section-head={dim.no}>
      <span className="absolute inset-y-0 left-0 w-[5px]" style={{ background: pal.main }} aria-hidden />
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-[30px] shrink-0 items-center justify-center rounded-full text-[14px] font-bold text-white" style={{ background: pal.main }}>{dim.no}</span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h2 className="text-[17px] leading-tight font-bold" style={{ color: pal.main }}>{dim.title}</h2>
            <span className="text-[11.5px] text-[#4b5563]">{dim.question}</span>
          </div>
          <p className="mt-0.5 text-[11.5px] text-[#1f2937]" data-insight>
            <strong className="text-[#5b3fc4]">Key insight:</strong>{" "}
            {insight ?? <span className="inline-block h-[10px] w-[280px] animate-pulse rounded bg-white/70 align-middle" data-skeleton />}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 text-[11px] text-[#4b5563]">
        Section status {status ? <Chip2 status={status} /> : <span className="inline-block h-[16px] w-[44px] animate-pulse rounded bg-white/70" data-skeleton />}
      </div>
    </div>
  );
}

async function SectionHead({ scope, dim, pal }: { scope: Scope; dim: DimDef; pal: Palette }) {
  const k = await kpisOf(scope, dim.kpis);
  const st = sectionStatus(Object.values(k));
  return <HeadFrame dim={dim} pal={pal} insight={insightOf(dim.no, k, st, scope.period.prevShort)} status={st} />;
}

async function SummaryCard({ scope, dim, pal }: { scope: Scope; dim: DimDef; pal: Palette }) {
  const c = countStatuses(Object.values(await kpisOf(scope, dim.kpis)));
  const items: Status[] = ["GOOD", "WATCH", "BAD", "TREND"];
  return (
    <div className="relative h-full overflow-hidden rounded-[8px] border border-[#e3e7ef] bg-white py-2 pr-3 pl-4" data-status-summary={dim.no}>
      <span className="absolute inset-y-0 left-0 w-[4px]" style={{ background: pal.main }} aria-hidden />
      <div className="text-[11.5px] text-[#4b5563]">Status summary</div>
      {dim.summary === "wide" ? (
        <div className="mt-1 grid grid-cols-4 gap-2">
          {items.map((s) => (
            <div key={s}>
              <div className="flex items-baseline gap-1.5">
                <span className="text-[26px] leading-none font-bold tabular-nums" style={{ color: STATUS_COLORS[s].fg }}>{c[s]}</span>
                <span className="text-[10px] font-bold" style={{ color: STATUS_COLORS[s].fg }}>{s}</span>
              </div>
              <div className="text-[9.5px] text-[#6b7280]">KPIs</div>
            </div>
          ))}
        </div>
      ) : (
        <ul className="mt-1 space-y-0.5 text-[11.5px] font-bold">
          {items.map((s) => <li key={s} className="flex items-center gap-1.5" style={{ color: STATUS_COLORS[s].fg }}><span className="size-[7px] rounded-full" style={{ background: STATUS_COLORS[s].fg }} />{c[s]} {s}</li>)}
        </ul>
      )}
    </div>
  );
}

async function KpiSlot({ scope, id, print }: { scope: Scope; id: Kpi2Id; print: boolean }) {
  const kpi = await attempt(`KPI ${id}`, () => KPIS2[id](scope));
  if (!kpi) return <WidgetError what="This figure" />;
  return <KpiCard2 kpi={kpi} print={print} spark={<Suspense fallback={<span data-skeleton className="inline-block h-[24px] w-[64px] animate-pulse rounded bg-[#eef1f6]" />}><Spark scope={scope} id={id} status={kpi.status} /></Suspense>} />;
}
async function Spark({ scope, id, status }: { scope: Scope; id: Kpi2Id; status: Status }) {
  const values = await attempt(`spark ${id}`, () => sparkOf(scope, id));
  return <Sparkline values={values ?? []} status={status} />;
}
async function ChartSlot({ scope, id, pal, print }: { scope: Scope; id: Chart2Id; pal: Palette; print: boolean }) {
  const w = await attempt(`chart ${id}`, () => CHARTS2[id](scope));
  const tall = TALL.includes(id);
  return w ? <ChartCard2 w={tint(w, id, pal)} print={print} accent={pal.main} /> : <WidgetError what="This chart" tall={tall} />;
}
function WidgetError({ what, tall = false }: { what: string; tall?: boolean }) {
  return <div className={`flex items-center justify-center rounded-[8px] border border-dashed border-[#e3a09a] bg-[#fff7f6] p-3 text-center text-[11.5px] text-[#b42318] ${tall ? "min-h-[262px]" : "min-h-[88px]"}`}>{what} could not be calculated. Refresh to try again.</div>;
}

// ---------------------------------------------------------------- Critical Focus Areas & Action Plan

function FocusSection({ scope }: { scope: Scope }) {
  return (
    <section aria-label="Critical Focus Areas and Action Plan" className="space-y-2" data-focus>
      <div className="relative flex flex-wrap items-baseline gap-x-4 overflow-hidden rounded-[8px] bg-[#fde8e8] py-2.5 pr-4 pl-5">
        <span className="absolute inset-y-0 left-0 w-[5px] bg-[#d92d20]" aria-hidden />
        <h2 className="text-[17px] font-bold text-[#d92d20]">Critical Focus Areas &amp; Action Plan</h2>
        <span className="text-[11.5px] text-[#4b5563]">For you&nbsp; | &nbsp;most urgent first</span>
      </div>
      <Suspense key={`${scope.rid}-focus`} fallback={<div data-skeleton className="h-[200px] animate-pulse rounded-[8px] bg-white" />}>
        <FocusTable scope={scope} />
      </Suspense>
    </section>
  );
}

async function FocusTable({ scope }: { scope: Scope }) {
  const k = await kpisOf(scope, VIEW1_DIMS.flatMap((d) => d.kpis));
  const rows = focusAreas(k);
  return (
    <div className="overflow-x-auto rounded-[8px] border border-[#e3e7ef] bg-white">
      <table className="w-full min-w-[760px] text-left text-[12.5px]">
        <thead className="bg-[#1b2048] text-[11.5px] text-white">
          <tr>
            <th className="w-[44px] px-3 py-2 font-bold">#</th>
            <th className="px-3 py-2 font-bold">Critical Focus Area</th>
            <th className="px-3 py-2 font-bold">Action Plan</th>
            <th className="w-[150px] px-3 py-2 font-bold">Owner</th>
            <th className="w-[120px] px-3 py-2 font-bold">Due</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={5} className="px-3 py-4 text-center text-[#1e7b4f]">Nothing is in BAD or WATCH for this period: no urgent action.</td></tr>}
          {rows.map((r, i) => (
            <tr key={r.area} className="border-t border-[#eef0f4] even:bg-[#f7f8fb]" data-focus-row>
              <td className="px-3 py-2"><span className="flex size-[22px] items-center justify-center rounded-full text-[11px] font-bold text-white" style={{ background: r.status === "BAD" ? "#c62828" : "#d98a00" }}>{i + 1}</span></td>
              <td className="px-3 py-2"><strong className="text-[#111827]">{r.area}</strong> <span className="ml-1 text-[11.5px] text-[#6b7280]">{r.detail}</span></td>
              <td className="px-3 py-2 text-[#1f2937]">{r.action}</td>
              <td className="px-3 py-2 font-bold text-[#6d3fd6]">{r.owner}</td>
              <td className="px-3 py-2 font-bold text-[#111827]">{r.due}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
