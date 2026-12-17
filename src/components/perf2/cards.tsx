"use client";

import { useState, type ReactNode } from "react";
import type { ChartWidget, Kpi, Status } from "@/lib/perf/types";
import { STATUS_COLORS } from "@/lib/perf/types";
import { ChartView, Legend, isRows, naturalHeight } from "@/components/perf/charts";
import { DetailModal } from "@/components/perf/cards";

// KPI cards (status colour bar on the left, sparkline on the right) and chart cards of /new/dashboard2.

export const BAR: Record<Status, string> = { GOOD: "#22a06b", WATCH: "#f5a524", BAD: "#e5484d", TREND: "#9ca3af" };

export function Chip2({ status }: { status: Status }) {
  const c = STATUS_COLORS[status];
  return <span className="inline-flex h-[16px] shrink-0 items-center rounded-[3px] px-1.5 text-[9px] font-bold tracking-wide" style={{ color: c.fg, background: c.bg }}>{status}</span>;
}

export function KpiCard2({ kpi, spark, print = false }: { kpi: Kpi; spark: ReactNode; print?: boolean }) {
  const [open, setOpen] = useState(false);
  const clickable = !!kpi.detail && !print;
  const d = kpi.delta;
  const color = !d || d.good == null ? "#4b5563" : d.good ? "#1e9e5a" : "#d92d20";
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 truncate text-[11.5px] leading-tight text-[#4b5563]" title={kpi.label}>{kpi.label}</span>
        <Chip2 status={kpi.status} />
      </div>
      <div className="mt-1 flex min-w-0 items-end justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-1.5 overflow-hidden">
          <span className={`shrink-0 leading-[1.15] font-bold whitespace-nowrap text-[#111827] tabular-nums ${/\d/.test(kpi.value) || kpi.value === "—" ? "text-[19px] sm:text-[23px]" : "text-[16px] sm:text-[18px]"}`} data-value title={kpi.value}>{kpi.value}</span>
          <span className="min-w-0 truncate text-[10px] text-[#6b7280]" title={kpi.sub}>{kpi.sub}</span>
        </div>
        <div className="shrink-0">{spark}</div>
      </div>
      <div className="mt-1.5 flex min-w-0 items-center gap-1 text-[10px] text-[#6b7280]">
        {d ? (
          <>
            {d.dir !== "flat" ? <span style={{ color }} aria-hidden>{d.dir === "up" ? "▲" : "▼"}</span> : <span aria-hidden>=</span>}
            <span className="shrink-0 font-bold" style={{ color: d.dir === "flat" ? "#4b5563" : color }}>{d.text}</span>
            <span className="min-w-0 truncate" title={`vs ${d.prev}`}>vs {d.prev}</span>
          </>
        ) : <span>No comparison</span>}
      </div>
    </>
  );
  const cls = "relative flex h-full w-full min-w-0 flex-col justify-start overflow-hidden rounded-[8px] border border-[#e3e7ef] bg-white py-2 pr-2.5 pl-3.5 text-left";
  return (
    <>
      {clickable
        ? <button type="button" onClick={() => setOpen(true)} className={`${cls} transition hover:shadow-[0_2px_8px_rgba(16,24,64,0.1)] focus-visible:outline-2 focus-visible:outline-[#3b5bf6]`} aria-label={`${kpi.label}: ${kpi.value}. Open the list`} data-kpi={kpi.key}><span className="absolute inset-y-0 left-0 w-[4px]" style={{ background: BAR[kpi.status] }} aria-hidden />{body}</button>
        : <div className={cls} data-kpi={kpi.key}><span className="absolute inset-y-0 left-0 w-[4px]" style={{ background: BAR[kpi.status] }} aria-hidden />{body}</div>}
      {open && kpi.detail && <DetailModal detail={kpi.detail} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A small line of the KPI over the last seven periods; the dot is the current period, in its status colour. */
export function Sparkline({ values, status }: { values: (number | null)[]; status: Status }) {
  const pts = values.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v != null && Number.isFinite(p.v));
  const w = 64;
  const h = 24;
  if (pts.length < 2) return <svg width={w} height={h} aria-hidden><line x1={2} x2={w - 4} y1={h / 2} y2={h / 2} stroke="#e5e7eb" strokeWidth={1.5} /></svg>;
  const min = Math.min(...pts.map((p) => p.v));
  const max = Math.max(...pts.map((p) => p.v));
  const x = (i: number) => 2 + (i / (values.length - 1)) * (w - 7);
  const y = (v: number) => (max === min ? h / 2 : 3 + (1 - (v - min) / (max - min)) * (h - 6));
  const d = pts.map((p, k) => `${k ? "L" : "M"} ${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  return (
    <svg width={w} height={h} role="img" aria-label={`Last ${values.length} periods: ${values.map((v) => (v == null ? "–" : v)).join(", ")}`}>
      <path d={d} fill="none" stroke="#a8b5f8" strokeWidth={1.4} />
      <circle cx={x(last.i)} cy={y(last.v)} r={2.8} fill={BAR[status] === "#9ca3af" ? "#6b7280" : BAR[status]} />
    </svg>
  );
}

/** accent: the colour of the bar on the left (View 1: the dimension's colour). The chart fills the card. */
export function ChartCard2({ w, print = false, accent = "#3b5bf6" }: { w: ChartWidget; print?: boolean; accent?: string }) {
  const [open, setOpen] = useState(false);
  const clickable = !!w.detail && !print;
  return (
    <div className="relative flex h-full min-h-[236px] min-w-0 flex-col overflow-hidden rounded-[8px] border border-[#e3e7ef] bg-white py-2.5 pr-3 pl-4" data-chart={w.title} data-tall={naturalHeight(w.chart, print) > 300 ? "" : undefined}>
      <span className="absolute inset-y-0 left-0 w-[4px]" style={{ background: accent }} aria-hidden />
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <h4 className="text-[12.5px] leading-tight font-bold text-[#111827]">{w.title}</h4>
          {clickable && <button type="button" onClick={() => setOpen(true)} className="shrink-0 rounded px-1 text-[10px] font-semibold hover:bg-[#eef1ff]" style={{ color: accent }} aria-label={`Open the list behind ${w.title}`}>List</button>}
        </div>
        {w.legend && w.chart.type !== "empty" && (
          <Legend>
            {"text" in w.legend ? <span className="whitespace-nowrap">{w.legend.text}</span> : (
              <>
                <span className="flex items-center gap-1 whitespace-nowrap"><span className="size-2 rounded-[1px]" style={{ background: w.legend.color }} />{w.legend.cur}</span>
                <span className="flex items-center gap-1 whitespace-nowrap"><span className={isRows(w.chart) ? "h-2.5 w-[2px] bg-[#111827]" : "h-[2px] w-3 bg-[#111827]"} />{w.legend.prev}</span>
              </>
            )}
          </Legend>
        )}
      </div>
      <SeriesKey w={w} />
      <div className={`flex flex-1 flex-col ${clickable ? "cursor-pointer" : ""}`} onClick={clickable ? () => setOpen(true) : undefined}>
        <ChartView chart={w.chart} print={print} />
      </div>
      {open && w.detail && <DetailModal detail={w.detail} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** The series key under the title (e.g. ■ Available ■ Recorded), as in the design. */
function SeriesKey({ w }: { w: ChartWidget }) {
  const c = w.chart;
  const items = c.type === "columns" && c.series.length > 1 ? c.series.map((s) => ({ name: s.name, color: s.color }))
    : c.type === "stackedColumns" || c.type === "stackedHbars" ? c.stacks.map((s) => ({ name: s.name, color: s.color }))
    : c.type === "heat" && c.mode === "calendar" ? [{ name: "Filed", color: "#bfeccb" }, { name: "Missing", color: "#f6a5a5" }, { name: "Leave / off", color: "#d6d9de" }]
        : [];
  if (!items.length) return null;
  return (
    <div className="mb-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-[#4b5563]">
      {items.map((s) => <span key={s.name} className="flex items-center gap-1"><span className="size-2 rounded-[1px]" style={{ background: s.color }} />{s.name}</span>)}
    </div>
  );
}
