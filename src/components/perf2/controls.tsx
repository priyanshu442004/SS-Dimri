"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FILTER_KEYS, VIEW_PAGES, VIEW_PATHS, dash2Query, type Dash2State as State, type FilterKey } from "@/lib/perf/filters";
import { PERIOD_KEYS, PERIOD_LABELS } from "@/lib/perf/period";
import type { FilterOptions } from "@/lib/perf/scope2";

// View switch, period, the five dimension filters, the comparison and the page switch of /new/dashboard
// (View 1) and /new/dashboard2 (View 2).

const href = (p: State) => { const base = VIEW_PATHS[p.view ?? 2]; const s = dash2Query(p); return s ? `${base}?${s}` : base; };

const LABELS: Record<FilterKey, { label: string; from: string }> = {
  staff: { label: "Staff", from: "from employees" },
  client: { label: "Client", from: "from clients" },
  service: { label: "Service", from: "from services" },
  dept: { label: "Department", from: "from departments" },
  work: { label: "Work Type", from: "from work_types" },
};

export function FilterBar2({ state, today, compare, options, print = false }: { state: State; today: string; compare: { cur: string; prev: string }; options: FilterOptions; print?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [custom, setCustom] = useState(state.period === "custom");
  const [f, setF] = useState(state.from ?? today);
  const [t, setT] = useState(state.to ?? today);
  const go = (p: Partial<State>) => start(() => router.push(href({ ...state, ...p }), { scroll: false }));
  const any = FILTER_KEYS.some((k) => state.f[k]);
  return (
    <div className={`mx-4 mt-3 flex flex-wrap items-start gap-x-5 gap-y-3 rounded-[10px] border border-[#e3e7ef] bg-white px-5 py-3 shadow-[0_1px_3px_rgba(16,24,64,0.05)] ${pending ? "opacity-75" : ""}`} aria-busy={pending}>
      {!print && (
        <>
          <div className="min-w-0">
            <div className="mb-1.5 text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">DASHBOARD VIEW</div>
            <div className="flex items-center gap-0.5 rounded-full bg-[#eef1f8] p-1" role="group" aria-label="Dashboard view">
              {([1, 2] as const).map((v) => {
                const on = (state.view ?? 2) === v;
                return (
                  <a key={v} href={href({ ...state, view: v, page: 1 })} aria-current={on ? "page" : undefined} data-testid={`view-${v}`} onClick={(e) => { e.preventDefault(); if (!on) start(() => router.push(href({ ...state, view: v, page: 1 }))); }}
                    className={`flex h-[30px] items-center rounded-full px-4 text-[12.5px] whitespace-nowrap transition ${on ? "bg-[#1b2048] font-bold text-white shadow-sm" : "font-medium text-[#1f2937] hover:bg-white"}`}
                    title={v === 1 ? "KPIs and charts by dimension" : "Two-page report with the AI Powered Daily Report"}>
                    View {v}
                  </a>
                );
              })}
            </div>
          </div>
          <div className="hidden h-[58px] w-px bg-[#e3e7ef] lg:block" aria-hidden />
        </>
      )}
      <div className="min-w-0">
        <div className="mb-1.5 text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">PERIOD</div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-0.5 rounded-full bg-[#eef1f8] p-1" role="group" aria-label="Period">
            {PERIOD_KEYS.map((k) => {
              const on = k === "custom" ? custom || state.period === "custom" : state.period === k && !custom;
              return (
                <button key={k} type="button" disabled={print} aria-pressed={on} onClick={() => (k === "custom" ? setCustom(true) : (setCustom(false), go({ period: k, page: state.page })))}
                  className={`h-[30px] rounded-full px-3.5 text-[12.5px] whitespace-nowrap transition ${on ? "bg-[#3b5bf6] font-bold text-white shadow-sm" : "font-medium text-[#1f2937] hover:bg-white"}`}>
                  {PERIOD_LABELS[k]}
                </button>
              );
            })}
          </div>
          {custom && !print && (
            <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e: FormEvent) => { e.preventDefault(); if (f && t) go({ period: "custom", from: f, to: t }); }}>
              <label className="sr-only" htmlFor="p2-from">From</label>
              <input id="p2-from" type="date" value={f} max={today} onChange={(e) => setF(e.target.value)} required className="h-[32px] rounded-[6px] border border-[#d3d8e0] px-2 text-[12px]" />
              <span className="text-[12px] text-[#6b7280]">to</span>
              <label className="sr-only" htmlFor="p2-to">To</label>
              <input id="p2-to" type="date" value={t} max={today} onChange={(e) => setT(e.target.value)} required className="h-[32px] rounded-[6px] border border-[#d3d8e0] px-2 text-[12px]" />
              <button type="submit" className="h-[32px] rounded-[6px] bg-[#3b5bf6] px-3 text-[12.5px] font-semibold text-white hover:bg-[#2f4ad6]">Apply</button>
            </form>
          )}
        </div>
      </div>
      <div className="hidden h-[58px] w-px bg-[#e3e7ef] lg:block" aria-hidden />
      <div className="min-w-0">
        <div className="mb-1.5 text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">DIMENSION FILTERS</div>
        <div className="flex flex-wrap items-start gap-2">
          {FILTER_KEYS.map((k) => {
            const opts = options[k];
            const value = state.f[k] ?? "";
            const name = value ? opts.find((o) => o.id === value)?.name ?? "Selected" : "All";
            return (
              <div key={k} className="flex flex-col items-center">
                <label className={`relative flex h-[34px] min-w-[104px] max-w-[210px] items-center gap-1 rounded-[6px] border px-2.5 text-[12.5px] ${value ? "border-[#3b5bf6] bg-[#eef1ff]" : "border-[#d3d8e0] bg-white"}`}>
                  <span className="text-[#6b7280]">{LABELS[k].label}:</span>
                  <span className="min-w-0 truncate font-bold text-[#111827]">{name}</span>
                  <span className="ml-auto pl-1 text-[9px] text-[#374151]" aria-hidden>▼</span>
                  <select aria-label={`${LABELS[k].label} filter`} disabled={print} value={value} onChange={(e) => go({ f: { ...state.f, [k]: e.target.value || undefined } })} className="absolute inset-0 cursor-pointer opacity-0">
                    <option value="">All</option>
                    {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                </label>
                <span className="mt-0.5 text-[9.5px] text-[#9ca3af]">{LABELS[k].from}</span>
              </div>
            );
          })}
          {!print && (
            <button type="button" onClick={() => go({ f: {} })} disabled={!any} className="h-[34px] px-2 text-[12.5px] font-bold text-[#3b5bf6] hover:underline disabled:cursor-default disabled:text-[#a5b4fc] disabled:no-underline">Reset</button>
          )}
        </div>
      </div>
      <div className="ml-auto min-w-0">
        <div className="mb-1.5 text-right text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">COMPARING WITH</div>
        <div className="flex h-[38px] items-center justify-center gap-2 rounded-[8px] border border-[#dfe4f2] bg-[#f5f7fd] px-4 text-[12.5px] font-bold whitespace-nowrap text-[#111827]">
          <span>{compare.cur}</span><span className="font-normal text-[#6b7280]">vs</span><span>{compare.prev}</span>
        </div>
      </div>
    </div>
  );
}

/** "AI Reporting" in the header of both views: opens the AI Powered Daily Report (View 2, page 3) for the same period and filters. */
export function AiReportingButton({ state }: { state: State }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const to = href({ ...state, view: 2, page: 3 });
  const here = (state.view ?? 2) === 2 && state.page === 3;
  return (
    <a href={to} aria-current={here ? "page" : undefined} aria-busy={pending} data-testid="ai-reporting" title="Open the AI Powered Daily Report"
      onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); if (!here && !pending) start(() => { router.push(to); window.scrollTo({ top: 0 }); }); }}
      className={`flex h-[32px] min-w-[128px] items-center justify-center gap-1.5 rounded-full bg-[#f5a524] px-5 text-[12.5px] font-bold whitespace-nowrap text-[#1b2048] transition hover:bg-[#ffb83d] focus-visible:outline-2 focus-visible:outline-white ${here ? "ring-2 ring-white/70" : ""}`}>
      <span aria-hidden>✦</span>{pending ? "Opening…" : "AI Reporting"}
    </a>
  );
}

/** "Page 1 of 3" and the buttons to the previous / next page (top of each page). View 2: page 3 = the AI report. */
export function PageNav({ state, print = false }: { state: State; print?: boolean }) {
  const total = VIEW_PAGES[state.view ?? 2];
  const router = useRouter();
  const [pending, start] = useTransition();
  const go = (page: 1 | 2 | 3) => start(() => { router.push(href({ ...state, page })); window.scrollTo({ top: 0 }); });
  const btn = "h-[30px] rounded-full px-4 text-[12.5px] font-semibold shadow-sm transition disabled:opacity-70";
  return (
    <div className="flex items-center gap-2">
      <span className="mr-1 text-[12px] font-semibold text-[#4b5563]">Page {state.page} of {total}</span>
      {!print && state.page > 1 && (
        <button type="button" onClick={() => go((state.page - 1) as 1 | 2)} disabled={pending} className={`${btn} border border-[#3b5bf6] bg-white text-[#3b5bf6] hover:bg-[#eef2ff]`} data-testid="page-prev">← Previous page</button>
      )}
      {!print && state.page < total && (
        <button type="button" onClick={() => go((state.page + 1) as 2 | 3)} disabled={pending} className={`${btn} bg-[#3b5bf6] text-white hover:bg-[#2f4ad6]`} data-testid="page-nav">
          {pending ? "Opening…" : state.page === 2 && total === 3 ? "AI report →" : "Next page →"}
        </button>
      )}
    </div>
  );
}

/** "Export report PDF" on page 3: only the AI Daily Management Report. */
export function ExportReportButton({ href: pdfHref }: { href: string }) {
  const [busy, setBusy] = useState<"idle" | "pdf" | "error">("idle");
  const run = async () => {
    setBusy("pdf");
    try {
      const res = await fetch(pdfHref, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "Daily_Management_Report.pdf";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setBusy("idle");
    } catch {
      setBusy("error");
      setTimeout(() => setBusy("idle"), 4000);
    }
  };
  return (
    <button type="button" onClick={run} disabled={busy === "pdf"} data-testid="export-report" className="h-[32px] min-w-[150px] rounded-full bg-[#7c5cf0] px-5 text-[12.5px] font-semibold text-white shadow-sm transition hover:bg-[#6a48e6] disabled:opacity-70">
      {busy === "pdf" ? "Preparing…" : busy === "error" ? "Try again" : "Export report PDF"}
    </button>
  );
}
