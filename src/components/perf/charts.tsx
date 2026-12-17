"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Chart, Series, Status } from "@/lib/perf/types";
import { STATUS_COLORS } from "@/lib/perf/types";

// The charts of the Daily Performance Report, drawn as plain SVG in the look of the client's wireframe:
// coloured bars = the selected period, a black tick = the comparison period.
// Every chart fills its card (17 Dec 2026): ChartView reserves the height the data needs (naturalHeight) and the
// drawing then takes the whole space the card has, so a row of cards has no empty halves and nothing scrolls
// sideways. A comparison of 0 draws no tick, and a value of 0 draws no bar, only a grey "0".

const INK = "#1f2937";
const MUTED = "#6b7280";
const TICK = "#111827";
const CHAR = 5.7; // average width of a character at 10px
const fmt = (v: number) => (Number.isInteger(v) ? v.toLocaleString("en-IN") : (Math.round(v * 10) / 10).toLocaleString("en-IN"));
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);
/** White outline behind a label, so a line crossing it never strikes it through. */
const HALO = { paintOrder: "stroke", stroke: "#fff", strokeWidth: 3, strokeLinejoin: "round" } as const;

/** A label on at most two lines of n characters, broken at spaces. */
function twoLines(s: string, n: number): string[] {
  if (s.length <= n) return [s];
  const words = s.split(" ");
  let a = words.shift()!;
  while (words.length && `${a} ${words[0]}`.length <= n) a = `${a} ${words.shift()}`;
  return words.length ? [short(a, n), short(words.join(" "), n)] : [short(a, n)];
}

/** More bars than this are drawn as rows (name, bar, figure), which stay readable for a whole team. */
const MAX_COLUMNS = 8;
export const isRows = (c: Chart) => c.type === "hbars" || c.type === "stackedHbars" || (c.type === "columns" && c.categories.length > MAX_COLUMNS);

/** The least height a chart needs to be readable; it grows with its card. */
export function naturalHeight(c: Chart, print: boolean): number {
  switch (c.type) {
    case "columns": return isRows(c) ? c.categories.length * 14.5 + (c.refLines?.length ? 16 : 4) : 170;
    case "stackedColumns": case "line": return 170;
    case "hbars": return Math.max(130, c.categories.length * 18);
    case "stackedHbars": return Math.max(130, c.categories.length * 24);
    case "donut": return Math.max(140, c.slices.length * 22);
    case "funnel": return 130;
    case "gauge": return c.bands ? 165 + (c.dist ? c.dist.length * 24 + 30 : 0) : 135;
    case "heat": return Math.max(60, c.rows.length * 15 + 20);
    case "table": {
      if (c.rows.length > 10 && !c.scroll) return c.rows.length * 17 + 24;
      const full = c.rows.length * 28 + 30;
      return c.scroll && !print ? Math.min(200, full) : full;
    }
    case "empty": return 120;
  }
}

export function ChartView({ chart, print = false }: { chart: Chart; print?: boolean }) {
  const natural = naturalHeight(chart, print);
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 400, h: natural });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize({ w: Math.max(160, Math.floor(el.clientWidth)), h: Math.max(60, Math.floor(el.clientHeight)) });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    read();
    return () => ro.disconnect();
  }, []);
  return (
    <div className="relative w-full flex-1" style={{ minHeight: natural }}>
      <div ref={ref} className="absolute inset-0 overflow-hidden" data-plot>{draw(chart, size)}</div>
    </div>
  );
}

type Size = { w: number; h: number };
function draw(c: Chart, z: Size) {
  switch (c.type) {
    case "columns": {
      if (!isRows(c)) return <Columns c={c} z={z} />;
      const i = c.labels ?? c.series.length - 1;
      return <Rows z={z} cats={c.categories} main={c.series[i]} back={c.series.find((_, k) => k !== i)} ticks={c.ticks} refLines={c.refLines} unit={c.unit} />;
    }
    case "hbars": return <Rows z={z} cats={c.categories} main={{ name: "", color: c.color, values: c.values }} ticks={c.ticks} unit={c.unit} />;
    case "stackedColumns": return <StackedColumns c={c} z={z} />;
    case "stackedHbars": return <StackedRows c={c} z={z} />;
    case "donut": return <Donut c={c} z={z} />;
    case "funnel": return <Funnel c={c} />;
    case "gauge": return <Gauge c={c} />;
    case "line": return <Line c={c} z={z} />;
    case "heat": return <Heat c={c} z={z} />;
    case "table": return <Table c={c} />;
    case "empty": return <div className="flex h-full items-center justify-center px-4 text-center text-[12px] text-[#6b7280]"><span className="max-w-[320px]">{c.text}</span></div>;
  }
}

const withUnit = (v: number, unit?: string) => (unit === "₹" ? `₹${fmt(v)}` : unit === "%" ? `${fmt(v)}%` : `${fmt(v)}${unit ? ` ${unit}` : ""}`);
/** The figure printed on a chart: ₹ and % are written with it, other units are in the title. */
const figure = (v: number, unit?: string) => (unit === "₹" || unit === "%" ? withUnit(v, unit) : fmt(v));
const tickText = (t: number | undefined, unit?: string) => (t != null ? ` · comparison ${withUnit(t, unit)}` : "");

// ---------------------------------------------------------------- rows (one line per person / client: name, bar, figure)

function Rows({ z, cats, main, back, ticks, refLines = [], unit }: { z: Size; cats: string[]; main: Series; back?: Series; ticks?: number[]; refLines?: { value: number; label: string }[]; unit?: string }) {
  const n = Math.max(1, cats.length);
  const head = refLines.length ? 14 : 0;
  const rowH = Math.min(38, (z.h - head - 2) / n);
  const y0 = head + Math.max(0, (z.h - head - rowH * n) / 2);
  const font = rowH < 13 ? 9 : rowH > 22 ? 11 : 10;
  const barH = Math.min(18, Math.max(5, rowH * 0.64));
  const ch = (CHAR * font) / 10;
  const labelW = Math.min(z.w * 0.4, Math.max(44, Math.max(...cats.map((x) => x.length)) * ch + 10));
  const valueW = Math.max(...main.values.map((v) => figure(v, unit).length)) * ch + 12;
  const plot = Math.max(40, z.w - labelW - valueW);
  const max = Math.max(...main.values, ...(back?.values ?? []), ...(ticks ?? []), ...refLines.map((r) => r.value * 1.02), 1);
  const w = (v: number) => (Math.max(0, v) / max) * plot;
  const reach = Math.min(rowH * 0.46, barH / 2 + 3);
  return (
    <svg width={z.w} height={z.h} role="img" aria-label="Bar chart" className="block">
      {cats.map((cat, i) => {
        const top = y0 + i * rowH;
        const mid = top + rowH / 2;
        const v = main.values[i] ?? 0;
        const t = ticks?.[i];
        const by = mid - barH / 2;
        return (
          <g key={`${cat}-${i}`} className="group">
            <title>{`${cat}: ${back ? `${back.name} ${withUnit(back.values[i] ?? 0, unit)} · ${main.name} ` : ""}${withUnit(v, unit)}${tickText(t, unit)}`}</title>
            <rect x={0} y={top} width={z.w} height={rowH} fill="transparent" className="group-hover:fill-[#eaeffb]" />
            <text x={labelW - 8} y={mid + font * 0.35} textAnchor="end" fontSize={font} fill="#4b5563">{short(cat, Math.floor((labelW - 8) / ch))}</text>
            <rect x={labelW} y={by} width={back ? w(back.values[i] ?? 0) : plot} height={barH} fill={back ? back.color : "#f3f5f9"} rx={1.5} />
            {v > 0 && <rect x={labelW} y={back ? by + barH * 0.14 : by} width={Math.max(1.5, w(v))} height={back ? barH * 0.72 : barH} fill={main.color} rx={1.5} />}
            {!!t && <line x1={labelW + w(t)} x2={labelW + w(t)} y1={mid - reach} y2={mid + reach} stroke={TICK} strokeWidth={2} />}
            <text x={z.w - 2} y={mid + font * 0.35} textAnchor="end" fontSize={font} fontWeight={v ? 700 : 400} fill={v ? INK : "#9ca3af"} className="tabular-nums">{figure(v, unit)}</text>
          </g>
        );
      })}
      {refLines.map((r) => {
        const x = labelW + w(r.value);
        return (
          <g key={r.label} pointerEvents="none">
            <line x1={x} x2={x} y1={y0 - 2} y2={y0 + rowH * n} stroke="#d62828" strokeDasharray="4 3" strokeWidth={1.1} />
            <text x={Math.min(x, z.w - r.label.length * 2.6 - 2)} y={y0 - 5} textAnchor="middle" fontSize={9} fontWeight={600} fill="#d62828">{r.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------- columns (one bar or a bar pair per category, up to 8 categories)

/** Where a column's figure goes: on the bar, or above the comparison tick when that sits just over the bar. */
const labelY = (bar: number, tick: number | null) => (tick != null && tick < bar && bar - tick < 17 ? tick : bar) - 6;
const perLine = (group: number) => Math.max(4, Math.floor((group - 4) / CHAR));
const labelRows = (cats: string[], group: number) => Math.max(1, ...cats.map((x) => twoLines(x, perLine(group)).length));

function CategoryLabels({ cats, group, y }: { cats: string[]; group: number; y: number }) {
  return (
    <>
      {cats.map((cat, i) => (
        <g key={`${cat}-${i}`}>
          <title>{cat}</title>
          {twoLines(cat, perLine(group)).map((line, k) => <text key={k} x={group * i + group / 2} y={y + 14 + k * 12} textAnchor="middle" fontSize={10} fill={MUTED}>{line}</text>)}
        </g>
      ))}
    </>
  );
}

function Columns({ c, z }: { c: Extract<Chart, { type: "columns" }>; z: Size }) {
  const n = Math.max(1, c.categories.length);
  const pair = c.series.length > 1;
  const width = z.w - (c.refLines?.length ? 54 : 0); // the limits are named at the right end
  const group = width / n;
  const top = 18;
  const base = z.h - (labelRows(c.categories, group) * 12 + 8);
  const max = Math.max(c.max ?? 0, ...c.series.flatMap((s) => s.values), ...(c.ticks ?? []), ...(c.refLines ?? []).map((r) => r.value), 1) * 1.04;
  const y = (v: number) => base - (Math.max(0, v) / max) * (base - top);
  const bw = pair ? Math.min(group * 0.34, 40) : Math.min(group * 0.52, 56);
  const labelled = c.labels ?? c.series.length - 1;
  return (
    <svg width={z.w} height={z.h} role="img" aria-label="Column chart" className="block">
      {(c.refLines ?? []).map((r) => (
        <g key={r.label}>
          <line x1={0} x2={width} y1={y(r.value)} y2={y(r.value)} stroke="#d62828" strokeDasharray="4 3" strokeWidth={1.1} />
          <text x={z.w} y={y(r.value) + 3} textAnchor="end" fontSize={9} fill="#d62828" fontWeight={600}>{r.label}</text>
        </g>
      ))}
      {c.categories.map((cat, i) => {
        const cx = group * i + group / 2;
        const tick = c.ticks?.[i];
        return (
          <g key={`${cat}-${i}`}>
            <title>{`${cat}: ${c.series.map((s) => `${s.name} ${withUnit(s.values[i] ?? 0, c.unit)}`).join(" · ")}${tickText(tick, c.unit)}`}</title>
            <rect x={group * i} y={0} width={group} height={base} fill="transparent" />
            {c.series.map((s, si) => {
              const v = s.values[i] ?? 0;
              const x = pair ? cx + (si === 0 ? -bw - 1 : 1) : cx - bw / 2;
              const t = si === labelled && tick ? y(tick) : null;
              return (
                <g key={s.name}>
                  {v > 0 && <rect x={x} y={Math.min(y(v), base - 1.5)} width={bw} height={Math.max(1.5, base - y(v))} fill={s.color} rx={1.5} />}
                  {t != null && <line x1={x - 4} x2={x + bw + 4} y1={t} y2={t} stroke={TICK} strokeWidth={2} />}
                  <text x={x + bw / 2} y={labelY(y(v), t)} textAnchor="middle" fontSize={10.5} fontWeight={v ? 700 : 400} fill={v ? INK : "#9ca3af"} style={HALO}>{figure(v, c.unit)}</text>
                </g>
              );
            })}
          </g>
        );
      })}
      <line x1={0} x2={width} y1={base} y2={base} stroke="#cbd2db" />
      <CategoryLabels cats={c.categories} group={group} y={base} />
    </svg>
  );
}

// ---------------------------------------------------------------- stacked (their key is above the chart, see ChartCard2)

function StackedColumns({ c, z }: { c: Extract<Chart, { type: "stackedColumns" }>; z: Size }) {
  const group = z.w / Math.max(1, c.categories.length);
  const totals = c.categories.map((_, i) => c.stacks.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const max = Math.max(...totals, ...(c.ticks ?? []), 1) * 1.04;
  const top = 18;
  const base = z.h - (labelRows(c.categories, group) * 12 + 8);
  const y = (v: number) => base - (v / max) * (base - top);
  const bw = Math.min(group * 0.52, 56);
  return (
    <svg width={z.w} height={z.h} role="img" aria-label="Stacked column chart" className="block">
      {c.categories.map((cat, i) => {
        const cx = group * i + group / 2;
        let acc = 0;
        const t = c.ticks?.[i] ? y(c.ticks[i]) : null;
        return (
          <g key={cat}>
            <title>{`${cat}: ${c.stacks.map((s) => `${s.name} ${fmt(s.values[i] ?? 0)}`).join(" · ")}${tickText(c.ticks?.[i])}`}</title>
            <rect x={group * i} y={0} width={group} height={base} fill="transparent" />
            {c.stacks.map((s) => {
              const v = s.values[i] ?? 0;
              if (v <= 0) return null;
              const y0 = y(acc + v);
              const hh = y(acc) - y0;
              acc += v;
              return <rect key={s.name} x={cx - bw / 2} y={y0} width={bw} height={Math.max(1, hh - (hh > 4 ? 1 : 0))} fill={s.color} />;
            })}
            {t != null && <line x1={cx - bw / 2 - 4} x2={cx + bw / 2 + 4} y1={t} y2={t} stroke={TICK} strokeWidth={2} />}
            <text x={cx} y={labelY(y(totals[i]), t)} textAnchor="middle" fontSize={10.5} fontWeight={totals[i] ? 700 : 400} fill={totals[i] ? INK : "#9ca3af"} style={HALO}>{fmt(totals[i])}</text>
          </g>
        );
      })}
      <line x1={0} x2={z.w} y1={base} y2={base} stroke="#cbd2db" />
      <CategoryLabels cats={c.categories} group={group} y={base} />
    </svg>
  );
}

function StackedRows({ c, z }: { c: Extract<Chart, { type: "stackedHbars" }>; z: Size }) {
  const n = Math.max(1, c.categories.length);
  const rowH = Math.min(44, z.h / n);
  const y0 = Math.max(0, (z.h - rowH * n) / 2);
  const barH = Math.min(20, rowH * 0.6);
  const labelW = Math.min(z.w * 0.4, Math.max(60, Math.max(...c.categories.map((x) => x.length)) * 6 + 12));
  const totals = c.categories.map((_, i) => c.stacks.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const valueW = Math.max(...totals.map((v) => fmt(v).length)) * 6.2 + 12;
  const plot = Math.max(40, z.w - labelW - valueW);
  const max = Math.max(...totals, ...(c.ticks ?? []), 1);
  const x = (v: number) => labelW + (v / max) * plot;
  return (
    <svg width={z.w} height={z.h} role="img" aria-label="Stacked bar chart" className="block">
      {c.categories.map((cat, i) => {
        const mid = y0 + i * rowH + rowH / 2;
        let acc = 0;
        const t = c.ticks?.[i];
        return (
          <g key={cat}>
            <title>{`${cat}: ${c.stacks.map((s) => `${s.name} ${fmt(s.values[i] ?? 0)}`).join(" · ")}${tickText(t)}`}</title>
            <text x={labelW - 8} y={mid + 3.5} textAnchor="end" fontSize={10.5} fill="#4b5563">{short(cat, Math.floor((labelW - 8) / 6))}</text>
            <rect x={labelW} y={mid - barH / 2} width={plot} height={barH} fill="#f3f5f9" rx={1.5} />
            {c.stacks.map((s) => {
              const v = s.values[i] ?? 0;
              if (v <= 0) return null;
              const x0 = x(acc);
              acc += v;
              const ww = x(acc) - x0;
              return <rect key={s.name} x={x0} y={mid - barH / 2} width={Math.max(1, ww - (ww > 4 ? 1 : 0))} height={barH} fill={s.color} />;
            })}
            {!!t && <line x1={x(t)} x2={x(t)} y1={mid - barH / 2 - 3} y2={mid + barH / 2 + 3} stroke={TICK} strokeWidth={2} />}
            <text x={z.w - 2} y={mid + 3.5} textAnchor="end" fontSize={10.5} fontWeight={totals[i] ? 700 : 400} fill={totals[i] ? INK : "#9ca3af"} className="tabular-nums">{fmt(totals[i])}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------- donut

function Donut({ c, z }: { c: Extract<Chart, { type: "donut" }>; z: Size }) {
  const px = Math.round(Math.max(96, Math.min(z.h - 4, z.w * 0.42, 210)));
  const total = c.slices.reduce((a, s) => a + s.value, 0) || 1;
  const r = c.pie ? 31 : 44;
  const circ = 2 * Math.PI * r;
  const lens = c.slices.map((s) => (s.value / total) * circ);
  const offs = lens.map((_, i) => lens.slice(0, i).reduce((a, b) => a + b, 0));
  return (
    <div className="flex h-full w-full items-center justify-center gap-4">
      <svg width={px} height={px} viewBox="0 0 124 124" role="img" aria-label="Donut chart" className="shrink-0">
        <g transform="rotate(-90 62 62)">
          {c.slices.map((s, i) => (
            <circle key={s.label} cx={62} cy={62} r={r} fill="none" stroke={s.color} strokeWidth={c.pie ? 62 : 20} strokeDasharray={`${lens[i]} ${circ - lens[i]}`} strokeDashoffset={-offs[i]}><title>{`${s.label}: ${Math.round((s.value / total) * 100)}%`}</title></circle>
          ))}
        </g>
        {!c.pie && <text x={62} y={c.center.length > 7 ? 63 : 64} textAnchor="middle" fontSize={c.center.length > 7 ? 13 : 16} fontWeight={700} fill={INK}>{c.center}</text>}
        {!c.pie && <text x={62} y={78} textAnchor="middle" fontSize={9} fill={MUTED}>{c.centerSub}</text>}
      </svg>
      <ul className="max-w-[260px] min-w-0 flex-1 space-y-2 text-[11.5px]">
        {c.slices.map((s, i) => {
          const share = Math.round((s.value / total) * 100);
          return (
            <li key={s.label} className="flex items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: s.color }} />
              <span className="min-w-0 flex-1 leading-tight text-[#1f2937]">{s.label} {c.valueText?.[i] ?? `${share}%`}</span>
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
    <div className="flex h-full w-full flex-col justify-center gap-2 py-1">
      {c.stages.map((s, i) => (
        <div key={s.label} className="flex max-h-[54px] min-h-[26px] flex-1 items-center gap-3">
          <div className="flex h-full min-w-0 flex-1 justify-center">
            <div className="flex h-full min-w-max items-center justify-center rounded-[3px] px-2 text-[11.5px] font-bold whitespace-nowrap text-white" style={{ width: `${Math.max(34, (s.value / max) * 100)}%`, background: shades[i % 3] }} title={`${s.label}: ${s.value} (comparison ${s.prev})`}>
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
    <div className="flex h-full w-full items-center justify-center">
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
  const segs = bands.map((b, i) => ({ from: i ? bands[i - 1].to : 0, to: b.to, color: b.color }));
  const last = bands[bands.length - 1].to;
  if (last < scale) segs.push({ from: last, to: scale, color: "#f3b4b4" });
  const v = c.value;
  const [nx, ny] = pt(v ?? 0, 70);
  return (
    <div className="flex h-full w-full flex-col items-center justify-center">
      <svg viewBox="0 0 220 136" role="img" aria-label="Gauge" className="min-h-0 w-full max-w-[380px] flex-1">
        {segs.map((sg) => <path key={sg.from} d={arc(sg.from, sg.to, 72)} stroke={sg.color} strokeWidth={30} fill="none" />)}
        {[0, ...bands.map((b) => b.to)].map((l) => { const [tx, ty] = pt(l, 98); return <text key={l} x={tx} y={ty} fontSize={8} textAnchor="middle" fill={MUTED}>{l === 0 ? "0" : `${l}%`}</text>; })}
        {c.prev != null && (() => { const [x1, y1] = pt(c.prev, 50); const [x2, y2] = pt(c.prev, 92); return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#111827" strokeWidth={1.6} strokeDasharray="2 2" />; })()}
        {v != null && <line x1={110} y1={108} x2={nx} y2={ny} stroke="#111827" strokeWidth={2.4} strokeLinecap="round" />}
        <circle cx={110} cy={108} r={4} fill="#111827" />
        <text x={110} y={130} textAnchor="middle" fontSize={17} fontWeight={700} fill={INK}>{v == null ? "—" : `${v}%`}</text>
      </svg>
      {c.caption && <p className="shrink-0 text-center text-[10px] text-[#6b7280]">{c.caption}</p>}
      {c.dist && <GaugeDist rows={c.dist} />}
    </div>
  );
}

/** How many staff are in each band of the gauge. */
function GaugeDist({ rows }: { rows: { label: string; value: number; color: string }[] }) {
  const max = Math.max(1, ...rows.map((x) => x.value));
  return (
    <div className="mt-2 w-full shrink-0 border-t border-[#eef0f4] pt-2 text-[10.5px]" data-gauge-dist>
      <div className="mb-0.5 font-semibold text-[#4b5563]">Staff by utilisation</div>
      {rows.map((x) => (
        <div key={x.label} className="flex h-[24px] items-center gap-2">
          <span className="w-[66px] shrink-0 text-[#4b5563]">{x.label}</span>
          <span className="h-[12px] min-w-0 flex-1 rounded-[2px] bg-[#f3f5f9]">{x.value > 0 && <span className="block h-full rounded-[2px]" style={{ width: `${(x.value / max) * 100}%`, background: x.color }} />}</span>
          <span className={`w-[22px] shrink-0 text-right tabular-nums ${x.value ? "font-bold text-[#1f2937]" : "text-[#9ca3af]"}`}>{x.value}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- line

function Line({ c, z }: { c: Extract<Chart, { type: "line" }>; z: Size }) {
  const pts = c.points;
  const vals = pts.flatMap((p) => [p.value, p.prev ?? null]).filter((v): v is number => v != null);
  const max = Math.max(c.max ?? 0, ...vals, 1);
  const top = 20;
  const base = z.h - 22;
  const side = 22;
  const step = (z.w - side * 2) / Math.max(1, pts.length - 1);
  const x = (i: number) => (pts.length === 1 ? z.w / 2 : side + i * step);
  const y = (v: number) => base - (v / max) * (base - top);
  // Dates and figures only where they fit (always on the last point).
  const every = Math.max(1, Math.ceil((pts.some((p) => p.label.startsWith("w/c")) ? 62 : 42) / Math.max(1, step)));
  const shown = (i: number) => (pts.length - 1 - i) % every === 0;
  const path = (get: (p: (typeof pts)[number]) => number | null | undefined) => {
    let d = "";
    let on = false;
    pts.forEach((p, i) => { const v = get(p); if (v == null) { on = false; return; } d += `${on ? " L" : " M"} ${x(i)} ${y(v)}`; on = true; });
    return d.trim();
  };
  const prev = path((p) => p.prev);
  const cur = path((p) => p.value);
  /** Under the point when the line dips there, so the line does not cross the figure. */
  const below = (i: number) => {
    const v = pts[i].value!;
    const l = pts[i - 1]?.value;
    const r = pts[i + 1]?.value;
    return (l != null || r != null) && (l == null || l > v) && (r == null || r > v) && y(v) + 18 < base;
  };
  const prevColor = c.prevColor ?? "#6b7280";
  return (
    <svg width={z.w} height={z.h} role="img" aria-label="Line chart" className="block">
      {[0.5, 1].map((g) => <line key={g} x1={0} x2={z.w} y1={y(max * g)} y2={y(max * g)} stroke="#eef0f4" />)}
      <line x1={0} x2={z.w} y1={base} y2={base} stroke="#cbd2db" />
      {prev && <path d={prev} fill="none" stroke={prevColor} strokeWidth={1.4} strokeDasharray="4 3" />}
      {pts.map((p, i) => (p.prev != null ? <circle key={i} cx={x(i)} cy={y(p.prev)} r={1.8} fill={prevColor} /> : null))}
      {cur && <path d={cur} fill="none" stroke={c.color} strokeWidth={2.2} strokeLinejoin="round" />}
      {pts.map((p, i) => (
        <g key={`${p.label}-${i}`}>
          <title>{`${p.label}: ${p.value == null ? "no data" : withUnit(p.value, c.unit)}${p.prev != null ? ` · comparison ${withUnit(p.prev, c.unit)}` : ""}`}</title>
          <rect x={x(i) - step / 2} y={0} width={Math.max(8, step)} height={z.h} fill="transparent" />
          {p.value != null && <circle cx={x(i)} cy={y(p.value)} r={every > 1 ? 2.6 : 3.6} fill={c.color} />}
          {p.value != null && shown(i) && <text x={x(i)} y={below(i) ? y(p.value) + 16 : y(p.value) - 8} textAnchor="middle" fontSize={10.5} fontWeight={700} fill={INK} style={HALO}>{figure(p.value, c.unit)}</text>}
          {p.value == null && shown(i) && <text x={x(i)} y={base - 6} textAnchor="middle" fontSize={9} fill="#9ca3af" style={HALO}>no data</text>}
          {shown(i) && <text x={x(i)} y={base + 15} textAnchor="middle" fontSize={10} fill={MUTED}>{p.label}</text>}
        </g>
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------- heat map

function Heat({ c, z }: { c: Extract<Chart, { type: "heat" }>; z: Size }) {
  const nameW = Math.min(z.w * 0.34, Math.max(...c.rows.map((x) => x.length)) * CHAR + 12);
  const cellW = (z.w - nameW) / Math.max(1, c.cols.length);
  const figures = c.mode === "scale" && cellW >= 22;
  const every = Math.max(1, Math.ceil(18 / Math.max(1, cellW))); // a month has narrow columns: every 2nd date
  const many = c.rows.length > 10;
  const max = Math.max(1, ...c.values.flat().map((v) => v ?? 0));
  const cell = (v: number | null) => {
    if (c.mode === "missing") return v == null ? "#f3f4f6" : v ? "#e05252" : "#cdebd9";
    if (c.mode === "calendar") return v == null ? "#ffffff" : v === 1 ? "#f6a5a5" : v === 2 ? "#d6d9de" : v === 3 ? "#eef0f3" : "#bfeccb";
    if (v == null || v === 0) return "#f5f6f8";
    const t = Math.min(1, v / max);
    return `rgba(${c.rgb ?? "44,79,143"},${0.12 + t * 0.8})`;
  };
  return (
    <div className="h-full w-full">
      <table className={`w-full table-fixed border-separate border-spacing-[2px] text-[10px] leading-none ${many ? "h-full" : ""}`}>
        <colgroup><col style={{ width: nameW }} />{c.cols.map((h, j) => <col key={`${h}-${j}`} />)}</colgroup>
        <thead>
          <tr>
            <th aria-label="Employee" />
            {c.cols.map((h, j) => <th key={`${h}-${j}`} className={`h-[14px] p-0 font-normal whitespace-nowrap text-[#6b7280] ${j === c.cols.length - 1 ? "[direction:rtl]" : ""}`}>{(c.cols.length - 1 - j) % every === 0 ? h : ""}</th>)}
          </tr>
        </thead>
        <tbody>
          {c.rows.map((r, i) => (
            <tr key={`${r}-${i}`}>
              <td className="truncate p-0 pr-1.5 text-right text-[#374151]" title={r}>{r}</td>
              {c.values[i].map((v, j) => (
                <td key={j} className={`${many ? "h-[12px]" : "h-[22px]"} rounded-[2px] p-0 text-center`} style={{ background: cell(v), color: c.mode === "scale" && v != null && v / max > 0.55 ? "#fff" : "#1f2937" }} title={`${r} · ${c.cols[j]}: ${c.mode === "calendar" ? (v == null ? "not marked present" : ["timesheet filed", "present, no timesheet", "leave / off", "today, day not over"][v]) : c.mode === "missing" ? (v == null ? "not present" : v ? "present, no timesheet" : "timesheet filled") : `${fmt(v ?? 0)} ${c.unit ?? ""}`}`}>
                  {figures && v ? fmt(v) : ""}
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
  const dense = c.rows.length > 10 && !c.scroll;
  return (
    <div className={`h-full w-full ${c.scroll ? "overflow-x-hidden overflow-y-auto" : ""}`}>
      <table className={`w-full ${dense ? "h-full text-[10.5px] leading-none" : "text-[11px] leading-tight"}`}>
        <thead>
          <tr>{c.columns.map((h, i) => <th key={h} className={`sticky top-0 border-b border-[#e5e7eb] bg-white ${dense ? "px-[3px] py-1 whitespace-nowrap" : "px-1.5 py-1.5"} font-semibold text-[#374151] ${i ? "text-center" : "text-left"}`}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {c.rows.map((r, i) => (
            <tr key={i} className="border-b border-[#f1f3f5]">
              {r.cells.map((v, j) => {
                const tone = r.tones[j];
                return <td key={j} className={`${dense ? "px-[3px] py-0" : "px-1.5 py-1"} ${j ? "text-center tabular-nums" : "text-left"} ${j === 0 ? (dense ? "max-w-[220px] truncate" : "[overflow-wrap:anywhere]") : ""}`} style={tone ? { background: STATUS_COLORS[tone].bg, color: STATUS_COLORS[tone].fg, fontWeight: 600 } : undefined} title={String(v)}>{v}</td>;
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
