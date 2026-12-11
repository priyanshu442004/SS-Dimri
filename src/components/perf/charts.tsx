"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Chart, Series, Status } from "@/lib/perf/types";
import { STATUS_COLORS } from "@/lib/perf/types";

// The charts of the Daily Performance Report, drawn as plain SVG in the look of the client's wireframe:
// coloured bars = the selected period, a black tick = the comparison period.

const INK = "#1f2937";
const MUTED = "#6b7280";
const fmt = (v: number) => (Number.isInteger(v) ? v.toLocaleString("en-IN") : (Math.round(v * 10) / 10).toLocaleString("en-IN"));
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Width of the element, kept up to date. */
function useWidth<T extends HTMLElement>(initial = 560): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(160, Math.floor(el.clientWidth))));
    ro.observe(el);
    setW(Math.max(160, Math.floor(el.clientWidth)));
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function ChartView({ chart, height = 150, print = false }: { chart: Chart; height?: number; print?: boolean }) {
  switch (chart.type) {
    case "columns": return <Columns c={chart} h={height} print={print} />;
    case "stackedColumns": return <StackedColumns c={chart} h={height} />;
    case "hbars": return <HBars c={chart} />;
    case "stackedHbars": return <StackedHBars c={chart} />;
    case "donut": return <Donut c={chart} />;
    case "funnel": return <Funnel c={chart} />;
    case "gauge": return <Gauge c={chart} />;
    case "line": return <Line c={chart} h={height} />;
    case "heat": return <Heat c={chart} />;
    case "table": return <Table c={chart} />;
    case "empty": return <div className="flex h-full min-h-[120px] items-center justify-center px-4 text-center text-[12px] text-[#6b7280]">{chart.text}</div>;
  }
}

// ---------------------------------------------------------------- columns (one bar or a bar pair per category)

function Columns({ c, h, print }: { c: Extract<Chart, { type: "columns" }>; h: number; print: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const n = c.categories.length;
  const pair = c.series.length > 1;
  const minGroup = print ? 10 : pair ? 46 : 34;
  const pad = 6;
  const group = Math.max(minGroup, Math.min(140, (width - pad * 2) / Math.max(1, n)));
  const svgW = Math.max(width, group * n + pad * 2);
  const longest = Math.max(...c.categories.map((x) => Math.min(12, x.length)));
  const rotate = n > 1 && longest * 5.2 > group - 4;
  const top = 18;
  const bottom = rotate ? 44 : 22;
  const all = [...c.series.flatMap((s) => s.values), ...(c.ticks ?? []), ...(c.refLines ?? []).map((r) => r.value)];
  const max = Math.max(c.max ?? 0, ...all, 1) * 1.08;
  const y = (v: number) => top + h - (Math.max(0, v) / max) * h;
  const bw = pair ? Math.min(group * 0.32, 30) : Math.min(group * 0.46, 40);
  const labelled = c.labels ?? c.series.length - 1;
  const fontSize = group < 30 ? 8 : 10;
  return (
    <div ref={ref} className="w-full overflow-x-auto overflow-y-hidden">
      <svg width={svgW} height={top + h + bottom} role="img" aria-label="Column chart" className="block">
        <line x1={0} x2={svgW} y1={top + h} y2={top + h} stroke="#cbd2db" />
        {(c.refLines ?? []).map((r) => (
          <g key={r.label}>
            <line x1={0} x2={svgW} y1={y(r.value)} y2={y(r.value)} stroke="#d62828" strokeDasharray="4 3" strokeWidth={1.2} />
            <rect x={svgW - 52} y={y(r.value) - 13} width={50} height={11} fill="#fff" opacity={0.85} />
            <text x={svgW - 2} y={y(r.value) - 4} textAnchor="end" fontSize={9.5} fill="#d62828" fontWeight={600}>{r.label}</text>
          </g>
        ))}
        {c.categories.map((cat, i) => {
          const cx = pad + group * i + group / 2;
          const xs = pair ? [cx - bw * 0.95, cx - bw * 0.05] : [cx - bw / 2];
          const mainX = xs[Math.min(labelled, xs.length - 1)];
          const v = c.series[labelled]?.values[i] ?? 0;
          const tick = c.ticks?.[i];
          return (
            <g key={`${cat}-${i}`}>
              <title>{`${cat}: ${c.series.map((s) => `${s.name} ${fmt(s.values[i] ?? 0)}${c.unit && c.unit !== "%" ? ` ${c.unit}` : c.unit ?? ""}`).join(" · ")}${tick != null ? ` · comparison ${fmt(tick)}` : ""}`}</title>
              {c.series.map((s: Series, si) => {
                const val = s.values[i] ?? 0;
                return <rect key={s.name} x={xs[si]} y={y(val)} width={bw} height={Math.max(val > 0 ? 1 : 0, top + h - y(val))} fill={s.color} />;
              })}
              {tick != null && <line x1={mainX - 4} x2={mainX + bw + 4} y1={y(tick)} y2={y(tick)} stroke="#111827" strokeWidth={2.4} />}
              <text x={mainX + bw / 2} y={Math.min(y(v), tick != null ? y(tick) : y(v)) - 4} textAnchor="middle" fontSize={fontSize} fontWeight={700} fill={INK}>{fmt(v)}</text>
              {rotate
                ? <text transform={`translate(${cx + 3},${top + h + 10}) rotate(-38)`} textAnchor="end" fontSize={fontSize} fill={MUTED}>{short(cat, 12)}</text>
                : <text x={cx} y={top + h + 15} textAnchor="middle" fontSize={10} fill={MUTED}>{short(cat, Math.max(6, Math.floor(group / 6)))}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- stacked columns (with the legend on the right)

function StackedColumns({ c, h }: { c: Extract<Chart, { type: "stackedColumns" }>; h: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const legendW = 92;
  const plotW = Math.max(120, width - legendW);
  const n = c.categories.length;
  const group = plotW / Math.max(1, n);
  const totals = c.categories.map((_, i) => c.stacks.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const max = Math.max(...totals, ...(c.ticks ?? []), 1) * 1.12;
  const top = 18;
  const y = (v: number) => top + h - (v / max) * h;
  const bw = Math.min(group * 0.42, 46);
  return (
    <div ref={ref} className="w-full">
      <svg width={width} height={top + h + 24} role="img" aria-label="Stacked column chart" className="block">
        <line x1={0} x2={plotW} y1={top + h} y2={top + h} stroke="#cbd2db" />
        {c.categories.map((cat, i) => {
          const cx = group * i + group / 2;
          let acc = 0;
          return (
            <g key={cat}>
              <title>{`${cat}: ${c.stacks.map((s) => `${s.name} ${fmt(s.values[i] ?? 0)}`).join(" · ")}${c.ticks ? ` · comparison ${fmt(c.ticks[i])}` : ""}`}</title>
              {c.stacks.map((s) => {
                const v = s.values[i] ?? 0;
                const y0 = y(acc + v);
                const hh = y(acc) - y0;
                acc += v;
                return <rect key={s.name} x={cx - bw / 2} y={y0} width={bw} height={hh} fill={s.color} />;
              })}
              {c.ticks && <line x1={cx - bw / 2 - 5} x2={cx + bw / 2 + 5} y1={y(c.ticks[i])} y2={y(c.ticks[i])} stroke="#111827" strokeWidth={2.4} />}
              <text x={cx} y={Math.min(y(totals[i]), c.ticks ? y(c.ticks[i]) : y(totals[i])) - 4} textAnchor="middle" fontSize={10} fontWeight={700} fill={INK}>{fmt(totals[i])}</text>
              <text x={cx} y={top + h + 15} textAnchor="middle" fontSize={10} fill={MUTED}>{short(cat, 16)}</text>
            </g>
          );
        })}
        {[...c.stacks].reverse().map((s, i) => (
          <g key={s.name} transform={`translate(${plotW + 12},${top + 4 + i * 15})`}>
            <rect width={9} height={9} fill={s.color} rx={1.5} />
            <text x={14} y={8.5} fontSize={10} fill={INK}>{s.name}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- horizontal bars

function HBars({ c }: { c: Extract<Chart, { type: "hbars" }> }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const labelW = Math.min(150, Math.max(90, width * 0.3));
  const valueW = 46;
  const plot = Math.max(60, width - labelW - valueW);
  const max = Math.max(...c.values, ...(c.ticks ?? []), 1);
  const row = 19;
  const x = (v: number) => labelW + (Math.max(0, v) / max) * plot;
  return (
    <div ref={ref} className="w-full">
      <svg width={width} height={c.categories.length * row + 6} role="img" aria-label="Bar chart" className="block">
        {c.categories.map((cat, i) => {
          const yy = 4 + i * row;
          const v = c.values[i];
          const t = c.ticks?.[i];
          return (
            <g key={`${cat}-${i}`}>
              <title>{`${cat}: ${fmt(v)}${c.unit ? ` ${c.unit}` : ""}${t != null ? ` · comparison ${fmt(t)}` : ""}`}</title>
              <text x={labelW - 8} y={yy + 10} textAnchor="end" fontSize={10} fill={MUTED}>{short(cat, Math.floor(labelW / 5.6))}</text>
              <rect x={labelW} y={yy + 2} width={Math.max(v > 0 ? 1 : 0, x(v) - labelW)} height={10} fill={c.color} rx={1} />
              {t != null && <line x1={x(t)} x2={x(t)} y1={yy - 1} y2={yy + 15} stroke="#111827" strokeWidth={2.2} />}
              <text x={Math.max(x(v), t != null ? x(t) : 0) + 6} y={yy + 10.5} fontSize={10} fontWeight={700} fill={INK}>{fmt(v)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function StackedHBars({ c }: { c: Extract<Chart, { type: "stackedHbars" }> }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const labelW = Math.min(150, Math.max(84, width * 0.24));
  const legendW = 82;
  const plot = Math.max(60, width - labelW - legendW - 34);
  const totals = c.categories.map((_, i) => c.stacks.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const max = Math.max(...totals, ...(c.ticks ?? []), 1);
  const row = c.categories.length > 6 ? 18 : 22;
  const x = (v: number) => labelW + (v / max) * plot;
  const height = Math.max(c.categories.length * row + 8, c.stacks.length * 15 + 10);
  return (
    <div ref={ref} className="w-full">
      <svg width={width} height={height} role="img" aria-label="Stacked bar chart" className="block">
        {c.categories.map((cat, i) => {
          const yy = 4 + i * row;
          let acc = 0;
          const t = c.ticks?.[i];
          return (
            <g key={cat}>
              <title>{`${cat}: ${c.stacks.map((s) => `${s.name} ${fmt(s.values[i] ?? 0)}`).join(" · ")}${t != null ? ` · comparison ${fmt(t)}` : ""}`}</title>
              <text x={labelW - 8} y={yy + 11} textAnchor="end" fontSize={10} fill={MUTED}>{short(cat, Math.floor(labelW / 5.6))}</text>
              {c.stacks.map((s) => {
                const v = s.values[i] ?? 0;
                const x0 = x(acc);
                acc += v;
                return <rect key={s.name} x={x0} y={yy + 2} width={Math.max(0, x(acc) - x0)} height={11} fill={s.color} />;
              })}
              {t != null && <line x1={x(t)} x2={x(t)} y1={yy - 1} y2={yy + 16} stroke="#111827" strokeWidth={2.2} />}
              <text x={Math.max(x(totals[i]), t != null ? x(t) : 0) + 6} y={yy + 11.5} fontSize={10} fontWeight={700} fill={INK}>{fmt(totals[i])}</text>
            </g>
          );
        })}
        {c.stacks.map((s, i) => (
          <g key={s.name} transform={`translate(${width - legendW},${8 + i * 15})`}>
            <rect width={9} height={9} fill={s.color} rx={1.5} />
            <text x={14} y={8.5} fontSize={10} fill={INK}>{short(s.name, 11)}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- donut

function Donut({ c }: { c: Extract<Chart, { type: "donut" }> }) {
  const total = c.slices.reduce((a, s) => a + s.value, 0) || 1;
  const r = c.pie ? 31 : 44;
  const circ = 2 * Math.PI * r;
  const lens = c.slices.map((s) => (s.value / total) * circ);
  const offs = lens.map((_, i) => lens.slice(0, i).reduce((a, b) => a + b, 0));
  return (
    <div className="flex w-full items-center gap-4">
      <svg width={124} height={124} viewBox="0 0 124 124" role="img" aria-label="Donut chart" className="shrink-0">
        <g transform="rotate(-90 62 62)">
          {c.slices.map((s, i) => (
            <circle key={s.label} cx={62} cy={62} r={r} fill="none" stroke={s.color} strokeWidth={c.pie ? 62 : 20} strokeDasharray={`${lens[i]} ${circ - lens[i]}`} strokeDashoffset={-offs[i]}><title>{`${s.label}: ${Math.round((s.value / total) * 100)}%`}</title></circle>
          ))}
        </g>
        {!c.pie && <text x={62} y={c.center.length > 7 ? 63 : 64} textAnchor="middle" fontSize={c.center.length > 7 ? 13 : 16} fontWeight={700} fill={INK}>{c.center}</text>}
        {!c.pie && <text x={62} y={78} textAnchor="middle" fontSize={9} fill={MUTED}>{c.centerSub}</text>}
      </svg>
      <ul className="min-w-0 flex-1 space-y-1.5 text-[11px]">
        {c.slices.map((s, i) => {
          const share = Math.round((s.value / total) * 100);
          return (
            <li key={s.label} className="flex items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: s.color }} />
              <span className="min-w-0 flex-1 truncate text-[#1f2937]">{s.label} {c.valueText?.[i] ?? `${share}%`}</span>
              {s.deltaText != null && <span className="shrink-0 tabular-nums text-[#374151]">{s.up == null ? "=" : s.up ? "▲" : "▼"} {s.deltaText}</span>}
              {s.deltaText == null && s.deltaPts != null && <span className="shrink-0 tabular-nums text-[#374151]">{s.deltaPts === 0 ? "= 0" : `${s.deltaPts > 0 ? "▲" : "▼"} ${Math.abs(s.deltaPts)}${c.percentCenter ? ` ${Math.abs(s.deltaPts) === 1 ? "pt" : "pts"}` : ""}`}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- funnel

function Funnel({ c }: { c: Extract<Chart, { type: "funnel" }> }) {
  const max = Math.max(...c.stages.map((s) => s.value), 1);
  const shades = c.shades ?? ["#6b4a9b", "#8d6bbd", "#b39ad6"];
  return (
    <div className="flex w-full flex-col gap-2 py-2">
      {c.stages.map((s, i) => (
        <div key={s.label} className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 justify-center">
            <div className="flex h-[26px] items-center justify-center rounded-[2px] px-2 text-[11px] font-bold whitespace-nowrap text-white" style={{ width: `${Math.max(34, (s.value / max) * 100)}%`, background: shades[i % 3] }} title={`${s.label}: ${s.value} (comparison ${s.prev})`}>
              {s.label}: {fmt(s.value)}
            </div>
          </div>
          <span className="w-14 shrink-0 text-right text-[11px] text-[#6b7280]">{c.prevLabel ?? "Prev"} {fmt(s.prev)}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- gauge

function Gauge({ c }: { c: Extract<Chart, { type: "gauge" }> }) {
  if (c.bands) return <BandGauge c={c} />;
  const scale = 120;
  const v = c.value;
  const a = (p: number) => Math.PI * (1 - Math.min(scale, Math.max(0, p)) / scale);
  const pt = (p: number, r: number) => [100 + r * Math.cos(a(p)), 100 - r * Math.sin(a(p))];
  const arc = (from: number, to: number, r: number) => { const [x1, y1] = pt(from, r); const [x2, y2] = pt(to, r); return `M ${x1} ${y1} A ${r} ${r} 0 0 1 ${x2} ${y2}`; };
  const status: Status = v == null ? "TREND" : v > 110 ? "BAD" : v > 100 ? "WATCH" : v >= 80 ? "GOOD" : v >= 60 ? "WATCH" : "BAD";
  return (
    <div className="flex w-full justify-center">
      <svg width={220} height={130} viewBox="0 0 200 122" role="img" aria-label="Gauge">
        <path d={arc(0, scale, 78)} stroke="#e5e7eb" strokeWidth={18} fill="none" />
        {v != null && v > 0 && <path d={arc(0, v, 78)} stroke={STATUS_COLORS[status].fg} strokeWidth={18} fill="none" />}
        {c.limits.map((l) => { const [x1, y1] = pt(l, 66); const [x2, y2] = pt(l, 92); const [tx, ty] = pt(l, 104); return <g key={l}><line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#d62828" strokeWidth={2} strokeDasharray="3 2" /><text x={tx} y={ty} fontSize={9} textAnchor="middle" fill="#d62828">{l}%</text></g>; })}
        <text x={100} y={96} textAnchor="middle" fontSize={26} fontWeight={700} fill={INK}>{v == null ? "—" : `${v}%`}</text>
        <text x={100} y={114} textAnchor="middle" fontSize={9.5} fill={MUTED}>recorded ÷ available</text>
      </svg>
    </div>
  );
}

/** Gauge in coloured bands (red / amber / green / amber) with the needle and the comparison as a dotted marker. */
function BandGauge({ c }: { c: Extract<Chart, { type: "gauge" }> }) {
  const bands = c.bands!;
  const scale = Math.max(100, bands[bands.length - 1].to, Math.min(150, Math.ceil(((c.value ?? 0) + 5) / 10) * 10));
  const a = (p: number) => Math.PI * (1 - Math.min(scale, Math.max(0, p)) / scale);
  const pt = (p: number, r: number) => [110 + r * Math.cos(a(p)), 108 - r * Math.sin(a(p))];
  const arc = (from: number, to: number, r: number) => { const [x1, y1] = pt(from, r); const [x2, y2] = pt(to, r); return `M ${x1} ${y1} A ${r} ${r} 0 0 1 ${x2} ${y2}`; };
  let from = 0;
  const segs = bands.map((b) => { const seg = { from, to: b.to, color: b.color }; from = b.to; return seg; });
  if (from < scale) segs.push({ from, to: scale, color: "#f3b4b4" });
  const v = c.value;
  const [nx, ny] = pt(v ?? 0, 70);
  return (
    <div className="flex w-full flex-col items-center">
      <svg width="100%" height={150} viewBox="0 0 220 140" role="img" aria-label="Gauge" className="max-w-[300px]">
        {segs.map((sg) => <path key={sg.from} d={arc(sg.from, sg.to, 72)} stroke={sg.color} strokeWidth={30} fill="none" />)}
        {[0, ...bands.map((b) => b.to)].map((l) => { const [tx, ty] = pt(l, 98); return <text key={l} x={tx} y={ty} fontSize={8} textAnchor="middle" fill={MUTED}>{l === 0 ? "0" : `${l}%`}</text>; })}
        {c.prev != null && (() => { const [x1, y1] = pt(c.prev, 50); const [x2, y2] = pt(c.prev, 92); return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#111827" strokeWidth={1.6} strokeDasharray="2 2" />; })()}
        {v != null && <line x1={110} y1={108} x2={nx} y2={ny} stroke="#111827" strokeWidth={2.4} strokeLinecap="round" />}
        <circle cx={110} cy={108} r={4} fill="#111827" />
        <text x={110} y={130} textAnchor="middle" fontSize={17} fontWeight={700} fill={INK}>{v == null ? "—" : `${v}%`}</text>
      </svg>
      {c.caption && <p className="-mt-1 text-center text-[10px] text-[#6b7280]">{c.caption}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- line

function Line({ c, h }: { c: Extract<Chart, { type: "line" }>; h: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const vals = c.points.flatMap((p) => [p.value, p.prev ?? null]).filter((v): v is number => v != null);
  const max = Math.max(c.max ?? 0, ...vals, 1) * 1.1;
  const top = 16;
  const left = 10;
  const step = (width - left * 2) / Math.max(1, c.points.length - 1);
  const x = (i: number) => left + i * step;
  const y = (v: number) => top + h - (v / max) * h;
  const segs: string[] = [];
  let cur = "";
  c.points.forEach((p, i) => { if (p.value == null) { if (cur) segs.push(cur); cur = ""; } else cur += `${cur ? " L" : "M"} ${x(i)} ${y(p.value)}`; });
  if (cur) segs.push(cur);
  const prevSegs: string[] = [];
  let pc = "";
  c.points.forEach((p, i) => { if (p.prev == null) { if (pc) prevSegs.push(pc); pc = ""; } else pc += `${pc ? " L" : "M"} ${x(i)} ${y(p.prev)}`; });
  if (pc) prevSegs.push(pc);
  return (
    <div ref={ref} className="w-full">
      <svg width={width} height={top + h + 22} role="img" aria-label="Line chart" className="block">
        <line x1={0} x2={width} y1={top + h} y2={top + h} stroke="#cbd2db" />
        {prevSegs.map((d) => <path key={`p${d}`} d={d} fill="none" stroke={c.prevColor ?? "#6b7280"} strokeWidth={1.5} strokeDasharray="4 3" />)}
        {segs.map((d) => <path key={d} d={d} fill="none" stroke={c.color} strokeWidth={2.2} />)}
        {c.points.map((p, i) => (
          <g key={`${p.label}-${i}`}>
            <title>{`${p.label}: ${p.value == null ? "no data" : fmt(p.value)}${p.prev != null ? ` · comparison ${fmt(p.prev)}` : ""}`}</title>
            {p.value != null && <><circle cx={x(i)} cy={y(p.value)} r={3.5} fill={c.color} /><text x={x(i)} y={y(p.value) - 7} textAnchor="middle" fontSize={10} fontWeight={700} fill={INK}>{fmt(p.value)}{c.unit === "%" ? "%" : ""}</text></>}
            {p.value == null && <text x={x(i)} y={top + h - 6} textAnchor="middle" fontSize={9} fill="#9ca3af">no data</text>}
            <text x={x(i)} y={top + h + 15} textAnchor={i === 0 ? "start" : i === c.points.length - 1 ? "end" : "middle"} fontSize={10} fill={MUTED}>{p.label}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- heat map

function Heat({ c }: { c: Extract<Chart, { type: "heat" }> }) {
  const max = Math.max(1, ...c.values.flat().map((v) => v ?? 0));
  const cell = (v: number | null) => {
    if (c.mode === "missing") return v == null ? "#f3f4f6" : v ? "#e05252" : "#cdebd9";
    if (c.mode === "calendar") return v == null ? "#ffffff" : v === 1 ? "#f6a5a5" : v === 2 ? "#d6d9de" : v === 3 ? "#eef0f3" : "#bfeccb";
    if (v == null || v === 0) return "#f5f6f8";
    const t = Math.min(1, v / max);
    return `rgba(${c.rgb ?? "44,79,143"},${0.12 + t * 0.8})`;
  };
  return (
    <div className="max-h-[420px] w-full overflow-auto">
      <table className="w-full border-separate border-spacing-[2px] text-[10px]">
        <thead>
          <tr>
            <th className="sticky top-0 left-0 z-10 bg-white" />
            {c.cols.map((h) => <th key={h} className="sticky top-0 bg-white px-0.5 font-normal whitespace-nowrap text-[#6b7280]">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {c.rows.map((r, i) => (
            <tr key={`${r}-${i}`}>
              <td className="sticky left-0 bg-white pr-2 text-right whitespace-nowrap text-[#374151]">{r}</td>
              {c.values[i].map((v, j) => (
                <td key={j} className={`h-[18px] min-w-[20px] rounded-[2px] text-center ${c.mode === "calendar" ? "border border-white" : ""}`} style={{ background: cell(v), color: c.mode === "scale" && v != null && v / max > 0.55 ? "#fff" : "#1f2937" }} title={`${r} · ${c.cols[j]}: ${c.mode === "calendar" ? (v == null ? "not marked present" : ["timesheet filed", "present, no timesheet", "leave / off", "today, day not over"][v]) : c.mode === "missing" ? (v == null ? "not present" : v ? "present, no timesheet" : "timesheet filled") : `${fmt(v ?? 0)} ${c.unit ?? ""}`}`}>
                  {c.mode === "scale" && v ? fmt(v) : ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- table

function Table({ c }: { c: Extract<Chart, { type: "table" }> }) {
  return (
    <div className="max-h-[420px] w-full overflow-auto">
      <table className="w-full text-[11px]">
        <thead>
          <tr>{c.columns.map((h, i) => <th key={h} className={`sticky top-0 border-b border-[#e5e7eb] bg-white px-2 py-1.5 font-semibold text-[#374151] ${i ? "text-center" : "text-left"}`}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {c.rows.map((r, i) => (
            <tr key={i} className="border-b border-[#f1f3f5]">
              {r.cells.map((v, j) => {
                const tone = r.tones[j];
                return <td key={j} className={`px-2 py-1 ${j ? "text-center tabular-nums" : "text-left"} ${j === 0 ? "max-w-[220px] truncate" : ""}`} style={tone ? { background: STATUS_COLORS[tone].bg, color: STATUS_COLORS[tone].fg, fontWeight: 600 } : undefined} title={String(v)}>{v}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Legend({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-0.5 text-[10px] text-[#6b7280]">{children}</div>;
}
