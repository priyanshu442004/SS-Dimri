"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { DIMENSIONS, PERIOD_KEYS, PERIOD_LABELS, type DimKey, type PeriodKey } from "@/lib/perf/period";
import { DIM_COLORS } from "@/lib/perf/types";

const BASE = "/new/dashboard";
const query = (p: { period: PeriodKey; from?: string; to?: string; dim: DimKey }) => {
  const q = new URLSearchParams();
  if (p.period !== "today") q.set("period", p.period);
  if (p.period === "custom" && p.from && p.to) { q.set("from", p.from); q.set("to", p.to); }
  if (p.dim !== "all") q.set("dim", p.dim);
  const s = q.toString();
  return s ? `${BASE}?${s}` : BASE;
};

/** Period and dimension filters and the comparison label (wireframe items 1–3). */
export function FilterBar({ period, from, to, dim, today, compare, print = false }: { period: PeriodKey; from: string; to: string; dim: DimKey; today: string; compare: { cur: string; prev: string }; print?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [custom, setCustom] = useState(period === "custom");
  const [f, setF] = useState(from);
  const [t, setT] = useState(to);
  const go = (p: { period: PeriodKey; from?: string; to?: string; dim: DimKey }) => start(() => router.push(query(p), { scroll: false }));
  const seg = (active: boolean) => `h-[34px] rounded-[6px] border px-3 text-[12.5px] font-medium whitespace-nowrap transition ${active ? "border-[#1c2b4a] bg-[#1c2b4a] text-white" : "border-[#d3d8e0] bg-white text-[#1f2937] hover:border-[#9aa6bb]"} disabled:cursor-default`;
  return (
    <div className={`flex flex-wrap items-end gap-x-5 gap-y-3 border-b border-[#e3e6ec] bg-white px-5 py-3 ${pending ? "opacity-80" : ""}`} aria-busy={pending}>
      <div className="min-w-0">
        <div className="mb-1.5 text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">PERIOD</div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Period">
          {PERIOD_KEYS.map((k) => (
            <button key={k} type="button" disabled={print} aria-pressed={k === "custom" ? custom || period === "custom" : period === k && !custom}
              className={seg(k === "custom" ? custom || period === "custom" : period === k && !custom)}
              onClick={() => (k === "custom" ? setCustom(true) : (setCustom(false), go({ period: k, dim })))}>
              {PERIOD_LABELS[k]}
            </button>
          ))}
          {custom && !print && (
            <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (f && t) go({ period: "custom", from: f, to: t, dim }); }}>
              <label className="sr-only" htmlFor="perf-from">From</label>
              <input id="perf-from" type="date" value={f} max={today} onChange={(e) => setF(e.target.value)} required className="h-[34px] rounded-[6px] border border-[#d3d8e0] px-2 text-[12px]" />
              <span className="text-[12px] text-[#6b7280]">to</span>
              <label className="sr-only" htmlFor="perf-to">To</label>
              <input id="perf-to" type="date" value={t} max={today} onChange={(e) => setT(e.target.value)} required className="h-[34px] rounded-[6px] border border-[#d3d8e0] px-2 text-[12px]" />
              <button type="submit" className="h-[34px] rounded-[6px] bg-[#2f6fe4] px-3 text-[12.5px] font-semibold text-white hover:bg-[#245bc0]">Apply</button>
            </form>
          )}
        </div>
      </div>
      <div className="min-w-0">
        <div className="mb-1.5 text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">DIMENSION</div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Dimension">
          <button type="button" disabled={print} aria-pressed={dim === "all"} onClick={() => go({ period, from, to, dim: "all" })}
            className={`h-[34px] rounded-full border px-4 text-[12.5px] font-semibold whitespace-nowrap ${dim === "all" ? "border-[#1c2b4a] bg-[#1c2b4a] text-white" : "border-[#d3d8e0] bg-white text-[#1f2937] hover:border-[#9aa6bb]"}`}>
            All Dimensions
          </button>
          {DIMENSIONS.map((d) => {
            const c = DIM_COLORS[d.key];
            const on = dim === d.key;
            return (
              <button key={d.key} type="button" disabled={print} aria-pressed={on} onClick={() => go({ period, from, to, dim: d.key })}
                className="h-[34px] rounded-full border-[1.5px] px-3 text-[12.5px] font-medium whitespace-nowrap transition"
                style={{ borderColor: c.main, color: on ? "#fff" : c.main, background: on ? c.main : "#fff" }}>
                {d.key}&nbsp;&nbsp;{d.name}
              </button>
            );
          })}
        </div>
      </div>
      <div className="ml-auto min-w-0">
        <div className="mb-1.5 text-right text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">COMPARISON</div>
        <div className="flex h-[34px] items-center justify-center gap-3 rounded-[6px] bg-[#f1f3f6] px-4 text-[12.5px] font-semibold whitespace-nowrap text-[#111827]">
          <span>{compare.cur}</span><span className="font-normal text-[#6b7280]">vs</span><span>{compare.prev}</span>
        </div>
      </div>
    </div>
  );
}

/** Refresh (recalculates everything from the database) and Export PDF. */
export function HeaderActions({ pdfHref }: { pdfHref: string }) {
  const [busy, setBusy] = useState<"idle" | "pdf" | "error">("idle");
  const exportPdf = async () => {
    setBusy("pdf");
    try {
      const res = await fetch(pdfHref, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "Daily_Performance_Report.pdf";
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
    <div className="flex items-center gap-2">
      <button type="button" onClick={() => window.location.reload()} className="h-[32px] rounded-full border border-white/60 px-5 text-[12.5px] font-medium text-white transition hover:bg-white/10" title="Recalculate every figure from the database">Refresh</button>
      <button type="button" onClick={exportPdf} disabled={busy === "pdf"} className="h-[32px] min-w-[112px] rounded-full bg-[#2f6fe4] px-5 text-[12.5px] font-semibold text-white transition hover:bg-[#245bc0] disabled:opacity-70">
        {busy === "pdf" ? "Preparing…" : busy === "error" ? "Try again" : "Export PDF"}
      </button>
    </div>
  );
}
