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
import { ExportReportButton, FilterBar2, PageNav } from "./controls";

// The second Daily Performance Report (/new/dashboard2): the client's two-page design of 9 Dec 2026.
// Page 1 = 28 KPI cards and 12 charts; page 2 = 15 charts; page 3 = the AI Daily Management Report (own PDF export). Every card
// is its own Suspense slot, computed on the server from the live database and streamed in when ready.
// The print view (PDF, 6 PM mail) shows both pages, one PDF page each.

const noto = Noto_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap" });

type PageNo = 1 | 2 | 3;
/** printPages: the pages a print (PDF) shows: [1, 2] = the dashboard, [3] = only the AI report. */
type Props = { scope: Scope; page: PageNo; options: FilterOptions; userName?: string; print?: boolean; printPages?: PageNo[]; generatedAt: Date };

const firmTitle = (firm: string) => (/dimri/i.test(firm) ? "SS Dimri Office ERP" : `${firm} · Office ERP`);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "AD";
const timeOf = (d: Date, tz: string) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).toUpperCase();
const TALL: Chart2Id[] = ["weekheat", "scorecard", "top10clients", "unallocated", "missingcal"];

export function PerfDashboard2({ scope, page, options, userName = "Admin", print = false, printPages = [1, 2], generatedAt }: Props) {
  const p = scope.period;
  const f = scope.f ?? {};
  const state = { period: p.key, from: p.cur.from, to: p.cur.to, f, page };
  const pdfQ = setFilters(new URLSearchParams(), f);
  if (p.key !== "today") pdfQ.set("period", p.key);
  if (p.key === "custom") { pdfQ.set("from", p.cur.from); pdfQ.set("to", p.cur.to); }
  const pages: PageNo[] = print ? printPages : [page];
  const reportOnly = print && pages.length === 1 && pages[0] === 3;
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
              <h1 className="text-[22px] leading-tight font-bold">Daily Performance Report</h1>
              <p className="text-[11.5px] text-white/75">{longDay(p.today)}&nbsp;&nbsp;|&nbsp;&nbsp;Generated {timeOf(generatedAt, scope.tz)}</p>
            </div>
            <div className="flex items-center gap-3">
              <span className="hidden h-[30px] items-center rounded-full bg-[#f5a524] px-5 text-[11.5px] font-bold tracking-wide text-[#1b2048] md:flex">LIVE DATA&nbsp;&nbsp;|&nbsp;&nbsp;{p.label.toUpperCase()}</span>
              {!print && <HeaderActions pdfHref={`/api/perf2/pdf${pdfQ.size ? `?${pdfQ}` : ""}`} />}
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
            {pg === 1 ? <Page1 scope={scope} print={print} /> : pg === 2 ? <Page2 scope={scope} print={print} /> : <Page3 scope={scope} print={print} reportHref={`/api/perf2/pdf?${reportQ}`} />}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-5 pt-1 pb-3 text-[10.5px] text-[#6b7280]">
            {!reportOnly && <PageNav state={{ ...state, page: pg }} print={print} />}
            {pg !== 3 && <span>Left bar on KPI card = status colour&nbsp; | &nbsp;Green arrow = better, red arrow = worse than comparison period&nbsp; | &nbsp;Black tick / dashed line = comparison period&nbsp; | &nbsp;TREND = no benchmark</span>}
            <span>Live data from the ERP</span>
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
        <div className={`grid gap-2.5 ${print ? "grid-cols-4" : "grid-cols-1 md:grid-cols-2 2xl:grid-cols-4"}`}>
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
      <div className={`grid gap-2.5 ${print ? "grid-cols-4" : "grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"}`}>
        {PAGE2_CHARTS.map((id) => <Slot key={id} scope={scope} id={id} print={print} k={k} />)}
      </div>
    </section>
  );
}

/** Page 3: the AI Daily Management Report on its own, with its own PDF export. */
function Page3({ scope, print, reportHref }: { scope: Scope; print: boolean; reportHref: string }) {
  const state = { period: scope.period.key, from: scope.period.cur.from, to: scope.period.cur.to, f: scope.f ?? {}, page: 3 as const };
  return (
    <section className="mx-auto w-full max-w-[960px] min-w-0">
      {!print && <SectionHead title="AI DAILY MANAGEMENT REPORT" right={<div className="flex flex-wrap items-center gap-2"><ExportReportButton href={reportHref} /><PageNav state={state} print={print} /></div>} />}
      <Suspense key={scope.rid} fallback={<AiSkeleton />}>
        <AiPanel scope={scope} />
      </Suspense>
    </section>
  );
}

function Slot({ scope, id, print, k }: { scope: Scope; id: Chart2Id; print: boolean; k: string }) {
  const tall = TALL.includes(id);
  return (
    <div className="min-w-0">
      <Suspense key={`${k}-${id}`} fallback={<ChartSkeleton tall={tall} />}><ChartSlot scope={scope} id={id} print={print} tall={tall} /></Suspense>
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
async function ChartSlot({ scope, id, print, tall }: { scope: Scope; id: Chart2Id; print: boolean; tall: boolean }) {
  const w = await attempt(`chart ${id}`, () => CHARTS2[id](scope));
  return w ? <ChartCard2 w={w} print={print} tall={tall} height={150} /> : <WidgetError what="This chart" tall />;
}
function WidgetError({ what, tall = false }: { what: string; tall?: boolean }) {
  return <div className={`flex items-center justify-center rounded-[8px] border border-dashed border-[#e3a09a] bg-[#fff7f6] p-3 text-center text-[11.5px] text-[#b42318] ${tall ? "min-h-[262px]" : "min-h-[88px]"}`}>{what} could not be calculated. Refresh to try again.</div>;
}

// ---------------------------------------------------------------- AI Daily Management Report

/** Text with key figures marked **like this** shown in bold. */
function Rich({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/g).map((t, i) => (i % 2 ? <strong key={i} className="font-bold text-[#111827]">{t}</strong> : t))}</>;
}

async function AiPanel({ scope }: { scope: Scope }) {
  const report: Perf2Report | null = await attempt("AI panel", () => perf2ReportFor(scope.orgId, scope.period.cur.to));
  const p = scope.period;
  const n = report?.narrative ?? null;
  const at = report ? new Date(report.completedAt) : null;
  const sub = report ? `Report date: ${longDay(report.day)}  |  Written at ${at ? timeOf(at, scope.tz) : "6:00 PM"}` : "Written by AI every day at 6:00 PM";
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[10px] border-2 border-[#c9b8f5] bg-white" data-ai-panel>
      <div className="flex items-center gap-3 bg-[#1b2048] px-4 py-3.5 text-white">
        <span className="flex size-[34px] shrink-0 items-center justify-center rounded-[8px] bg-[#7c5cf0] text-[13px] font-bold">AI</span>
        <div className="min-w-0">
          <h3 className="text-[16px] leading-tight font-bold">Daily Management Report</h3>
          <p className="truncate text-[11px] whitespace-pre text-white/75">{sub}</p>
        </div>
      </div>
      <div className="flex-1 space-y-4 px-4 py-4">
        {report && report.day !== p.cur.to && <p className="rounded-[6px] bg-[#f1f3f8] px-3 py-2 text-[11.5px] text-[#4b5563]">{p.key === "today" ? "Today's report is written at 6:00 PM. " : "The report is written daily at 6:00 PM. "}Showing the report of {longDay(report.day)}.</p>}
        {!report && <p className="text-[13px] leading-relaxed text-[#4b5563]">The AI report is written every day at 6:00 PM from all 28 KPIs and 27 charts. The figures on both pages are live in the meantime.</p>}
        {report && !n && <p className="text-[13px] leading-relaxed text-[#b42318]">The AI report could not be written for {longDay(report.day)}. The figures are complete; it is written again at the next 6:00 PM run.</p>}
        {n && (
          <>
            <div className="rounded-[8px] border border-[#d6e0f0] bg-[#eef3fb] px-3.5 py-3" data-ai-overview>
              <h4 className="mb-1 text-[12.5px] font-bold text-[#1c2452]">Today at a glance</h4>
              <p className="text-[12.5px] leading-relaxed text-[#1f2937]"><Rich text={n.overview} /></p>
            </div>
            {n.highlights.length > 0 && (
              <Block title="1. KEY POINTS">
                <div className="overflow-hidden rounded-[8px] border border-[#e3e6ec]" data-ai-highlights>
                  {n.highlights.map((h) => (
                    <div key={h.area} className="grid grid-cols-[96px_minmax(0,1fr)] border-t border-[#e3e6ec] first:border-t-0 2xl:grid-cols-[112px_minmax(0,1fr)]">
                      <div className="bg-[#f4f6fa] px-2.5 py-2 text-[12px] leading-snug font-bold text-[#1c2452]">{PERF2_AREAS.find((x) => x.key === h.area)?.label ?? h.area}</div>
                      <p className="px-3 py-2 text-[12.5px] leading-relaxed text-[#1f2937]"><Rich text={h.text} /></p>
                    </div>
                  ))}
                </div>
              </Block>
            )}
            {n.actions.length > 0 && (
              <Block title="2. WHAT TO DO NOW">
                <ol className="space-y-2.5" data-ai-actions>
                  {n.actions.map((a, i) => (
                    <li key={i} className="overflow-hidden rounded-[8px] border border-[#e3e6ec]">
                      <div className="flex gap-2.5 px-3 pt-2.5 pb-2">
                        <span className="mt-[1px] flex size-[19px] shrink-0 items-center justify-center rounded-full bg-[#7c5cf0] text-[10.5px] font-bold text-white">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <p className="text-[12.5px] leading-snug font-bold text-[#111827]">{a.title}</p>
                          {a.detail && <p className="mt-0.5 text-[12.5px] leading-snug text-[#374151]"><Rich text={a.detail} /></p>}
                        </div>
                      </div>
                      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 border-t border-[#eef0f3] bg-[#f8f9fb] px-3 py-1.5 text-[11.5px] leading-snug">
                        <dt className="font-bold text-[#5b3fd1]">Who:</dt><dd className="text-[#1f2937]">{a.owner}</dd>
                        <dt className="font-bold text-[#5b3fd1]">When:</dt><dd className="text-[#1f2937]">{a.timing}</dd>
                        {a.check && <><dt className="font-bold text-[#5b3fd1]">Done when:</dt><dd className="text-[#1f2937]">{a.check}</dd></>}
                      </dl>
                    </li>
                  ))}
                </ol>
              </Block>
            )}
            {n.next && (
              <Block title="3. NEXT WORKING DAY — WHAT TO CHECK">
                <p className="rounded-[8px] bg-[#eef3fb] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#1f2937]"><Rich text={n.next} /></p>
              </Block>
            )}
            <p className="text-[10.5px] leading-snug text-[#6b7280]"><span className="font-bold">How to read this:</span> the AI picks out only the few things that matter today, in plain words, with just the figures you need. Every figure comes from the ERP; the KPI cards and charts have the full detail.</p>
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
function AiSkeleton() {
  return (
    <div data-skeleton className="space-y-3 rounded-[10px] border-2 border-[#c9b8f5] bg-white p-4" aria-busy="true">
      <div className="h-12 animate-pulse rounded bg-[#e9edf3]" />
      {[90, 70, 85, 60, 75, 50].map((w, i) => <div key={i} className="h-3 animate-pulse rounded bg-[#e9edf3]" style={{ width: `${w}%` }} />)}
    </div>
  );
}
