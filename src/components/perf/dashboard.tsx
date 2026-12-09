import { Suspense, type ReactNode } from "react";
import { Noto_Sans } from "next/font/google";
import { CHART_FNS, KPI_FNS, LAYOUT, dimStatus, type ChartId, type KpiId, type Scope } from "@/lib/perf/compute";
import { perfReportFor, type PerfReport } from "@/lib/perf/report";
import { DIMENSIONS, dayMonth, longDay, periodQuery, type DimKey } from "@/lib/perf/period";
import { DIM_COLORS, type Status } from "@/lib/perf/types";
import { ChartCard, ChartSkeleton, Chip, ChipSkeleton, KpiCard, KpiSkeleton } from "./cards";
import { FilterBar, HeaderActions } from "./controls";

// The Daily Performance Report (client wireframe "SS Dimri Daily Report Wireframe Sample", 9 Dec 2026).
// Every KPI card, chart, dimension status and the AI panel is its own Suspense slot: each one is
// computed on the server and streamed in as soon as it is ready, with a skeleton until then.

const noto = Noto_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap" });

type Props = { scope: Scope; dim: DimKey; userName?: string; print?: boolean; generatedAt: Date };

const firmTitle = (firm: string) => (/dimri/i.test(firm) ? "SS Dimri Office ERP" : `${firm} · Office ERP`);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "AD";
const timeOf = (d: Date, tz: string) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).toUpperCase();

export function PerfDashboard({ scope, dim, userName = "Admin", print = false, generatedAt }: Props) {
  const p = scope.period;
  const key = `${scope.rid}`;
  const q = periodQuery(p, dim);
  const dims = dim === "all" ? DIMENSIONS : DIMENSIONS.filter((d) => d.key === dim);
  return (
    <div className={`${noto.className} min-h-screen bg-[#f3f5f8] text-[#1f2937]`} data-perf-ready={print ? "" : undefined} style={print ? { width: 1800 } : undefined}>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 bg-[#1c2b4a] px-5 py-3 text-white">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-[38px] shrink-0 items-center justify-center rounded-[8px] bg-[#3b6fe0] text-[15px] font-bold">SS</span>
          <div className="min-w-0">
            <div className="truncate text-[16px] leading-tight font-bold">{firmTitle(scope.firm)}</div>
            <div className="text-[11.5px] text-white/70">Intelligence Layer</div>
          </div>
        </div>
        <div className="order-3 w-full text-center lg:order-none lg:w-auto">
          <h1 className="text-[21px] leading-tight font-bold">Daily Performance Report</h1>
          <p className="text-[11.5px] text-white/75">{longDay(p.today)}&nbsp;&nbsp;|&nbsp;&nbsp;Generated {timeOf(generatedAt, scope.tz)}</p>
        </div>
        <div className="flex items-center gap-4">
          {!print && <HeaderActions pdfHref={`/api/perf/pdf${q ? `?${q}` : ""}`} />}
          {!print && (
            <div className="flex items-center gap-2">
              <span className="flex size-[30px] items-center justify-center rounded-full bg-white/20 text-[11px] font-bold">{initials(userName)}</span>
              <span className="hidden max-w-[140px] truncate text-[12.5px] sm:inline">{userName}</span>
            </div>
          )}
        </div>
      </header>

      <FilterBar period={p.key} from={p.cur.from} to={p.cur.to} dim={dim} today={p.today} compare={{ cur: p.curText, prev: p.prevText }} print={print} />

      <div className={`grid gap-4 p-4 ${print ? "grid-cols-[minmax(0,1fr)_440px]" : "grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] 2xl:grid-cols-[minmax(0,1fr)_430px]"}`}>
        <main className="min-w-0 space-y-4">
          {dims.map((d) => <Dimension key={d.key} scope={scope} d={d} full={dim !== "all"} print={print} k={key} />)}
        </main>
        <aside className={`min-w-0 ${print ? "" : "xl:sticky xl:top-4 xl:self-start"}`}>
          <Suspense key={key} fallback={<AiSkeleton />}>
            <AiPanel scope={scope} />
          </Suspense>
        </aside>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- one dimension

const TALL: ChartId[] = ["weeklyheat", "scorecard", "missingheat", "unallocatedlist", "clientsplit"];

function Dimension({ scope, d, full, print, k }: { scope: Scope; d: (typeof DIMENSIONS)[number]; full: boolean; print: boolean; k: string }) {
  const c = DIM_COLORS[d.key];
  const l = LAYOUT[d.key];
  const kpis = full ? [...l.kpis, ...l.extraKpis] : l.kpis;
  const charts = full ? [...l.charts, ...l.extraCharts] : l.charts;
  const kpiCols = kpis.length >= 6 ? (print ? "grid-cols-6" : "grid-cols-2 md:grid-cols-3 2xl:grid-cols-6") : kpis.length === 5 ? (print ? "grid-cols-5" : "grid-cols-2 md:grid-cols-3 2xl:grid-cols-5") : (print ? "grid-cols-4" : "grid-cols-2 lg:grid-cols-4");
  const chartCols = full ? (print ? "grid-cols-2" : "grid-cols-1 lg:grid-cols-2") : charts.length === 2 ? (print ? "grid-cols-2" : "grid-cols-1 lg:grid-cols-2") : (print ? "grid-cols-3" : "grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3");
  return (
    <section aria-labelledby={`dim-${d.key}`} className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-[4px] border-l-[5px] px-4 py-2" style={{ background: c.band, borderColor: c.main }}>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5">
          <h2 id={`dim-${d.key}`} className="text-[16.5px] font-bold" style={{ color: c.main }}>{d.key}&nbsp;&nbsp;{d.full}</h2>
          <span className="text-[12px] text-[#4b5563]">{d.question}</span>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-[#4b5563]">
          Dimension status
          <Suspense key={k} fallback={<ChipSkeleton />}><DimChip scope={scope} dim={d.key} /></Suspense>
        </div>
      </div>
      <div className={`grid gap-2.5 ${kpiCols}`}>
        {kpis.map((id) => (
          <Suspense key={`${k}-${id}`} fallback={<KpiSkeleton />}><KpiSlot scope={scope} id={id} print={print} /></Suspense>
        ))}
      </div>
      <div className={`grid gap-2.5 ${chartCols}`}>
        {charts.map((id) => {
          const tall = full && TALL.includes(id);
          return (
            <div key={id} className={`min-w-0 ${tall ? (print ? "col-span-2" : "lg:col-span-2") : ""}`}>
              <Suspense key={`${k}-${id}`} fallback={<ChartSkeleton tall={tall} />}><ChartSlot scope={scope} id={id} print={print} tall={tall} full={full} /></Suspense>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Runs one widget's calculation; a failure is logged and shown in that slot only. */
async function attempt<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    console.error(`perf ${what} failed`, e instanceof Error ? e.message : e);
    return null;
  }
}

async function DimChip({ scope, dim }: { scope: Scope; dim: "1" | "2" | "3" | "4" }) {
  const status = await attempt(`status ${dim}`, () => dimStatus(scope, dim));
  return <Chip status={status ?? "TREND"} />;
}

async function KpiSlot({ scope, id, print }: { scope: Scope; id: KpiId; print: boolean }) {
  const kpi = await attempt(`KPI ${id}`, () => KPI_FNS[id](scope));
  return kpi ? <KpiCard kpi={kpi} print={print} /> : <WidgetError what="This figure" />;
}

async function ChartSlot({ scope, id, print, tall, full }: { scope: Scope; id: ChartId; print: boolean; tall: boolean; full: boolean }) {
  const w = await attempt(`chart ${id}`, () => CHART_FNS[id](scope));
  return w ? <ChartCard w={w} print={print} tall={tall} height={full ? 170 : 140} /> : <WidgetError what="This chart" tall />;
}

function WidgetError({ what, tall = false }: { what: string; tall?: boolean }) {
  return <div className={`flex items-center justify-center rounded-[6px] border border-dashed border-[#e3a09a] bg-[#fff7f6] p-3 text-center text-[11.5px] text-[#b42318] ${tall ? "min-h-[236px]" : "min-h-[92px]"}`}>{what} could not be calculated. Refresh to try again.</div>;
}

// ---------------------------------------------------------------- AI Summary & Action Plan (made at 18:00 IST)

async function AiPanel({ scope }: { scope: Scope }) {
  const report: PerfReport | null = await attempt("AI panel", () => perfReportFor(scope.orgId, scope.period.cur.to));
  const p = scope.period;
  const n = report?.narrative ?? null;
  const at = report ? new Date(report.completedAt) : null;
  const periodText = !report ? p.label : report.day === p.today ? "Today" : `${dayMonth(report.day)}`;
  const stale = report && p.key === "today" && report.day !== p.today;
  return (
    <AiFrame sub={report ? `Period: ${periodText}  |  Auto-generated ${at ? timeOf(at, scope.tz) : "6:00 PM"}` : "Auto-generated every day at 6:00 PM"}>
      {stale && <p className="mb-3 rounded-[6px] bg-[#f1f3f6] px-3 py-2 text-[11.5px] text-[#4b5563]">Today&apos;s summary is written at 6:00 PM. Showing the summary of {longDay(report!.day)}.</p>}
      {p.key !== "today" && p.key !== "yesterday" && report && <p className="mb-3 rounded-[6px] bg-[#f1f3f6] px-3 py-2 text-[11.5px] text-[#4b5563]">The AI summary is written daily at 6:00 PM; this is the one of {longDay(report.day)}.</p>}
      {!report && <p className="text-[13px] leading-relaxed text-[#4b5563]">The first AI summary and action plan will be written at 6:00 PM, from every figure of the day&apos;s report.</p>}
      {report && !n && <p className="text-[13px] leading-relaxed text-[#b42318]">The AI summary could not be written for {longDay(report.day)}. The figures on the left are complete; the summary is written again at the next 6:00 PM run.</p>}
      {n && (
        <div className="space-y-5">
          <Block title="OVERALL PICTURE"><p className="text-[13px] leading-relaxed text-[#1f2937]">{n.overall}</p></Block>
          {n.dimensions.length > 0 && (
            <Block title={`${["", "ONE", "TWO", "THREE", "FOUR"][n.dimensions.length]} DIMENSION${n.dimensions.length === 1 ? "" : "S"}`}>
              <ul className="space-y-2.5">
                {n.dimensions.map((d) => (
                  <li key={d.name} className="grid grid-cols-[58px_minmax(0,1fr)] gap-x-2">
                    <span className="pt-0.5"><Chip status={d.status as Status} /></span>
                    <div className="min-w-0"><div className="text-[13px] font-bold text-[#111827]">{d.name}</div><div className="text-[12px] text-[#4b5563]">{d.text}</div></div>
                  </li>
                ))}
              </ul>
            </Block>
          )}
          {n.critical.length > 0 && (
            <Block title="CRITICAL FOCUS AREAS">
              <ol className="space-y-2">
                {n.critical.map((c, i) => (
                  <li key={i} className="flex gap-2 text-[12.5px] leading-snug text-[#1f2937]"><span className="mt-[1px] flex size-[17px] shrink-0 items-center justify-center rounded-full bg-[#c0392b] text-[10px] font-bold text-white">{i + 1}</span><span className="min-w-0">{c}</span></li>
                ))}
              </ol>
            </Block>
          )}
          {n.actions.length > 0 && (
            <Block title="ACTIONS FOR YOU (ADMIN)">
              <ul className="space-y-3">
                {n.actions.map((a, i) => (
                  <li key={i} className="flex gap-2.5">
                    <span className="mt-[2px] size-[15px] shrink-0 rounded-[3px] border-[1.5px] border-[#6b4a9b]" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] leading-snug text-[#1f2937]">{a.text}</p>
                      <div className="mt-0.5 flex flex-wrap justify-between gap-x-3 text-[11px] font-bold"><span className="text-[#6b4a9b]">Owner: {a.owner}</span><span className="text-[#111827]">Due: {a.due}</span></div>
                    </div>
                  </li>
                ))}
              </ul>
            </Block>
          )}
          {n.news && (
            <Block title={n.news.title.toUpperCase()} tone={n.news.tone}>
              <p className="text-[13px] leading-relaxed text-[#1f2937]">{n.news.text}</p>
            </Block>
          )}
        </div>
      )}
    </AiFrame>
  );
}

function AiFrame({ sub, children }: { sub: string; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[8px] border-2 border-[#b9a6dc] bg-white">
      <div className="flex items-center gap-3 bg-[#1c2b4a] px-4 py-3.5 text-white">
        <span className="flex size-[34px] shrink-0 items-center justify-center rounded-[7px] bg-[#7c4dda] text-[13px] font-bold">AI</span>
        <div className="min-w-0">
          <h3 className="text-[16px] leading-tight font-bold">AI Summary &amp; Action Plan</h3>
          <p className="truncate text-[11px] whitespace-pre text-white/75">{sub}</p>
        </div>
      </div>
      <div className="px-4 py-4">{children}</div>
    </div>
  );
}

function Block({ title, tone, children }: { title: string; tone?: "good" | "bad" | "neutral"; children: ReactNode }) {
  const color = tone === "good" ? "#1e7b4f" : tone === "bad" ? "#b42318" : "#1c2b4a";
  return (
    <section>
      <h4 className="mb-2 border-b border-[#e3e6ec] pb-1 text-[13px] font-bold tracking-[0.03em]" style={{ color }}>{title}</h4>
      {children}
    </section>
  );
}

function AiSkeleton() {
  return (
    <AiFrame sub="Loading…">
      <div data-skeleton className="space-y-3" aria-busy="true">
        {[90, 70, 85, 60, 75, 50].map((w, i) => <div key={i} className="h-3 animate-pulse rounded bg-[#e9edf3]" style={{ width: `${w}%` }} />)}
      </div>
    </AiFrame>
  );
}
