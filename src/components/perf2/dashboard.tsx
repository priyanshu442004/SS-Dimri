import { Suspense, type ReactNode } from "react";
import { Noto_Sans } from "next/font/google";
import type { Scope } from "@/lib/perf/compute";
import { CHARTS2, KPI2_ORDER, KPIS2, PAGE1_CHARTS, PAGE2_CHARTS, sparkOf, type Chart2Id, type Kpi2Id } from "@/lib/perf/compute2";
import { hasFilters, setFilters } from "@/lib/perf/filters";
import { longDay } from "@/lib/perf/period";
import { PERF2_AREAS, perf2ReportFor, type Perf2Report } from "@/lib/perf/report2";
import type { FilterOptions } from "@/lib/perf/scope2";
import type { Status } from "@/lib/perf/types";
import { HeaderActions } from "@/components/perf/controls";
import { ChartSkeleton, KpiSkeleton } from "@/components/perf/cards";
import { ChartCard2, KpiCard2, Sparkline } from "./cards";
import { AiReportingButton, ExportReportButton, FilterBar2, PageNav } from "./controls";
import { View1Page } from "./view1";

// The second Daily Performance Report (/new/dashboard2): the client's two-page design of 9 Dec 2026.
// Page 1 = 28 KPI cards and 12 charts; page 2 = 15 charts; page 3 = the AI Daily Management Report (own PDF export). Every card
// is its own Suspense slot, computed on the server from the live database and streamed in when ready.
// The print view (PDF, 6 PM mail) shows both pages, one PDF page each.

const noto = Noto_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap" });

type PageNo = 1 | 2 | 3;
/** printPages: the pages a print (PDF) shows: [1, 2] = the dashboard, [3] = only the AI report. */
/** view: 1 = /new/dashboard (by dimension, 2 pages), 2 = /new/dashboard2 (2 pages + the AI report). */
type Props = { scope: Scope; page: PageNo; options: FilterOptions; userName?: string; print?: boolean; printPages?: PageNo[]; generatedAt: Date; view?: 1 | 2 };

const firmTitle = (firm: string) => (/dimri/i.test(firm) ? "SS Dimri Office ERP" : `${firm} · Office ERP`);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "AD";
const timeOf = (d: Date, tz: string) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).toUpperCase();
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dmy = (iso: string) => `${iso.slice(8, 10)} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
/** "16 Dec 2026" or "01 Dec 2026 – 16 Dec 2026": the period an export covers (exports do not say "live"). */
const periodText = (from: string, to: string) => (from === to ? dmy(from) : `${dmy(from)} – ${dmy(to)}`);
const TALL: Chart2Id[] = ["weekheat", "scorecard", "top10clients", "unallocated", "missingcal"];

/** Cards of View 2 that take more than one cell of the four columns: a row per employee stands two rows high. */
const CELL: Partial<Record<Chart2Id, string>> = {
  utillimits: "xl:row-span-2",
  scorecard: "xl:row-span-2",
  tasks: "xl:has-[[data-tall]]:row-span-2", // a week or a month has a row per employee
  ageing: "xl:col-span-2 xl:group-has-[[data-cell=tasks]_[data-tall]]/dim:col-span-1",
  top10clients: "xl:col-span-2",
  missingcal: "xl:row-span-2",
};
const CHART_GRID = "group/dim grid grid-flow-row-dense grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1.35fr] 2xl:grid-cols-4";

export async function PerfDashboard2({ scope, page, options, userName = "Admin", print = false, printPages = [1, 2], generatedAt, view = 2 }: Props) {
  const p = scope.period;
  const f = scope.f ?? {};
  const state = { period: p.key, from: p.cur.from, to: p.cur.to, f, page, view };
  const pdfQ = setFilters(new URLSearchParams(), f);
  if (p.key !== "today") pdfQ.set("period", p.key);
  if (p.key === "custom") { pdfQ.set("from", p.cur.from); pdfQ.set("to", p.cur.to); }
  const pages: PageNo[] = print ? printPages : [page];
  const reportOnly = print && pages.length === 1 && pages[0] === 3;
  // Page 3 (the AI report) is dated by its report: the day it was written for, at 6:00 PM (client, 17 Dec 2026).
  const report = view === 2 && pages.includes(3) ? await attempt("AI report", () => perf2ReportFor(scope.orgId, p.cur.to)) : null;
  const reportDay = report?.day ?? p.cur.to;
  const exportQ = new URLSearchParams(pdfQ);
  if (view === 1) exportQ.set("view", "1");
  const reportQ = new URLSearchParams(pdfQ);
  reportQ.set("only", "report");
  return (
    <div className={`${noto.className} min-h-screen bg-[#eef1f7] text-[#1f2937]`} data-perf-ready={print ? "" : undefined} style={print ? { width: reportOnly ? 1000 : 1800 } : undefined}>
      {pages.map((pg, i) => (
        <div key={pg} data-print-page={print ? pg : undefined} data-page={pg} className="flex flex-col" style={print ? { breakAfter: i < pages.length - 1 ? "page" : "auto", overflow: "hidden" } : undefined}>
          <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-3 text-white" style={{ background: "linear-gradient(90deg,#1b2048 0%,#252c66 60%,#2a3374 100%)" }}>
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-[38px] shrink-0 items-center justify-center rounded-[9px] bg-[#3b5bf6] text-[15px] font-bold">SS</span>
              <div className="min-w-0">
                <div className="truncate text-[16px] leading-tight font-bold">{firmTitle(scope.firm)}</div>
                <div className="text-[11.5px] text-white/70">Intelligence Layer</div>
              </div>
            </div>
            <div className="order-3 w-full text-center lg:order-none lg:w-auto">
              <h1 className="text-[22px] leading-tight font-bold">{pg === 3 ? "AI Powered Daily Report" : view === 1 ? "Daily Performance Dashboard" : "Daily Performance Report"}</h1>
              <p className="text-[11.5px] text-white/75" data-header-date>{pg === 3 ? <>{longDay(reportDay)}&nbsp;&nbsp;|&nbsp;&nbsp;6:00 PM</> : <>{longDay(p.today)}&nbsp;&nbsp;|&nbsp;&nbsp;Generated {timeOf(generatedAt, scope.tz)}</>}</p>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {print
                ? <span className="flex h-[30px] items-center rounded-full bg-white/15 px-5 text-[11.5px] font-bold tracking-wide">PERIOD:&nbsp;&nbsp;{pg === 3 ? periodText(reportDay, reportDay) : periodText(p.cur.from, p.cur.to)}</span>
                : <AiReportingButton state={{ ...state, page: pg }} />}
              {!print && <HeaderActions pdfHref={`/api/perf2/pdf${exportQ.size ? `?${exportQ}` : ""}`} />}
              {!print && (
                <div className="flex items-center gap-2">
                  <span className="flex size-[30px] items-center justify-center rounded-full bg-white/20 text-[11px] font-bold">{initials(userName)}</span>
                  <span className="hidden max-w-[140px] truncate text-[12.5px] sm:inline">{userName}</span>
                </div>
              )}
            </div>
          </header>

          {!reportOnly && <FilterBar2 state={{ ...state, page: pg }} today={p.today} compare={{ cur: p.curText, prev: p.prevText }} options={options} print={print} />}
          {hasFilters(f) && pg !== 3 && <p className="mx-4 mt-1.5 text-[11px] text-[#4b5563]">Filters applied. Staff and Department filters apply to every figure; Client, Service and Work Type filters apply to hours, tasks, engagements and pending work (attendance, approvals and penalties are about people).</p>}

          <div className="flex-1 px-4 pt-3 pb-2">
            {view === 1 ? <View1Page scope={scope} page={pg === 2 ? 2 : 1} print={print} /> : pg === 1 ? <Page1 scope={scope} print={print} /> : pg === 2 ? <Page2 scope={scope} print={print} /> : <Page3 scope={scope} print={print} report={report} reportHref={`/api/perf2/pdf?${reportQ}`} />}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-5 pt-1 pb-3 text-[10.5px] text-[#6b7280]">
            {!reportOnly && <PageNav state={{ ...state, page: pg }} print={print} />}
            {pg !== 3 && <span>Left bar on KPI card = status colour&nbsp; | &nbsp;Green arrow = better, red arrow = worse than comparison period&nbsp; | &nbsp;Black tick / dashed line = comparison period&nbsp; | &nbsp;TREND = no benchmark</span>}
            <span>{pg === 3 ? (print ? `Data from the ERP as of ${longDay(reportDay)}, 6:00 PM` : "") : print ? `Data from the ERP as of ${longDay(p.today)}, ${timeOf(generatedAt, scope.tz)}` : "Live data from the ERP"}</span>
          </footer>
        </div>
      ))}
    </div>
  );
}

function SectionHead({ title, sub, right }: { title: string; sub?: string; right?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex items-baseline gap-3">
        <h2 className="text-[14px] font-bold tracking-[0.02em] text-[#1b2048]">{title}</h2>
        {sub && <span className="text-[11.5px] text-[#6b7280]">{sub}</span>}
      </div>
      {right}
    </div>
  );
}

function Page1({ scope, print }: { scope: Scope; print: boolean }) {
  const k = scope.rid;
  const state = { period: scope.period.key, from: scope.period.cur.from, to: scope.period.cur.to, f: scope.f ?? {}, page: 1 as const };
  return (
    <div className="space-y-4">
      <section aria-labelledby="kpis">
        <SectionHead title="KEY PERFORMANCE INDICATORS" sub={`${KPI2_ORDER.length} indicators  |  compared with ${scope.period.prevShort}`} right={<PageNav state={state} print={print} />} />
        <div className={`grid gap-2.5 ${print ? "grid-cols-7" : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-7"}`} id="kpis">
          {KPI2_ORDER.map((id) => <Suspense key={`${k}-${id}`} fallback={<KpiSkeleton />}><KpiSlot scope={scope} id={id} print={print} /></Suspense>)}
        </div>
      </section>
      <section>
        <SectionHead title="CHARTS" sub={`${PAGE1_CHARTS.length + PAGE2_CHARTS.length} charts across 2 pages`} />
        <div className={CHART_GRID}>
          {PAGE1_CHARTS.map((id) => <Slot key={id} scope={scope} id={id} print={print} k={k} />)}
        </div>
      </section>
    </div>
  );
}

function Page2({ scope, print }: { scope: Scope; print: boolean }) {
  const k = scope.rid;
  const state = { period: scope.period.key, from: scope.period.cur.from, to: scope.period.cur.to, f: scope.f ?? {}, page: 2 as const };
  return (
    <section className="min-w-0">
      <SectionHead title="CHARTS (continued)" right={<PageNav state={state} print={print} />} />
      <div className={CHART_GRID}>
        {PAGE2_CHARTS.map((id) => <Slot key={id} scope={scope} id={id} print={print} k={k} />)}
      </div>
    </section>
  );
}

/** Page 3: the AI Daily Management Report on its own, with its own PDF export. */
function Page3({ scope, print, report, reportHref }: { scope: Scope; print: boolean; report: Perf2Report | null; reportHref: string }) {
  const state = { period: scope.period.key, from: scope.period.cur.from, to: scope.period.cur.to, f: scope.f ?? {}, page: 3 as const };
  return (
    <section className="mx-auto w-full max-w-[960px] min-w-0">
      {!print && <SectionHead title="AI POWERED DAILY REPORT" right={<div className="flex flex-wrap items-center gap-2"><ExportReportButton href={reportHref} /><PageNav state={state} print={print} /></div>} />}
      <AiPanel report={report} />
    </section>
  );
}

function Slot({ scope, id, print, k }: { scope: Scope; id: Chart2Id; print: boolean; k: string }) {
  const tall = TALL.includes(id);
  return (
    <div data-cell={id} className={`min-w-0 ${CELL[id] ?? ""}`}>
      <Suspense key={`${k}-${id}`} fallback={<ChartSkeleton tall={tall} />}><ChartSlot scope={scope} id={id} print={print} /></Suspense>
    </div>
  );
}

async function attempt<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    console.error(`perf2 ${what} failed`, e instanceof Error ? e.message : e);
    return null;
  }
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
async function ChartSlot({ scope, id, print }: { scope: Scope; id: Chart2Id; print: boolean }) {
  const w = await attempt(`chart ${id}`, () => CHARTS2[id](scope));
  return w ? <ChartCard2 w={w} print={print} /> : <WidgetError what="This chart" tall />;
}
function WidgetError({ what, tall = false }: { what: string; tall?: boolean }) {
  return <div className={`flex items-center justify-center rounded-[8px] border border-dashed border-[#e3a09a] bg-[#fff7f6] p-3 text-center text-[11.5px] text-[#b42318] ${tall ? "min-h-[262px]" : "min-h-[88px]"}`}>{what} could not be calculated. Refresh to try again.</div>;
}

// ---------------------------------------------------------------- AI Daily Management Report

/** Text with key figures marked **like this** shown in bold. */
function Rich({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((t, i) => (i % 2 ? <strong key={i} className="font-bold text-[#111827]">{t}</strong> : t))}</>;
}

/** The report itself. No title bar or "report date / written at" note (client, 17 Dec 2026): the page header already says "AI Powered Daily Report" and its date at 6:00 PM. */
function AiPanel({ report }: { report: Perf2Report | null }) {
  const n = report?.narrative ?? null;
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[10px] border-2 border-[#c9b8f5] bg-white" data-ai-panel>
      <div className="flex-1 space-y-4 px-4 py-4">
        {!report && <p className="text-[13px] leading-relaxed text-[#4b5563]">The AI report is written every day at 6:00 PM from all 28 KPIs and 27 charts. The figures on both pages are live in the meantime.</p>}
        {report && !n && <p className="text-[13px] leading-relaxed text-[#b42318]">The AI report could not be written for {longDay(report.day)}. The figures are complete; it is written again at the next 6:00 PM run.</p>}
        {n && (
          <>
            <Block title="MANAGEMENT OVERVIEW">
              <p className="rounded-[6px] border border-[#f1dc9c] bg-[#fdf6e3] px-3.5 py-2.5 text-[13px] leading-relaxed text-[#1f2937]" data-ai-overview><Rich text={n.overview} /></p>
            </Block>
            {n.highlights.length > 0 && (
              <Block title="1. KEY MANAGEMENT HIGHLIGHTS">
                <div className="overflow-hidden rounded-[6px] border border-[#e3e6ec]" data-ai-highlights>
                  {n.highlights.map((h) => (
                    <div key={h.area} className="border-t border-[#e3e6ec] px-3.5 py-2.5 first:border-t-0">
                      <h5 className="text-[12px] font-bold tracking-[0.03em] text-[#1c2452] uppercase">{PERF2_AREAS.find((x) => x.key === h.area)?.label ?? h.area}</h5>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-[#1f2937]"><Rich text={h.text} /></p>
                    </div>
                  ))}
                </div>
              </Block>
            )}
            {n.actions.length > 0 && (
              <Block title="2. PRIORITY ACTIONS">
                <ol className="overflow-hidden rounded-[6px] border border-[#e3e6ec]" data-ai-actions>
                  {n.actions.map((a, i) => (
                    <li key={i} className="border-t border-[#e3e6ec] bg-[#f6f8fb] px-3.5 py-2.5 first:border-t-0">
                      <p className="text-[13px] leading-snug font-bold text-[#1c2452]">{i + 1}. {a.title}</p>
                      <p className="mt-0.5 text-[13px] leading-relaxed text-[#1f2937]">
                        {a.detail && <><Rich text={a.detail} />{" "}</>}
                        <strong className="text-[#111827]">Owner:</strong> {a.owner}.{" "}
                        <strong className="text-[#111827]">When:</strong> {a.timing}.
                        {a.check && <>{" "}<strong className="text-[#111827]">Done when:</strong> {a.check}</>}
                      </p>
                    </li>
                  ))}
                </ol>
              </Block>
            )}
            {n.next && (
              <Block title="3. NEXT WORKING DAY – WHAT TO CHECK">
                <p className="rounded-[6px] bg-[#e4ebf5] px-3.5 py-3 text-[13px] leading-relaxed text-[#1f2937]"><Rich text={n.next} /></p>
              </Block>
            )}
            {n.note && <p className="text-[11.5px] leading-snug text-[#6b7280] italic">Note: {n.note}</p>}
          </>
        )}
      </div>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-2 border-b border-[#e3e6ec] pb-1 text-[13px] font-bold tracking-[0.03em] text-[#1c2452]">{title}</h4>
      {children}
    </section>
  );
}
