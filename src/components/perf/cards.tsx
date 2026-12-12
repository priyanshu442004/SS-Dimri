"use client";

import { filterItems } from "@/lib/domain/search-match";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { ChartWidget, Detail, Kpi, Status } from "@/lib/perf/types";
import { STATUS_COLORS } from "@/lib/perf/types";
import { ChartView, Legend } from "./charts";

export function Chip({ status, className = "" }: { status: Status; className?: string }) {
  const c = STATUS_COLORS[status];
  return <span className={`inline-flex h-[17px] shrink-0 items-center rounded-[3px] px-1.5 text-[9.5px] font-bold tracking-wide ${className}`} style={{ color: c.fg, background: c.bg }}>{status}</span>;
}

/** KPI card: name, value, status chip and the change against the comparison period. Click = the list behind it. */
export function KpiCard({ kpi, print = false }: { kpi: Kpi; print?: boolean }) {
  const [open, setOpen] = useState(false);
  const clickable = !!kpi.detail && !print;
  const d = kpi.delta;
  const color = !d || d.good == null ? "#4b5563" : d.good ? "#1e7b4f" : "#c0392b";
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 text-[11.5px] leading-tight text-[#4b5563]">{kpi.label}</span>
        <Chip status={kpi.status} />
      </div>
      <div className="mt-1 flex min-w-0 items-baseline gap-1.5">
        <span className="shrink-0 text-[24px] leading-none font-bold text-[#111827] tabular-nums">{kpi.value}</span>
        <span className="min-w-0 truncate text-[10.5px] text-[#6b7280]" title={kpi.sub}>{kpi.sub}</span>
      </div>
      <div className="mt-2 flex min-w-0 items-center gap-1 border-t border-[#eef0f3] pt-1.5 text-[10.5px] text-[#6b7280]">
        {d ? (
          <>
            {d.dir !== "flat" && <span style={{ color }} aria-hidden>{d.dir === "up" ? "▲" : "▼"}</span>}
            {d.dir === "flat" && <span aria-hidden>=</span>}
            <span className="shrink-0 font-bold" style={{ color: d.dir === "flat" ? "#4b5563" : color }}>{d.text}</span>
            <span className="min-w-0 truncate" title={`vs ${d.prev}`}>vs {d.prev}</span>
          </>
        ) : <span>No comparison</span>}
      </div>
    </>
  );
  return (
    <>
      {clickable
        ? <button type="button" onClick={() => setOpen(true)} className="block h-full w-full min-w-0 rounded-[6px] border border-[#dfe3ea] bg-white px-3 py-2.5 text-left transition hover:border-[#9aa6bb] hover:shadow-[0_1px_6px_rgba(16,33,58,0.08)] focus-visible:outline-2 focus-visible:outline-[#2c4f8f]" aria-label={`${kpi.label}: ${kpi.value}. Open the list`}>{body}</button>
        : <div className="h-full min-w-0 rounded-[6px] border border-[#dfe3ea] bg-white px-3 py-2.5">{body}</div>}
      {open && kpi.detail && <DetailModal detail={kpi.detail} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Chart card: title, legend, chart. Click the chart = the list behind it. */
export function ChartCard({ w, height = 150, print = false, tall = false }: { w: ChartWidget; height?: number; print?: boolean; tall?: boolean }) {
  const [open, setOpen] = useState(false);
  const clickable = !!w.detail && !print;
  return (
    <div className={`flex h-full min-w-0 flex-col rounded-[6px] border border-[#dfe3ea] bg-white px-3 pt-2.5 pb-2 ${tall ? "" : "min-h-[236px]"}`}>
      <div className="mb-1.5 flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <h4 className="text-[12.5px] leading-tight font-bold text-[#111827]">{w.title}</h4>
          {clickable && (
            <button type="button" onClick={() => setOpen(true)} className="shrink-0 rounded px-1 text-[10px] font-semibold text-[#2c4f8f] hover:bg-[#eef2f8]" aria-label={`Open the list behind ${w.title}`}>List</button>
          )}
        </div>
        {w.legend && (
          <Legend>
            {"text" in w.legend ? <span className="whitespace-nowrap">{w.legend.text}</span> : (
              <>
                <span className="flex items-center gap-1 whitespace-nowrap"><span className="size-2 rounded-[1px]" style={{ background: w.legend.color }} />{w.legend.cur}</span>
                <span className="flex items-center gap-1 whitespace-nowrap"><span className="h-[2px] w-3 bg-[#111827]" />{w.legend.prev}</span>
              </>
            )}
          </Legend>
        )}
      </div>
      <div className={`min-h-0 flex-1 ${clickable ? "cursor-pointer" : ""}`} onClick={clickable ? () => setOpen(true) : undefined}>
        <ChartView chart={w.chart} height={height} print={print} />
      </div>
      {open && w.detail && <DetailModal detail={w.detail} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function DetailModal({ detail, onClose }: { detail: Detail; onClose: () => void }) {
  const [q, setQ] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);
  const rows = filterItems(detail.rows, q, (r) => r.map(String).join(" "));
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[rgba(16,24,40,0.45)] p-4" onClick={onClose} role="presentation">
      <div role="dialog" aria-modal="true" aria-label={detail.title} className="flex max-h-[85vh] w-full max-w-[900px] flex-col overflow-hidden rounded-[10px] bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 border-b border-[#e5e7eb] bg-[#1c2b4a] px-5 py-3 text-white">
          <div className="min-w-0">
            <h3 className="text-[15px] font-bold">{detail.title}</h3>
            <p className="text-[11px] text-white/75">{detail.rows.length.toLocaleString("en-IN")} {detail.rows.length === 1 ? "row" : "rows"}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded px-2 py-1 text-[13px] font-semibold text-white/90 hover:bg-white/10" aria-label="Close">✕</button>
        </div>
        {(detail.note || detail.rows.length > 8) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eef0f3] px-5 py-2">
            {detail.note ? <p className="min-w-0 flex-1 text-[11.5px] text-[#4b5563]">{detail.note}</p> : <span />}
            {detail.rows.length > 8 && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" aria-label="Search the list" className="h-8 w-48 rounded-md border border-[#d1d5db] px-2 text-[12px] outline-none focus:border-[#2c4f8f]" />}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          {rows.length ? (
            <table className="w-full text-[12px]">
              <thead>
                <tr>{detail.columns.map((c) => <th key={c} className="sticky top-0 border-b border-[#e5e7eb] bg-[#f8fafc] px-3 py-2 text-left font-semibold whitespace-nowrap text-[#374151]">{c}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-b border-[#f1f3f5] hover:bg-[#f9fafb]">
                    {r.map((c, j) => <td key={j} className={`px-3 py-1.5 align-top ${typeof c === "number" ? "tabular-nums" : ""} ${j === 0 ? "font-medium text-[#111827]" : "text-[#374151]"}`}>{typeof c === "number" ? c.toLocaleString("en-IN") : c}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="px-5 py-10 text-center text-[13px] text-[#6b7280]">{q ? "Nothing matches the search." : "Nothing to list."}</p>}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- skeletons (same size as the real thing)

const pulse = "animate-pulse rounded bg-[#e9edf3]";
export function KpiSkeleton() {
  return (
    <div data-skeleton className="h-full min-h-[92px] rounded-[6px] border border-[#dfe3ea] bg-white px-3 py-2.5" aria-busy="true" aria-label="Loading">
      <div className="flex justify-between"><div className={`${pulse} h-3 w-28`} /><div className={`${pulse} h-3.5 w-11`} /></div>
      <div className={`${pulse} mt-2.5 h-6 w-20`} />
      <div className={`${pulse} mt-3 h-2.5 w-36`} />
    </div>
  );
}
export function ChartSkeleton({ title, tall = false }: { title?: string; tall?: boolean }) {
  return (
    <div data-skeleton className={`flex h-full flex-col rounded-[6px] border border-[#dfe3ea] bg-white px-3 pt-2.5 pb-3 ${tall ? "min-h-[300px]" : "min-h-[236px]"}`} aria-busy="true" aria-label={title ? `Loading ${title}` : "Loading"}>
      <div className="flex justify-between">{title ? <span className="text-[12.5px] font-bold text-[#111827]">{title}</span> : <div className={`${pulse} h-3.5 w-40`} />}<div className={`${pulse} h-3 w-24`} /></div>
      <div className="mt-4 flex flex-1 items-end gap-3 px-2">
        {[55, 80, 40, 95, 65, 30, 70].map((h, i) => <div key={i} className={`${pulse} flex-1`} style={{ height: `${h}%` }} />)}
      </div>
    </div>
  );
}
export function ChipSkeleton() {
  return <span data-skeleton className={`${pulse} inline-block h-[17px] w-12`} />;
}
