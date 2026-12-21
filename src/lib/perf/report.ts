import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { dateOnly, isoDateInTz } from "@/lib/dates";
import { streamStep } from "@/lib/ai/deepseek";
import { CHART_FNS, KPI_FNS, LAYOUT, dimensionStatus, type Scope } from "./compute";
import { DIMENSIONS, longDay, resolvePeriod, shiftIso, type DimKey, type PeriodKey } from "./period";
import type { ChartWidget, Kpi, Status } from "./types";

// The "AI Summary & Action Plan" of the Daily Performance Report (/new/dashboard): every evening at
// 18:00 IST the language model reads every KPI and chart of the day and writes the overall picture,
// the dimensions worth a line, the critical focus areas, the actions for the administrator and any
// news. It is stored (ai_reports, kind PERF). Not run or mailed in the evening since 21 Dec 2026 (see report2.ts).

export const PERF_KIND = "PERF";
/** Gets the evening mail besides AI_REPORT_MAIL_TO (client instruction, 10 Dec 2026). PERF_REPORT_MAIL_TO overrides it. */
const DEFAULT_MAIL_TO = "amit@analytx4t.com";

export type PerfNarrative = {
  overall: string;
  dimensions: { name: string; status: Status; text: string }[];
  critical: string[];
  actions: { text: string; owner: string; due: string }[];
  news: { tone: "good" | "bad" | "neutral"; title: string; text: string } | null;
};
export type PerfReport = { id: string; day: string; completedAt: string; narrative: PerfNarrative | null; error: string | null; mailStatus: string | null };

// ---------------------------------------------------------------- the figures the model reads

const ALL_KPIS = (Object.keys(LAYOUT) as ("1" | "2" | "3" | "4")[]).map((d) => ({ dim: d, kpis: [...LAYOUT[d].kpis, ...LAYOUT[d].extraKpis], charts: [...LAYOUT[d].charts, ...LAYOUT[d].extraCharts] }));

export const kpiFact = (k: Kpi) => ({
  kpi: k.label, value: k.value, note: k.sub, status: k.status,
  change: k.delta ? (k.delta.dir === "flat" ? `${k.delta.text} vs ${k.delta.prev}` : `${k.delta.dir === "up" ? "up" : "down"} ${k.delta.text} vs ${k.delta.prev}${k.delta.good == null ? "" : k.delta.good ? " (better)" : " (worse)"}`) : "no comparison",
  ...(k.detail && k.detail.rows.length ? { list: { columns: k.detail.columns, rows: k.detail.rows.slice(0, 12), total: k.detail.rows.length } } : {}),
});
export function chartFact(c: ChartWidget) {
  const ch = c.chart;
  switch (ch.type) {
    case "columns": return { chart: c.title, categories: ch.categories.slice(0, 30), series: ch.series.map((x) => ({ name: x.name, values: x.values.slice(0, 30) })), ...(ch.ticks ? { comparison: ch.ticks.slice(0, 30) } : {}) };
    case "hbars": return { chart: c.title, categories: ch.categories, values: ch.values, ...(ch.ticks ? { comparison: ch.ticks } : {}) };
    case "stackedColumns": case "stackedHbars": return { chart: c.title, categories: ch.categories, stacks: ch.stacks.map((x) => ({ name: x.name, values: x.values })), ...(ch.ticks ? { comparisonTotals: ch.ticks } : {}) };
    case "donut": return { chart: c.title, total: ch.center, slices: ch.slices.map((x) => ({ label: x.label, value: Math.round(x.value), changePts: x.deltaPts })) };
    case "funnel": return { chart: c.title, stages: ch.stages };
    case "line": return { chart: c.title, points: ch.points };
    case "gauge": return { chart: c.title, value: ch.value };
    case "empty": return { chart: c.title, note: ch.text };
    default: return null;
  }
}

/** Every figure of the report for one period, as compact JSON for the model (and the mail). */
export async function snapshot(s: Scope) {
  const dims = await Promise.all(ALL_KPIS.map(async (d) => {
    const [kpis, charts] = await Promise.all([Promise.all(d.kpis.map((k) => KPI_FNS[k](s))), Promise.all(d.charts.map((c) => CHART_FNS[c](s)))]);
    const main = kpis.filter((k) => (LAYOUT[d.dim].kpis as string[]).includes(k.key));
    const meta = DIMENSIONS.find((x) => x.key === d.dim)!;
    return { key: d.dim, name: meta.name, question: meta.question, status: dimensionStatus(main.map((k) => k.status)), kpis, charts };
  }));
  return dims;
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>;

// ---------------------------------------------------------------- the model

const SYSTEM = `You are the analyst of an Indian CA / accounting practice. You read today's Daily Performance Report (four dimensions: Resource Utilisation, Employee Productivity, Client & Engagement, Operational Efficiency — every KPI with its status, change and list, and every chart) and write the "AI Summary & Action Plan" for the administrator.
Rules:
- Use ONLY the figures, names and dates in the JSON. Never invent a number, a person, a client or a date. Round as the report does.
- Plain, direct business English. Short. Every line carries a figure or a name.
- Status words: GOOD, WATCH, BAD. TREND means "no benchmark".
- Decide yourself what matters today; nothing is fixed. Leave a section empty when there is nothing worth saying.
Reply with JSON only, in exactly this shape:
{"overall":"…","dimensions":[{"name":"Resource Utilisation","status":"WATCH","text":"…"}],"critical":["…"],"actions":[{"text":"…","owner":"…","due":"…"}],"news":{"tone":"good","title":"Good news","text":"…"}}
- overall: the overall picture in one or two sentences (max 260 characters).
- dimensions: 2 to 4 entries — only the dimensions that deserve a line today, most important first; "name" is one of the four names above, "status" is that dimension's status from the JSON, "text" is one line (max 110 characters) with its key figures.
- critical: 0 to 3 critical focus areas, most serious first, each one line (max 140 characters) with figures; [] if nothing is critical.
- actions: 0 to 5 concrete actions for the administrator, most urgent first; "text" max 150 characters and names the people, counts or clients involved; "owner" is who does it (e.g. Admin, Team Leaders, Employees, Client Handlers, Payroll, or a named person); "due" is when (e.g. Today, Tomorrow 10 AM, This week, By Friday).
- news: the single most notable positive ("Good news"), negative ("Bad news") or neutral ("Worth noting") development compared with the previous period, with tone good / bad / neutral; null if there is none.`;

const NAMES = DIMENSIONS.map((d) => d.name);
function clean(raw: unknown, dims: Snapshot): PerfNarrative | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const overall = str(r.overall, 400);
  if (!overall) return null;
  const statusOf = (name: string) => dims.find((d) => d.name === name)?.status ?? "TREND";
  const dimensions = (Array.isArray(r.dimensions) ? r.dimensions : []).flatMap((d) => {
    const o = (d ?? {}) as Record<string, unknown>;
    const name = NAMES.find((n) => n.toLowerCase() === str(o.name, 60).toLowerCase() || str(o.name, 60).toLowerCase().startsWith(n.toLowerCase().split(" ")[0]));
    const text = str(o.text, 200);
    return name && text ? [{ name, status: statusOf(name), text }] : [];
  }).filter((d, i, a) => a.findIndex((x) => x.name === d.name) === i).slice(0, 4);
  const critical = (Array.isArray(r.critical) ? r.critical : []).map((c) => str(c, 220)).filter(Boolean).slice(0, 3);
  const actions = (Array.isArray(r.actions) ? r.actions : []).flatMap((a) => {
    const o = (a ?? {}) as Record<string, unknown>;
    const text = str(o.text, 220).replace(/^\d+[.)]\s*/, "");
    return text ? [{ text, owner: str(o.owner, 40) || "Admin", due: str(o.due, 30) || "Today" }] : [];
  }).slice(0, 5);
  const n = r.news as Record<string, unknown> | null | undefined;
  const tone: "good" | "bad" | "neutral" | null = n && (n.tone === "good" || n.tone === "bad" || n.tone === "neutral") ? n.tone : null;
  const news = n && tone && str(n.text, 300) ? { tone, title: tone === "good" ? "Good news" : tone === "bad" ? "Bad news" : "Worth noting", text: str(n.text, 300) } : null;
  return { overall, dimensions, critical, actions, news };
}

/** The model reads the snapshot and writes the summary. Two tries; throws if both fail. */
export async function writePerfNarrative(dims: Snapshot, meta: { firm: string; day: string; period: string; comparison: string }): Promise<PerfNarrative> {
  const facts = {
    firm: meta.firm, date: longDay(meta.day), period: meta.period, comparedWith: meta.comparison,
    dimensions: dims.map((d) => ({ dimension: d.name, question: d.question, status: d.status, kpis: d.kpis.map(kpiFact), charts: d.charts.map(chartFact).filter(Boolean) })),
  };
  let last: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 120_000);
      const step = await streamStep([{ role: "system", content: SYSTEM }, { role: "user", content: JSON.stringify(facts) }], { signal: ctrl.signal, maxTokens: 3000, thinking: false }).finally(() => clearTimeout(timer));
      const json = step.content.slice(step.content.indexOf("{"), step.content.lastIndexOf("}") + 1);
      const out = clean(JSON.parse(json), dims);
      if (out) return out;
      last = new Error("The model's answer was not in the expected shape.");
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error("The AI summary could not be written.");
}

// ---------------------------------------------------------------- making and reading the stored report

async function scopeFor(organizationId: string, period: { period?: PeriodKey; from?: string; to?: string } = {}): Promise<Scope> {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { tradeName: true, timezone: true } });
  const today = isoDateInTz(new Date(), org.timezone);
  const hol = await prisma.holiday.findMany({ where: { organizationId, holidayDate: { gte: dateOnly(shiftIso(today, -60)), lte: dateOnly(today) } }, select: { holidayDate: true } });
  return { orgId: organizationId, tz: org.timezone, firm: org.tradeName, period: resolvePeriod(period, today, new Set(hol.map((h) => h.holidayDate.toISOString().slice(0, 10)))), rid: randomUUID() };
}

const toReport = (r: { id: string; scheduledFor: Date | null; completedAt: Date | null; createdAt: Date; narrative: unknown; error: string | null; mailStatus: string | null }): PerfReport => ({
  id: r.id, day: (r.scheduledFor ?? r.createdAt).toISOString().slice(0, 10), completedAt: (r.completedAt ?? r.createdAt).toISOString(),
  narrative: (r.narrative as PerfNarrative | null) ?? null, error: r.error, mailStatus: r.mailStatus,
});

/** The report shown on the page: that day's evening report, else the newest one before it. */
export async function perfReportFor(organizationId: string, day: string): Promise<PerfReport | null> {
  const r = await prisma.aiReport.findFirst({
    where: { organizationId, kind: PERF_KIND, status: "DONE", scheduledFor: { lte: dateOnly(day) } },
    orderBy: { scheduledFor: "desc" },
    select: { id: true, scheduledFor: true, completedAt: true, createdAt: true, narrative: true, error: true, mailStatus: true },
  });
  return r ? toReport(r) : null;
}

/** Makes (or remakes) the evening report of `day` (default today) in an already claimed or new row. */
export async function generatePerfReport(organizationId: string, opts: { rowId?: string; trigger?: "SCHEDULED" | "MANUAL"; yesterday?: boolean } = {}): Promise<PerfReport> {
  const s = await scopeFor(organizationId, opts.yesterday ? { period: "yesterday" } : {});
  const day = s.period.cur.to;
  const row = opts.rowId
    ? { id: opts.rowId }
    : await prisma.aiReport.upsert({
      where: { organizationId_kind_scheduledFor: { organizationId, kind: PERF_KIND, scheduledFor: dateOnly(day) } },
      update: { status: "RUNNING", error: null, createdAt: new Date() },
      create: { organizationId, kind: PERF_KIND, scheduledFor: dateOnly(day), trigger: opts.trigger ?? "MANUAL" },
    });
  try {
    const dims = await snapshot(s);
    let narrative: PerfNarrative | null = null;
    let error: string | null = null;
    try {
      narrative = await writePerfNarrative(dims, { firm: s.firm, day, period: s.period.curText, comparison: s.period.prevText });
    } catch (e) {
      error = `AI summary: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`;
      console.error("Performance report narrative failed", error);
    }
    const data = { period: s.period, dims: dims.map((d) => ({ key: d.key, name: d.name, status: d.status, kpis: d.kpis.map(({ detail: _d, ...k }) => k) })) };
    const done = await prisma.aiReport.update({
      where: { id: row.id },
      data: { status: "DONE", data: JSON.parse(JSON.stringify(data)), narrative: narrative ?? undefined, error, completedAt: new Date() },
      select: { id: true, scheduledFor: true, completedAt: true, createdAt: true, narrative: true, error: true, mailStatus: true },
    });
    return toReport(done);
  } catch (e) {
    await prisma.aiReport.update({ where: { id: row.id }, data: { status: "FAILED", error: (e instanceof Error ? e.message : String(e)).slice(0, 500) } }).catch(() => undefined);
    throw e;
  }
}

// ---------------------------------------------------------------- PDF: the server's headless Chromium prints the page

const secret = () => process.env.BETTER_AUTH_SECRET ?? "";
const sign = (payload: string) => createHmac("sha256", secret()).update(`perf:${payload}`).digest("base64url");
/** A 5-minute signature that lets the server's own browser open the print page of one firm and query. */
export function perfPrintToken(organizationId: string, query: string, ttlSeconds = 300) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${exp}.${sign(`${organizationId}|${query}|${exp}`)}`;
}
export function checkPerfPrintToken(organizationId: string, query: string, token: string | null | undefined) {
  const [exp, sig] = (token ?? "").split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000 || !secret()) return false;
  const want = Buffer.from(sign(`${organizationId}|${query}|${exp}`));
  const got = Buffer.from(sig);
  return got.length === want.length && timingSafeEqual(got, want);
}
/** The query a print page is signed for: period, from, to, dim — in that order. */
export function printQuery(p: { period?: string | null; from?: string | null; to?: string | null; dim?: string | null }) {
  const q = new URLSearchParams();
  for (const k of ["period", "from", "to", "dim"] as const) if (p[k]) q.set(k, p[k]!);
  return q.toString();
}

/**
 * The PDF of /new/dashboard. Since 17 Dec 2026 that page is View 1 (by dimension, two pages), printed like
 * View 2 by perf2Pdf; `query` keeps its period / from / to (the old ?dim= is dropped).
 */
export async function perfPdf(organizationId: string, query: string): Promise<Buffer> {
  const { perf2Pdf, print2Query } = await import("./report2");
  const q = new URLSearchParams(query);
  return perf2Pdf(organizationId, print2Query({ period: q.get("period"), from: q.get("from"), to: q.get("to"), view: "1" }));
}

// ---------------------------------------------------------------- mail

/** PERF_REPORT_MAIL_TO, one of the two address lists of the evening mail (eveningMailTo in report2.ts). */
export function perfMailTo(): string[] {
  return (process.env.PERF_REPORT_MAIL_TO || DEFAULT_MAIL_TO).split(",").map((s) => s.trim()).filter(Boolean);
}

export type { DimKey };
