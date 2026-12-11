import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { prisma } from "@/lib/db";
import { dateOnly, isoDateInTz, minutesOfDayInTz } from "@/lib/dates";
import { streamStep } from "@/lib/ai/deepseek";
import { aiReportFirms, reportMailConfig } from "@/lib/services/ai-report";
import type { Scope } from "./compute";
import { CHARTS2, KPI2_ORDER, KPIS2, PAGE1_CHARTS, PAGE2_CHARTS } from "./compute2";
import { filtersKey, type Filters } from "./filters";
import { longDay, resolvePeriod, shiftIso, type PeriodKey } from "./period";
import { chartFact, kpiFact, perfMailTo } from "./report";
import type { ChartWidget, Kpi, Status } from "./types";

// The "AI Summary & Action Plan" of the second Daily Performance Report (/new/dashboard2): at 18:00 IST
// the model reads all 28 KPIs and 27 charts and writes the overall picture, the biggest changes, the
// critical focus areas, the actions, the staff to review (facts only), the good news and three questions
// to ask. Stored in ai_reports (kind PERF2) and mailed with both pages of the dashboard as a PDF to the
// same address as the first report (amit@analytx4t.com; PERF_REPORT_MAIL_TO overrides). "Ask AI" answers
// a question from the figures of the period and filters on screen.

export const PERF2_KIND = "PERF2";
const EVENING_MINUTE = 18 * 60;

export type Perf2Narrative = {
  overall: string;
  changes: { text: string; dir: "up" | "down" | "flat"; good: boolean | null }[];
  critical: string[];
  actions: { text: string; owner: string; due: string }[];
  staff: string[];
  good: string | null;
  questions: string[];
};
export type Perf2Report = { id: string; day: string; completedAt: string; narrative: Perf2Narrative | null; error: string | null; mailStatus: string | null };

// ---------------------------------------------------------------- the figures

export async function snapshot2(s: Scope) {
  const [kpis, charts] = await Promise.all([
    Promise.all(KPI2_ORDER.map((k) => KPIS2[k](s).catch(() => null))),
    Promise.all([...PAGE1_CHARTS, ...PAGE2_CHARTS].map((c) => CHARTS2[c](s).catch(() => null))),
  ]);
  return { kpis: kpis.filter((k): k is Kpi => !!k), charts: charts.filter((c): c is ChartWidget => !!c) };
}
export type Snapshot2 = Awaited<ReturnType<typeof snapshot2>>;

function chartFact2(c: ChartWidget) {
  const ch = c.chart;
  if (ch.type === "table") return { chart: c.title, columns: ch.columns, rows: ch.rows.slice(0, 15).map((r) => r.cells), total: ch.rows.length };
  if (ch.type === "heat") return { chart: c.title, columns: ch.cols, rows: ch.rows.slice(0, 20).map((r, i) => ({ name: r, values: ch.values[i] })), ...(ch.mode === "calendar" ? { key: "0 filed, 1 missing, 2 leave/off, 3 today not over, null not present" } : {}) };
  if (ch.type === "gauge") return { chart: c.title, value: ch.value, previous: ch.prev ?? null };
  return chartFact(c);
}
const factsOf = (snap: Snapshot2, meta: { firm: string; day: string; period: string; comparison: string; filters?: string }) => ({
  firm: meta.firm, date: longDay(meta.day), period: meta.period, comparedWith: meta.comparison, ...(meta.filters ? { filters: meta.filters } : {}),
  kpis: snap.kpis.map(kpiFact), charts: snap.charts.map(chartFact2).filter(Boolean),
});

// ---------------------------------------------------------------- the evening summary

const SYSTEM = `You are the analyst of an Indian CA / accounting practice. You read today's Daily Performance Report (28 KPIs with status, change and list, and 27 charts, comparing the period with the previous one) and write the "AI Summary & Action Plan" for the administrator.
Rules:
- Use ONLY the figures, names and dates in the JSON. Never invent a number, a person, a client or a date. Round as the report does.
- Plain, direct business English. Short. Every line carries a figure or a name.
- Status words: GOOD, WATCH, BAD. TREND means "no benchmark".
- Decide yourself what matters today. Leave a list empty when there is nothing worth saying.
Reply with JSON only, in exactly this shape:
{"overall":"…","changes":[{"text":"Utilisation up 4 pts to 68%","dir":"up","good":true}],"critical":["…"],"actions":[{"text":"…","owner":"…","due":"…"}],"staff":["Neha: 5 overdue tasks, utilisation 44%."],"good":"…","questions":["Why is utilisation low today?"]}
- overall: the overall picture in one or two sentences (max 240 characters).
- changes: the 3 to 5 biggest changes against the comparison period, each max 70 characters, with "dir" up / down / flat and "good" true (better), false (worse) or null (no benchmark).
- critical: 0 to 3 critical focus areas, most serious first, each max 130 characters with figures.
- actions: 0 to 5 concrete actions, most urgent first; "text" max 140 characters naming the people, counts or clients; "owner" is who does it (Admin, Team Leaders, Employees, Client Handlers, Payroll, or a named person); "due" is when (Today, Today 6 PM, Tomorrow, This week, By Friday).
- staff: 0 to 4 people worth a review, facts only, no judgement, each "Name: figures." max 90 characters.
- good: the single most notable good news against the comparison period (max 200 characters), or null.
- questions: exactly 3 short questions (max 60 characters each) the administrator could ask about today's figures.`;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
function clean(raw: unknown): Perf2Narrative | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const overall = str(r.overall, 400);
  if (!overall) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const changes = list(r.changes).flatMap((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const text = str(o.text, 110);
    const dir = o.dir === "up" || o.dir === "down" ? o.dir : "flat";
    return text ? [{ text, dir: dir as "up" | "down" | "flat", good: typeof o.good === "boolean" ? o.good : null }] : [];
  }).slice(0, 5);
  const critical = list(r.critical).map((c) => str(c, 200)).filter(Boolean).slice(0, 3);
  const actions = list(r.actions).flatMap((a) => {
    const o = (a ?? {}) as Record<string, unknown>;
    const text = str(o.text, 220).replace(/^\d+[.)]\s*/, "");
    return text ? [{ text, owner: str(o.owner, 40) || "Admin", due: str(o.due, 30) || "Today" }] : [];
  }).slice(0, 5);
  const staff = list(r.staff).map((c) => str(c, 140).replace(/^[•\-–]\s*/, "")).filter(Boolean).slice(0, 4);
  const good = str(r.good, 300) || null;
  const questions = list(r.questions).map((c) => str(c, 90)).filter(Boolean).slice(0, 3);
  return { overall, changes, critical, actions, staff, good, questions };
}

export async function writePerf2Narrative(snap: Snapshot2, meta: { firm: string; day: string; period: string; comparison: string }): Promise<Perf2Narrative> {
  const facts = factsOf(snap, meta);
  let last: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 120_000);
      const step = await streamStep([{ role: "system", content: SYSTEM }, { role: "user", content: JSON.stringify(facts) }], { signal: ctrl.signal, maxTokens: 3000, thinking: false }).finally(() => clearTimeout(timer));
      const json = step.content.slice(step.content.indexOf("{"), step.content.lastIndexOf("}") + 1);
      const out = clean(JSON.parse(json));
      if (out) return out;
      last = new Error("The model's answer was not in the expected shape.");
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error("The AI summary could not be written.");
}

// ---------------------------------------------------------------- Ask AI (a question about the figures on screen)

const ASK_SYSTEM = `You answer the administrator's question about the Daily Performance Report of an Indian CA / accounting practice, from the JSON of its 28 KPIs (with their lists) and 27 charts for the period and filters on screen.
- Use ONLY the figures, names and dates in the JSON; if the answer is not in it, say so in one line and say which part of the ERP would show it.
- Answer in plain English, at most 120 words; short bullet points ("- ") when listing. Every line carries a figure or a name. No headings, no tables, no markdown bold.`;
const askCache = new Map<string, { at: number; facts: unknown }>();
export async function askPerf2(s: Scope, question: string, history: { q: string; a: string }[]): Promise<string> {
  const key = `${s.orgId}|${s.period.key}|${s.period.cur.from}|${s.period.cur.to}|${filtersKey(s.f)}`;
  const now = Date.now();
  for (const [k, v] of askCache) if (now - v.at > 5 * 60_000) askCache.delete(k);
  let facts = askCache.get(key)?.facts;
  if (!facts) {
    facts = factsOf(await snapshot2(s), { firm: s.firm, day: s.period.cur.to, period: s.period.curText, comparison: s.period.prevText, filters: filtersKey(s.f).replace(/&?\w+=(?=&|$)/g, "") || undefined });
    askCache.set(key, { at: now, facts });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90_000);
  const step = await streamStep([
    { role: "system", content: ASK_SYSTEM },
    { role: "user", content: `Report JSON:\n${JSON.stringify(facts)}` },
    ...history.slice(-3).flatMap((h) => [{ role: "user" as const, content: h.q }, { role: "assistant" as const, content: h.a }]),
    { role: "user", content: question },
  ], { signal: ctrl.signal, maxTokens: 900, thinking: false }).finally(() => clearTimeout(timer));
  return step.content.replace(/\*\*/g, "").trim() || "No answer came back. Please ask again.";
}

// ---------------------------------------------------------------- stored report

async function scopeFor(organizationId: string, period: { period?: PeriodKey; from?: string; to?: string } = {}, f?: Filters): Promise<Scope> {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { tradeName: true, timezone: true } });
  const today = isoDateInTz(new Date(), org.timezone);
  const hol = await prisma.holiday.findMany({ where: { organizationId, holidayDate: { gte: dateOnly(shiftIso(today, -60)), lte: dateOnly(today) } }, select: { holidayDate: true } });
  return { orgId: organizationId, tz: org.timezone, firm: org.tradeName, period: resolvePeriod(period, today, new Set(hol.map((h) => h.holidayDate.toISOString().slice(0, 10)))), rid: randomUUID(), f };
}
const toReport = (r: { id: string; scheduledFor: Date | null; completedAt: Date | null; createdAt: Date; narrative: unknown; error: string | null; mailStatus: string | null }): Perf2Report => ({
  id: r.id, day: (r.scheduledFor ?? r.createdAt).toISOString().slice(0, 10), completedAt: (r.completedAt ?? r.createdAt).toISOString(),
  narrative: (r.narrative as Perf2Narrative | null) ?? null, error: r.error, mailStatus: r.mailStatus,
});
const SELECT = { id: true, scheduledFor: true, completedAt: true, createdAt: true, narrative: true, error: true, mailStatus: true } as const;

/** The summary shown on the page: that day's evening summary, else the newest one before it. */
export async function perf2ReportFor(organizationId: string, day: string): Promise<Perf2Report | null> {
  const r = await prisma.aiReport.findFirst({ where: { organizationId, kind: PERF2_KIND, status: "DONE", scheduledFor: { lte: dateOnly(day) } }, orderBy: { scheduledFor: "desc" }, select: SELECT });
  return r ? toReport(r) : null;
}

export async function generatePerf2Report(organizationId: string, opts: { rowId?: string; trigger?: "SCHEDULED" | "MANUAL"; yesterday?: boolean } = {}): Promise<Perf2Report> {
  const s = await scopeFor(organizationId, opts.yesterday ? { period: "yesterday" } : {});
  const day = s.period.cur.to;
  const row = opts.rowId
    ? { id: opts.rowId }
    : await prisma.aiReport.upsert({
      where: { organizationId_kind_scheduledFor: { organizationId, kind: PERF2_KIND, scheduledFor: dateOnly(day) } },
      update: { status: "RUNNING", error: null, createdAt: new Date() },
      create: { organizationId, kind: PERF2_KIND, scheduledFor: dateOnly(day), trigger: opts.trigger ?? "MANUAL" },
    });
  try {
    const snap = await snapshot2(s);
    let narrative: Perf2Narrative | null = null;
    let error: string | null = null;
    try {
      narrative = await writePerf2Narrative(snap, { firm: s.firm, day, period: s.period.curText, comparison: s.period.prevText });
    } catch (e) {
      error = `AI summary: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`;
      console.error("Performance report 2 narrative failed", error);
    }
    const data = { period: s.period, kpis: snap.kpis.map(({ detail: _d, ...k }) => k) };
    const done = await prisma.aiReport.update({ where: { id: row.id }, data: { status: "DONE", data: JSON.parse(JSON.stringify(data)), narrative: narrative ?? undefined, error, completedAt: new Date() }, select: SELECT });
    return toReport(done);
  } catch (e) {
    await prisma.aiReport.update({ where: { id: row.id }, data: { status: "FAILED", error: (e instanceof Error ? e.message : String(e)).slice(0, 500) } }).catch(() => undefined);
    throw e;
  }
}

// ---------------------------------------------------------------- PDF: both pages, one PDF page each

const secret = () => process.env.BETTER_AUTH_SECRET ?? "";
const sign = (payload: string) => createHmac("sha256", secret()).update(`perf2:${payload}`).digest("base64url");
export function perf2PrintToken(organizationId: string, query: string, ttlSeconds = 300) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${exp}.${sign(`${organizationId}|${query}|${exp}`)}`;
}
export function checkPerf2PrintToken(organizationId: string, query: string, token: string | null | undefined) {
  const [exp, sig] = (token ?? "").split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000 || !secret()) return false;
  const want = Buffer.from(sign(`${organizationId}|${query}|${exp}`));
  const got = Buffer.from(sig);
  return got.length === want.length && timingSafeEqual(got, want);
}
/** The query a print page is signed for: period, from, to and the five filters — in that order. */
export function print2Query(p: Record<string, string | null | undefined>) {
  const q = new URLSearchParams();
  for (const k of ["period", "from", "to", "staff", "client", "service", "dept", "work"]) if (p[k]) q.set(k, p[k]!);
  return q.toString();
}

const baseUrl = () => (process.env.AI_REPORT_BASE_URL || process.env.BETTER_AUTH_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
let printing: Promise<unknown> = Promise.resolve();
/** Page 1 and page 2 of the dashboard, 1800 px wide, one PDF page each. */
export async function perf2Pdf(organizationId: string, query: string): Promise<Buffer> {
  const run = printing.then(async () => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    try {
      const page = await browser.newPage({ viewport: { width: 1800, height: 1200 }, deviceScaleFactor: 1 });
      const url = `${baseUrl()}/print/perf2?o=${organizationId}${query ? `&${query}` : ""}&t=${perf2PrintToken(organizationId, query)}`;
      const res = await page.goto(url, { waitUntil: "networkidle", timeout: 150_000 });
      if (!res?.ok()) throw new Error(`Print page answered ${res?.status() ?? "nothing"}`);
      await page.waitForSelector("[data-perf-ready]", { timeout: 150_000 });
      await page.waitForFunction(() => document.querySelectorAll("[data-skeleton]").length === 0, undefined, { timeout: 150_000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);
      // Every page as tall as the taller one, so each fits one PDF page.
      const height = await page.evaluate(() => Math.ceil(Math.max(...[...document.querySelectorAll<HTMLElement>("[data-print-page]")].map((el) => el.getBoundingClientRect().height))));
      await page.evaluate((h) => { for (const el of document.querySelectorAll<HTMLElement>("[data-print-page]")) el.style.height = `${h}px`; }, height);
      await page.emulateMedia({ media: "screen" });
      return await page.pdf({ width: "1800px", height: `${height}px`, printBackground: true, margin: { top: "0", bottom: "0", left: "0", right: "0" } });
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

export function perf2MailHtml(firm: string, day: string, snap: Snapshot2, n: Perf2Narrative | null, link: string) {
  const sect = (t: string) => `<div style="margin:18px 0 6px;font-size:13px;font-weight:700;letter-spacing:.04em;color:#1c2452;border-bottom:1px solid #e3e6ec;padding-bottom:4px">${t}</div>`;
  const arrow = (c: Perf2Narrative["changes"][number]) => `<span style="color:${c.good === true ? "#1e7b4f" : c.good === false ? "#c0392b" : "#6b7280"}">${c.dir === "up" ? "▲" : c.dir === "down" ? "▼" : "="}</span>`;
  const ai = n ? [
    sect("OVERALL PICTURE"), `<p style="margin:0">${esc(n.overall)}</p>`,
    n.changes.length ? sect("BIGGEST CHANGES") + n.changes.map((c) => `<p style="margin:0 0 4px">${arrow(c)} ${esc(c.text)}</p>`).join("") : "",
    n.critical.length ? sect("CRITICAL FOCUS AREAS") + `<ol style="margin:0;padding-left:20px">${n.critical.map((c) => `<li style="margin-bottom:4px">${esc(c)}</li>`).join("")}</ol>` : "",
    n.actions.length ? sect("ACTIONS FOR YOU (ADMIN)") + n.actions.map((a) => `<p style="margin:0 0 8px">☐ ${esc(a.text)}<br><span style="color:#5b3fd1;font-weight:700">Owner: ${esc(a.owner)}</span> &nbsp;·&nbsp; <b>Due: ${esc(a.due)}</b></p>`).join("") : "",
    n.staff.length ? sect("STAFF TO REVIEW (FACTS ONLY)") + n.staff.map((x) => `<p style="margin:0 0 4px">• ${esc(x)}</p>`).join("") : "",
    n.good ? sect("GOOD NEWS") + `<p style="margin:0">${esc(n.good)}</p>` : "",
  ].join("") : `<p style="color:#b42318">The AI summary could not be written this evening; the figures below and the attached PDF are complete.</p>`;
  const rows = snap.kpis.map((k) => `<tr><td style="padding:3px 8px;border-top:1px solid #eef0f3">${esc(k.label)}</td><td style="padding:3px 8px;border-top:1px solid #eef0f3;font-weight:700">${esc(k.value)} <span style="font-weight:400;color:#5d6470;font-size:12px">${esc(k.sub)}</span></td><td style="padding:3px 8px;border-top:1px solid #eef0f3">${chip(k.status)}</td><td style="padding:3px 8px;border-top:1px solid #eef0f3;font-size:12px;color:${k.delta?.good === true ? "#1e7b4f" : k.delta?.good === false ? "#b42318" : "#5d6470"}">${k.delta ? `${k.delta.dir === "up" ? "▲" : k.delta.dir === "down" ? "▼" : "="} ${esc(k.delta.text)} vs ${esc(k.delta.prev)}` : ""}</td></tr>`).join("");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;max-width:760px">
<div style="background:#1c2452;color:#fff;padding:14px 18px;border-radius:8px 8px 0 0"><div style="font-size:18px;font-weight:700">Daily Performance Report</div><div style="font-size:12px;opacity:.8">${esc(firm)} · ${esc(longDay(day))} · Generated 6:00 PM IST · 2 pages</div></div>
<div style="border:1px solid #e3e6ec;border-top:0;padding:4px 18px 18px;border-radius:0 0 8px 8px">
<div style="margin-top:14px;font-size:15px;font-weight:700;color:#3b5bf6">AI Summary &amp; Action Plan</div>${ai}
${sect("KEY PERFORMANCE INDICATORS (TODAY vs PREVIOUS WORKING DAY)")}<table style="border-collapse:collapse;width:100%;font-size:13px">${rows}</table>
<p style="margin-top:18px;font-size:12px;color:#5d6470">Both pages of the dashboard (28 KPIs, 27 charts and this summary) are attached as a PDF. Live dashboard: <a href="${esc(link)}">${esc(link)}</a></p>
</div></div>`;
}

let transport: Transporter | null = null;
/** Mails the evening summary with both pages of the dashboard as a PDF, and records the result. Never throws. */
export async function mailPerf2Report(reportId: string, toOverride?: string[]): Promise<{ status: "SENT" | "FAILED" | "DISABLED"; to: string[]; error?: string }> {
  const cfg = reportMailConfig();
  const to = toOverride?.length ? toOverride : perfMailTo();
  if (!cfg.host || !cfg.user || !cfg.pass || !to.length) return { status: "DISABLED", to, error: "Report mail is not configured (AI_REPORT_SMTP_*)." };
  const row = await prisma.aiReport.findUniqueOrThrow({ where: { id: reportId }, select: { organizationId: true, scheduledFor: true, narrative: true, organization: { select: { tradeName: true } } } });
  let result: { status: "SENT" | "FAILED"; to: string[]; error?: string };
  try {
    const today = await scopeFor(row.organizationId);
    const day = row.scheduledFor?.toISOString().slice(0, 10) ?? today.period.cur.to;
    const which = day === today.period.today ? {} : day === shiftIso(today.period.today, -1) ? { period: "yesterday" as const } : { period: "custom" as const, from: day, to: day };
    const s = day === today.period.today ? today : await scopeFor(row.organizationId, which);
    const snap = await snapshot2(s);
    const pdf = await perf2Pdf(row.organizationId, print2Query(which));
    const dmy = `${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)}`;
    transport ??= nodemailer.createTransport({ host: cfg.host, port: cfg.port, secure: cfg.port === 465, auth: { user: cfg.user, pass: cfg.pass }, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000 });
    const n = (row.narrative as Perf2Narrative | null) ?? null;
    const link = `${baseUrl()}/new/dashboard2`;
    await transport.sendMail({
      from: cfg.from, to, subject: `Daily Performance Report (2 pages) – ${row.organization.tradeName} – ${dmy}`,
      text: [`Daily Performance Report (2 pages) – ${longDay(day)}`, "", n ? `Overall picture: ${n.overall}` : "", ...(n?.changes.length ? ["", "Biggest changes:", ...n.changes.map((c) => `- ${c.text}`)] : []), ...(n?.critical.length ? ["", "Critical focus areas:", ...n.critical.map((c, i) => `${i + 1}. ${c}`)] : []), ...(n?.actions.length ? ["", "Actions for you (Admin):", ...n.actions.map((a) => `- ${a.text} (Owner: ${a.owner}; Due: ${a.due})`)] : []), ...(n?.staff.length ? ["", "Staff to review:", ...n.staff.map((x) => `- ${x}`)] : []), ...(n?.good ? ["", `Good news: ${n.good}`] : []), "", "Both pages of the dashboard are attached as a PDF.", link].join("\n"),
      html: perf2MailHtml(row.organization.tradeName, day, snap, n, link),
      attachments: [{ filename: `Daily_Performance_Report_2_pages_${dmy}.pdf`, content: pdf, contentType: "application/pdf" }],
    });
    result = { status: "SENT", to };
  } catch (e) {
    result = { status: "FAILED", to, error: (e instanceof Error ? e.message : "Send failed").slice(0, 400) };
    console.error("Performance report 2 mail failed", result.error);
  }
  if (!toOverride?.length) await prisma.aiReport.update({ where: { id: reportId }, data: { mailStatus: result.status, mailTo: to.join(", "), mailError: result.error ?? null, mailedAt: new Date() } }).catch(() => undefined);
  return result;
}

// ---------------------------------------------------------------- 18:00 IST (after the first report, so only one browser prints at a time)

let running = false;
export async function runPerf2Reports(force = false) {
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
        const slot = dateOnly(isoDateInTz(now, org.timezone));
        const existing = await prisma.aiReport.findUnique({ where: { organizationId_kind_scheduledFor: { organizationId, kind: PERF2_KIND, scheduledFor: slot } } });
        if (!existing || existing.status === "FAILED" || (existing.status === "DONE" && existing.trigger !== "SCHEDULED")) {
          const row = existing
            ? await prisma.aiReport.update({ where: { id: existing.id }, data: { status: "RUNNING", error: null, createdAt: now, trigger: "SCHEDULED" } })
            : await prisma.aiReport.create({ data: { organizationId, kind: PERF2_KIND, scheduledFor: slot, trigger: "SCHEDULED" } }).catch(() => null);
          if (!row) continue;
          const report = await generatePerf2Report(organizationId, { rowId: row.id });
          const mail = await mailPerf2Report(report.id);
          out.push({ firm: organizationId, report: report.id, mail: mail.status });
        } else if (existing.status === "DONE" && existing.mailStatus !== "SENT" && existing.mailStatus !== "DISABLED" && minute < 22 * 60) {
          const mail = await mailPerf2Report(existing.id);
          out.push({ firm: organizationId, report: existing.id, mail: mail.status });
        } else if (existing.status === "RUNNING" && now.getTime() - existing.createdAt.getTime() > 20 * 60_000) {
          await prisma.aiReport.update({ where: { id: existing.id }, data: { status: "FAILED", error: "Did not finish (timed out)." } });
        }
      } catch (e) {
        out.push({ firm: organizationId, error: e instanceof Error ? e.message : String(e) });
        console.error("Performance report 2 failed", e instanceof Error ? e.message : e);
      }
    }
  } finally {
    running = false;
  }
  return { busy: false, results: out };
}
