import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { prisma } from "@/lib/db";
import { dateOnly, isoDateInTz, minutesOfDayInTz } from "@/lib/dates";
import { streamStep } from "@/lib/ai/deepseek";
import { aiReportFirms, reportMailConfig } from "@/lib/services/ai-report";
import { CHART_FNS, KPI_FNS, LAYOUT, dimensionStatus, type Scope } from "./compute";
import { DIMENSIONS, longDay, resolvePeriod, shiftIso, type DimKey, type PeriodKey } from "./period";
import type { ChartWidget, Kpi, Status } from "./types";

// The "AI Summary & Action Plan" of the Daily Performance Report (/new/dashboard): every evening at
// 18:00 IST the language model reads every KPI and chart of the day and writes the overall picture,
// the dimensions worth a line, the critical focus areas, the actions for the administrator and any
// news. It is stored (ai_reports, kind PERF) and the whole report is mailed as a PDF to PERF_MAIL_TO.

export const PERF_KIND = "PERF";
/** The one address the evening report goes to (client instruction, 10 Dec 2026). PERF_REPORT_MAIL_TO overrides it. */
const DEFAULT_MAIL_TO = "amit@analytx4t.com";
const EVENING_MINUTE = 18 * 60;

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

const baseUrl = () => (process.env.AI_REPORT_BASE_URL || process.env.BETTER_AUTH_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
let printing: Promise<unknown> = Promise.resolve();
/** The dashboard as one tall PDF page, exactly as the screen shows it (1800 px wide, as the wireframe). */
export async function perfPdf(organizationId: string, query: string): Promise<Buffer> {
  const run = printing.then(async () => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    try {
      const page = await browser.newPage({ viewport: { width: 1800, height: 1200 }, deviceScaleFactor: 1 });
      const url = `${baseUrl()}/print/perf?o=${organizationId}${query ? `&${query}` : ""}&t=${perfPrintToken(organizationId, query)}`;
      const res = await page.goto(url, { waitUntil: "networkidle", timeout: 120_000 });
      if (!res?.ok()) throw new Error(`Print page answered ${res?.status() ?? "nothing"}`);
      await page.waitForSelector("[data-perf-ready]", { timeout: 120_000 });
      await page.waitForFunction(() => document.querySelectorAll("[data-skeleton]").length === 0, undefined, { timeout: 120_000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      const height = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
      await page.emulateMedia({ media: "screen" });
      return await page.pdf({ width: "1800px", height: `${height + 4}px`, printBackground: true, pageRanges: "1", margin: { top: "0", bottom: "0", left: "0", right: "0" } });
    } finally {
      await browser.close();
    }
  });
  printing = run.catch(() => undefined);
  return run;
}

// ---------------------------------------------------------------- mail

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const CHIP: Record<Status, string> = { GOOD: "#1e7b4f;background:#dff3e7", WATCH: "#a45f00;background:#fdf0d4", BAD: "#b42318;background:#fde4e1", TREND: "#4b5563;background:#eceef1" };
const chip = (s: Status) => `<span style="display:inline-block;padding:1px 7px;border-radius:4px;font-size:11px;font-weight:700;color:${CHIP[s]}">${s}</span>`;

export function perfMailHtml(firm: string, day: string, dims: Snapshot, n: PerfNarrative | null, link: string) {
  const sect = (t: string) => `<div style="margin:18px 0 6px;font-size:13px;font-weight:700;letter-spacing:.04em;color:#1c2b4a;border-bottom:1px solid #e3e6ec;padding-bottom:4px">${t}</div>`;
  const ai = n ? [
    sect("OVERALL PICTURE"), `<p style="margin:0">${esc(n.overall)}</p>`,
    n.dimensions.length ? sect(`${["", "ONE", "TWO", "THREE", "FOUR"][n.dimensions.length]} DIMENSION${n.dimensions.length === 1 ? "" : "S"}`) + n.dimensions.map((d) => `<p style="margin:0 0 8px">${chip(d.status)} <b>${esc(d.name)}</b><br><span style="color:#5d6470">${esc(d.text)}</span></p>`).join("") : "",
    n.critical.length ? sect("CRITICAL FOCUS AREAS") + `<ol style="margin:0;padding-left:20px">${n.critical.map((c) => `<li style="margin-bottom:4px">${esc(c)}</li>`).join("")}</ol>` : "",
    n.actions.length ? sect("ACTIONS FOR YOU (ADMIN)") + n.actions.map((a) => `<p style="margin:0 0 8px">☐ ${esc(a.text)}<br><span style="color:#6b4a9b;font-weight:700">Owner: ${esc(a.owner)}</span> &nbsp;·&nbsp; <b>Due: ${esc(a.due)}</b></p>`).join("") : "",
    n.news ? sect(esc(n.news.title.toUpperCase())) + `<p style="margin:0">${esc(n.news.text)}</p>` : "",
  ].join("") : `<p style="color:#b42318">The AI summary could not be written this evening; the figures below and the attached PDF are complete.</p>`;
  const kpiRows = dims.map((d) => `<tr><td colspan="4" style="padding:10px 8px 4px;font-weight:700;color:#1c2b4a">${d.key}. ${esc(d.name)} &nbsp;${chip(d.status)}</td></tr>` + d.kpis.filter((k) => (LAYOUT[d.key].kpis as string[]).includes(k.key)).map((k) => `<tr><td style="padding:3px 8px;border-top:1px solid #eef0f3">${esc(k.label)}</td><td style="padding:3px 8px;border-top:1px solid #eef0f3;font-weight:700">${esc(k.value)} <span style="font-weight:400;color:#5d6470;font-size:12px">${esc(k.sub)}</span></td><td style="padding:3px 8px;border-top:1px solid #eef0f3">${chip(k.status)}</td><td style="padding:3px 8px;border-top:1px solid #eef0f3;font-size:12px;color:${k.delta?.good === true ? "#1e7b4f" : k.delta?.good === false ? "#b42318" : "#5d6470"}">${k.delta ? `${k.delta.dir === "up" ? "▲" : k.delta.dir === "down" ? "▼" : "="} ${esc(k.delta.text)} vs ${esc(k.delta.prev)}` : ""}</td></tr>`).join("")).join("");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;max-width:760px">
<div style="background:#1c2b4a;color:#fff;padding:14px 18px;border-radius:8px 8px 0 0"><div style="font-size:18px;font-weight:700">Daily Performance Report</div><div style="font-size:12px;opacity:.8">${esc(firm)} · ${esc(longDay(day))} · Generated 6:00 PM IST</div></div>
<div style="border:1px solid #e3e6ec;border-top:0;padding:4px 18px 18px;border-radius:0 0 8px 8px">
<div style="margin-top:14px;font-size:15px;font-weight:700;color:#4a2f86">AI Summary &amp; Action Plan</div>${ai}
${sect("KEY FIGURES (TODAY vs PREVIOUS WORKING DAY)")}<table style="border-collapse:collapse;width:100%;font-size:13px">${kpiRows}</table>
<p style="margin-top:18px;font-size:12px;color:#5d6470">The full dashboard with every chart is attached as a PDF. Live dashboard: <a href="${esc(link)}">${esc(link)}</a></p>
</div></div>`;
}

let transport: Transporter | null = null;
export function perfMailTo(): string[] {
  return (process.env.PERF_REPORT_MAIL_TO || DEFAULT_MAIL_TO).split(",").map((s) => s.trim()).filter(Boolean);
}
/** Mails the evening report (summary in the mail, the full dashboard as a PDF) and records the result. Never throws. */
export async function mailPerfReport(reportId: string, toOverride?: string[]): Promise<{ status: "SENT" | "FAILED" | "DISABLED"; to: string[]; error?: string }> {
  const cfg = reportMailConfig();
  const to = toOverride?.length ? toOverride : perfMailTo();
  if (!cfg.host || !cfg.user || !cfg.pass || !to.length) return { status: "DISABLED", to, error: "Report mail is not configured (AI_REPORT_SMTP_*)." };
  const row = await prisma.aiReport.findUniqueOrThrow({ where: { id: reportId }, select: { organizationId: true, scheduledFor: true, narrative: true, organization: { select: { tradeName: true } } } });
  let result: { status: "SENT" | "FAILED"; to: string[]; error?: string };
  try {
    const today = await scopeFor(row.organizationId);
    const day = row.scheduledFor?.toISOString().slice(0, 10) ?? today.period.cur.to;
    // The report's own day: today (the 6 PM run) or, for a report made afterwards by hand, yesterday / that day.
    const which = day === today.period.today ? {} : day === shiftIso(today.period.today, -1) ? { period: "yesterday" as const } : { period: "custom" as const, from: day, to: day };
    const s = day === today.period.today ? today : await scopeFor(row.organizationId, which);
    const dims = await snapshot(s);
    const pdf = await perfPdf(row.organizationId, printQuery(which));
    const dmy = `${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)}`;
    transport ??= nodemailer.createTransport({ host: cfg.host, port: cfg.port, secure: cfg.port === 465, auth: { user: cfg.user, pass: cfg.pass }, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000 });
    const n = (row.narrative as PerfNarrative | null) ?? null;
    await transport.sendMail({
      from: cfg.from, to, subject: `Daily Performance Report – ${row.organization.tradeName} – ${dmy}`,
      text: [`Daily Performance Report – ${longDay(day)}`, "", n ? `Overall picture: ${n.overall}` : "", ...(n?.critical.length ? ["", "Critical focus areas:", ...n.critical.map((c, i) => `${i + 1}. ${c}`)] : []), ...(n?.actions.length ? ["", "Actions for you (Admin):", ...n.actions.map((a) => `- ${a.text} (Owner: ${a.owner}; Due: ${a.due})`)] : []), ...(n?.news ? ["", `${n.news.title}: ${n.news.text}`] : []), "", "The full dashboard is attached as a PDF.", `${baseUrl()}/new/dashboard`].join("\n"),
      html: perfMailHtml(row.organization.tradeName, day, dims, n, `${baseUrl()}/new/dashboard`),
      attachments: [{ filename: `Daily_Performance_Report_${dmy}.pdf`, content: pdf, contentType: "application/pdf" }],
    });
    result = { status: "SENT", to };
  } catch (e) {
    result = { status: "FAILED", to, error: (e instanceof Error ? e.message : "Send failed").slice(0, 400) };
    console.error("Performance report mail failed", result.error);
  }
  if (!toOverride?.length) {
    await prisma.aiReport.update({ where: { id: reportId }, data: { mailStatus: result.status, mailTo: to.join(", "), mailError: result.error ?? null, mailedAt: new Date() } }).catch(() => undefined);
  }
  return result;
}

// ---------------------------------------------------------------- 18:00 IST

let running = false;
/**
 * Called by the 15-minute scheduled sweep (and so at 18:00 IST): once a day after 18:00, for each firm
 * with AI Reporting, make that day's report and mail it. A failed run is tried again on the next call;
 * a failed mail is retried until 22:00; a run stuck for 20 minutes is marked failed.
 */
export async function runPerfReports(force = false) {
  if (running) return { busy: true, results: [] };
  running = true;
  const out: { firm: string; report?: string; mail?: string; error?: string }[] = [];
  try {
    for (const organizationId of await aiReportFirms()) {
      try {
        const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { timezone: true } });
        const now = new Date();
        const minute = minutesOfDayInTz(now, org.timezone);
        if (!force && minute < EVENING_MINUTE) continue;
        const today = isoDateInTz(now, org.timezone);
        const slot = dateOnly(today);
        const existing = await prisma.aiReport.findUnique({ where: { organizationId_kind_scheduledFor: { organizationId, kind: PERF_KIND, scheduledFor: slot } } });
        // A summary made by hand earlier in the day is replaced by the 6 PM one.
        if (!existing || existing.status === "FAILED" || (existing.status === "DONE" && existing.trigger !== "SCHEDULED")) {
          const row = existing
            ? await prisma.aiReport.update({ where: { id: existing.id }, data: { status: "RUNNING", error: null, createdAt: now, trigger: "SCHEDULED" } })
            : await prisma.aiReport.create({ data: { organizationId, kind: PERF_KIND, scheduledFor: slot, trigger: "SCHEDULED" } }).catch(() => null);
          if (!row) continue;
          const report = await generatePerfReport(organizationId, { rowId: row.id });
          const mail = await mailPerfReport(report.id);
          out.push({ firm: organizationId, report: report.id, mail: mail.status });
        } else if (existing.status === "DONE" && existing.mailStatus !== "SENT" && existing.mailStatus !== "DISABLED" && minute < 22 * 60) {
          const mail = await mailPerfReport(existing.id);
          out.push({ firm: organizationId, report: existing.id, mail: mail.status });
        } else if (existing.status === "RUNNING" && now.getTime() - existing.createdAt.getTime() > 20 * 60_000) {
          await prisma.aiReport.update({ where: { id: existing.id }, data: { status: "FAILED", error: "Did not finish (timed out)." } });
        }
      } catch (e) {
        out.push({ firm: organizationId, error: e instanceof Error ? e.message : String(e) });
        console.error("Performance report failed", e instanceof Error ? e.message : e);
      }
    }
  } finally {
    running = false;
  }
  return { busy: false, results: out };
}

export type { DimKey };
