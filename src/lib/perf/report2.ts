import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { prisma } from "@/lib/db";
import { dateOnly, isoDateInTz, minutesOfDayInTz } from "@/lib/dates";
import { streamStep } from "@/lib/ai/deepseek";
import { aiReportFirms, reportMailConfig } from "@/lib/services/ai-report";
import type { Scope } from "./compute";
import { CHARTS2, KPI2_ORDER, KPIS2, PAGE1_CHARTS, PAGE2_CHARTS } from "./compute2";
import type { Filters } from "./filters";
import { longDay, resolvePeriod, shiftIso, type PeriodKey } from "./period";
import { chartFact, kpiFact, perfMailTo } from "./report";
import type { ChartWidget, Kpi, Status } from "./types";

// The AI "Daily Management Report" of the second Daily Performance Report (/new/dashboard2), in the
// client's format (sample PDF of 16 Dec 2026, simple paragraphs): management overview, key management
// highlights for 4 fixed areas (resource utilisation, employee productivity, client engagements,
// operational efficiency), 4–5 priority actions with owner / when, what to check on the next working
// day and a closing note. Written at 18:00 IST from all
// 28 KPIs and 27 charts, stored in ai_reports (kind PERF2) and mailed with both pages of the dashboard
// as a PDF (amit@analytx4t.com; PERF_REPORT_MAIL_TO overrides). A report only: no chat, no questions (16 Dec).

export const PERF2_KIND = "PERF2";
const EVENING_MINUTE = 18 * 60;

/** The 4 fixed areas of "Key points", in the order of the client's Daily Management Report (14 Dec 2026). */
export const PERF2_AREAS = [
  { key: "time", label: "Resource utilisation", hint: "Team time" },
  { key: "work", label: "Employee productivity", hint: "Work progress" },
  { key: "clients", label: "Client engagements", hint: "Clients & engagements" },
  { key: "flow", label: "Operational efficiency", hint: "Approvals & task queue" },
] as const;
export type Perf2Area = (typeof PERF2_AREAS)[number]["key"];

/** Text may mark key figures with **…**; the page and the mail show them in bold. */
export type Perf2Narrative = {
  v: 2;
  overview: string;
  highlights: { area: Perf2Area; text: string }[];
  actions: { title: string; detail: string; owner: string; timing: string; check: string }[];
  next: string;
  /** One closing line (a caution about the figures), shown in italics. Empty in reports written before 17 Dec 2026. */
  note: string;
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

const SYSTEM = `You write the "Daily Management Report" of an Indian CA / accounting practice for the owner (admin), who is the one reading it. You read the Daily Performance Report as JSON: 28 KPIs (value, status, change against the comparison period, and the list behind each) and 27 charts.
Write it the way a sensible office manager would explain the day to the owner: simple, everyday English, full sentences, no jargon, no long or technical words, no bullet fragments. Anyone in the office should understand every sentence on the first reading. Prefer "staff", "work", "late", "waiting", "not yet given to anyone", "check" over words like "material", "accountable", "validate", "ageing", "allocation", "throughput", "bandwidth", "KPI".
Write in full paragraphs that give the figure, what it means and what should be done, like this example of one area:
"Staff have recorded work for 68.5% of their available time, against the expected range of 75–95%. Eight employees have little or no work recorded, while eight have high workloads, including two above 100%. However, 19.5% of timesheet records are missing, so you should check the records before drawing conclusions."

Rules:
- The reader is the admin: speak to them as "you" ("you should clear …", "your team"). Never write "Admin", "the admin" or "the administrator".
- Use ONLY the figures, names, clients and dates in the JSON. Never invent a number, person, client, target, reason or date. Round as the report does. Write numbers as figures ("224 tasks"); small counts may be words ("eight employees").
- Do not guess why something happened. The figures show what happened, not why: say "check why" instead of giving a cause. If a figure looks wrong (for example a negative number of days, or a date in the future), say it looks like a data entry error that needs to be corrected.
- Low recorded hours can come from missing timesheets: if timesheets are missing, say so before judging anyone's workload.
- Late client work can be waiting on the client or on us: treat those two differently when the data shows which.
- If a figure is 0, empty or "—" (no data, a holiday, a weekend, early in the day), say that plainly. Never pretend there is a problem or a success the data does not show. If the data cannot show something yet (for example timesheets not linked to services), say what is missing so it can be fixed.
- Mark key figures in **double stars**, e.g. "**255 overdue tasks**". At most 2 marked phrases per paragraph.
- Status words in the JSON: GOOD, WATCH, BAD; TREND means no target.

Reply with JSON only, in exactly this shape:
{"overview":"…","highlights":{"time":"…","work":"…","clients":"…","flow":"…"},"actions":[{"title":"…","detail":"…","owner":"…","timing":"…"}],"next":"…","note":"…"}
- overview: "Management overview" (do not repeat this heading). Start with a short verdict of 3 to 6 words in double stars, e.g. "**Work is getting delayed.**" or "**A steady day with a few gaps.**", then 2 to 3 sentences (250 to 420 characters in all) with the two or three figures that matter most and who needs to act.
- highlights: one paragraph per area, 3 to 4 full sentences each (300 to 480 characters): what the figure is, how it compares with the expected range or the earlier period, the people / desks / clients behind it, and what should be done or checked.
  time = resource utilisation: recorded time against its expected range, staff with little or no work recorded and staff with high workloads, missing timesheets.
  work = employee productivity: tasks closed, the on-time rate, overdue tasks and how long they have been pending, the desk or person with the most overdue work.
  clients = client engagements: client hours and the biggest client, engagements behind plan or not closed, pending client work and waiting time, anything the data cannot show yet.
  flow = operational efficiency: tasks waiting for review or approval and the oldest one, tasks not yet given to anyone, missing timesheet days, late arrivals, absences and penalties.
- actions: 4 to 5 things to do, most urgent first. "title" max 50 characters, a short instruction starting with a verb ("Clear tasks waiting for review"); "detail" 2 full sentences (120 to 260 characters): what exactly to do, with the counts, people or clients, and where to start; "owner" who does it (You, Your office team, Team leads, Team leads with you, Relevant team lead, You with engagement leads, Payroll, or a named person); "timing" when, in a few plain words, e.g. "Today", "By the next working day", "Start today; first tasks cleared by the next working day", "Within two working days", "This week".
- next: "Next working day – what to check" (do not repeat this heading): 3 to 4 sentences (250 to 450 characters) on what to look at on the next working day to see whether today's problems have moved, using the same figures.
- note: one sentence (max 200 characters): the main caution in reading these figures (for example missing timesheets making utilisation incomplete), ending with "Refer to the dashboard for full details."`;

const str = (v: unknown, max: number) => {
  if (typeof v !== "string") return "";
  let t = v.replace(/\s+/g, " ").trim();
  if (t.length > max) t = `${t.slice(0, max).replace(/\s+\S*$/, "")}…`;
  // An unpaired ** would bold the rest of the line: drop them all.
  return (t.match(/\*\*/g)?.length ?? 0) % 2 ? t.replace(/\*\*/g, "") : t;
};
const plain = (t: string) => t.replace(/\*\*/g, "");
const list = (v: unknown) => (Array.isArray(v) ? v : []);
function clean(raw: unknown): Perf2Narrative | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const overview = str(r.overview, 620);
  if (!overview) return null;
  const h = (r.highlights && typeof r.highlights === "object" ? r.highlights : {}) as Record<string, unknown>;
  const highlights = PERF2_AREAS.map((a) => ({ area: a.key, text: str(h[a.key], 640) })).filter((x) => x.text);
  const actions = list(r.actions).flatMap((a) => {
    const o = (a ?? {}) as Record<string, unknown>;
    const title = plain(str(o.title, 90)).replace(/^\d+[.)]\s*/, "");
    const detail = str(o.detail, 380);
    return title || detail ? [{ title: title || plain(detail).slice(0, 60), detail: title ? detail : "", owner: plain(str(o.owner, 60)) || "You", timing: plain(str(o.timing, 90)) || "Today", check: plain(str(o.check, 160)) }] : [];
  }).slice(0, 5);
  const next = str(r.next, 620).replace(/^(next working day|tomorrow)[^:]{0,30}:\s*/i, "");
  const note = plain(str(r.note, 260)).replace(/^note:\s*/i, "");
  return { v: 2, overview, highlights, actions, next, note };
}

/** A stored narrative in today's shape. Summaries written before 16 Dec 2026 had another shape: their text is carried over. */
export function readPerf2Narrative(raw: unknown): Perf2Narrative | null {
  const n = readStored(raw);
  if (!n) return null;
  return { ...n, overview: youify(n.overview), highlights: n.highlights.map((h) => ({ ...h, text: youify(h.text) })), actions: n.actions.map((a) => ({ ...a, title: youify(a.title), detail: youify(a.detail), owner: youify(a.owner), check: youify(a.check) })), next: youify(n.next), note: youify(n.note) };
}

/**
 * The report is read by the admin, so "Admin should check …" reads as "You should check …" (client, 17 Dec 2026).
 * The prompt asks for "you" since then; this turns the reports written before into the same wording.
 */
export function youify(text: string): string {
  if (!text || !/\badmin/i.test(text)) return text;
  const A = String.raw`\b(?:the\s+)?admin(?:istrator)?`;
  const verbs: Record<string, string> = { has: "have", is: "are", was: "were", needs: "need", wants: "want", does: "do" };
  return text
    .replace(new RegExp(`${A}'s\\b`, "gi"), "your")
    .replace(new RegExp(`${A}\\s+team\\b`, "gi"), "your team")
    .replace(new RegExp(`${A}\\s+(has|is|was|needs|wants|does)\\b`, "gi"), (_m, v: string) => `you ${verbs[v.toLowerCase()]}`)
    .replace(new RegExp(`${A}\\b`, "gi"), "you")
    .replace(/(^|[.!?:]\s+|\*\*)you(r?)\b/g, (_m, pre: string, r: string) => `${pre}You${r}`);
}

function readStored(raw: unknown): Perf2Narrative | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.v === 2) return { v: 2, overview: String(r.overview ?? ""), highlights: list(r.highlights) as Perf2Narrative["highlights"], actions: list(r.actions) as Perf2Narrative["actions"], next: String(r.next ?? ""), note: String(r.note ?? "") };
  const overall = str(r.overall, 520);
  if (!overall) return null;
  const actions = list(r.actions).flatMap((a) => {
    const o = (a ?? {}) as Record<string, unknown>;
    const text = str(o.text, 220);
    return text ? [{ title: text, detail: "", owner: str(o.owner, 40) || "Admin", timing: str(o.due, 30) || "Today", check: "" }] : [];
  }).slice(0, 4);
  return { v: 2, overview: overall, highlights: [], actions, next: "", note: "" };
}

export async function writePerf2Narrative(snap: Snapshot2, meta: { firm: string; day: string; period: string; comparison: string }): Promise<Perf2Narrative> {
  const facts = factsOf(snap, meta);
  let last: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 120_000);
      const step = await streamStep([{ role: "system", content: SYSTEM }, { role: "user", content: JSON.stringify(facts) }], { signal: ctrl.signal, maxTokens: 4500, thinking: false }).finally(() => clearTimeout(timer));
      const json = step.content.slice(step.content.indexOf("{"), step.content.lastIndexOf("}") + 1);
      const out = clean(JSON.parse(json));
      if (out && (out.highlights.length === PERF2_AREAS.length || attempt > 0)) return out;
      last = new Error("The model's answer was not in the expected shape.");
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error("The AI summary could not be written.");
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
  narrative: readPerf2Narrative(r.narrative), error: r.error, mailStatus: r.mailStatus,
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
  for (const k of ["period", "from", "to", "staff", "client", "service", "dept", "work", "only", "view"]) if (p[k]) q.set(k, p[k]!);
  return q.toString();
}

const baseUrl = () => (process.env.AI_REPORT_BASE_URL || process.env.BETTER_AUTH_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
let printing: Promise<unknown> = Promise.resolve();
/** Page 1 and page 2 of the dashboard, 1800 px wide, one PDF page each; with only=report in the query, page 3 (the AI report) alone, 1000 px wide. */
export async function perf2Pdf(organizationId: string, query: string): Promise<Buffer> {
  const run = printing.then(async () => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    try {
      const width = /(^|&)only=report(&|$)/.test(query) ? 1000 : 1800;
      const page = await browser.newPage({ viewport: { width, height: 1200 }, deviceScaleFactor: 1 });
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
      return await page.pdf({ width: `${width}px`, height: `${height}px`, printBackground: true, margin: { top: "0", bottom: "0", left: "0", right: "0" } });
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
  const rich = (t: string) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  const ai = n ? [
    `<div style="margin-top:10px;background:#eef3fb;border:1px solid #d6e0f0;border-radius:6px;padding:10px 12px"><div style="font-weight:700;color:#1c2452;margin-bottom:2px">MANAGEMENT OVERVIEW</div>${rich(n.overview)}</div>`,
    n.highlights.length ? sect("1. KEY MANAGEMENT HIGHLIGHTS") + n.highlights.map((h) => `<div style="padding:8px 0;border-bottom:1px solid #eef0f3;font-size:13px"><div style="font-weight:700;color:#1c2452;font-size:12px;letter-spacing:.03em">${esc((PERF2_AREAS.find((a) => a.key === h.area)?.label ?? h.area).toUpperCase())}</div>${rich(h.text)}</div>`).join("") : "",
    n.actions.length ? sect("2. PRIORITY ACTIONS") + n.actions.map((a, i) => `<div style="padding:8px 10px;margin-bottom:6px;background:#f4f6fa;border-radius:6px;font-size:13px"><b>${i + 1}. ${esc(a.title)}</b>${a.detail ? `<br>${rich(a.detail)}` : ""} <b>Owner:</b> ${esc(a.owner)}. <b>When:</b> ${esc(a.timing)}.${a.check ? ` <b>Done when:</b> ${esc(a.check)}` : ""}</div>`).join("") : "",
    n.next ? sect("3. NEXT WORKING DAY – WHAT TO CHECK") + `<div style="background:#eef3fb;border-radius:6px;padding:10px 12px">${rich(n.next)}</div>` : "",
    n.note ? `<p style="margin:8px 0 0;font-size:12px;font-style:italic;color:#5d6470">Note: ${esc(n.note)}</p>` : "",
  ].join("") : `<p style="color:#b42318">The AI report could not be written this evening; the figures below and the attached PDF are complete.</p>`;
  const rows = snap.kpis.map((k) => `<tr><td style="padding:3px 8px;border-top:1px solid #eef0f3">${esc(k.label)}</td><td style="padding:3px 8px;border-top:1px solid #eef0f3;font-weight:700">${esc(k.value)} <span style="font-weight:400;color:#5d6470;font-size:12px">${esc(k.sub)}</span></td><td style="padding:3px 8px;border-top:1px solid #eef0f3">${chip(k.status)}</td><td style="padding:3px 8px;border-top:1px solid #eef0f3;font-size:12px;color:${k.delta?.good === true ? "#1e7b4f" : k.delta?.good === false ? "#b42318" : "#5d6470"}">${k.delta ? `${k.delta.dir === "up" ? "▲" : k.delta.dir === "down" ? "▼" : "="} ${esc(k.delta.text)} vs ${esc(k.delta.prev)}` : ""}</td></tr>`).join("");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;max-width:760px">
<div style="background:#1c2452;color:#fff;padding:14px 18px;border-radius:8px 8px 0 0"><div style="font-size:18px;font-weight:700">Daily Performance Report</div><div style="font-size:12px;opacity:.8">${esc(firm)} · ${esc(longDay(day))} · Generated 6:00 PM IST · 2 pages</div></div>
<div style="border:1px solid #e3e6ec;border-top:0;padding:4px 18px 18px;border-radius:0 0 8px 8px">
<div style="margin-top:14px;font-size:15px;font-weight:700;color:#3b5bf6">AI Powered Daily Report</div>${ai}
${sect("KEY PERFORMANCE INDICATORS (TODAY vs PREVIOUS WORKING DAY)")}<table style="border-collapse:collapse;width:100%;font-size:13px">${rows}</table>
<p style="margin-top:18px;font-size:12px;color:#5d6470">This report picks out only the few things that matter today, in plain words. Both dashboard pages (28 KPIs and 27 charts) are attached as a PDF; this report is page 3 of the live dashboard. Live dashboard: <a href="${esc(link)}">${esc(link)}</a></p>
</div></div>`;
}

/** The AI report as plain text (the mail's text part). */
export function perf2MailText(n: Perf2Narrative): string[] {
  const p = (t: string) => t.replace(/\*\*/g, "");
  return [
    `Management overview: ${p(n.overview)}`,
    ...(n.highlights.length ? ["", "1. Key management highlights", ...n.highlights.map((h) => `- ${PERF2_AREAS.find((a) => a.key === h.area)?.label ?? h.area}: ${p(h.text)}`)] : []),
    ...(n.actions.length ? ["", "2. Priority actions", ...n.actions.map((a, i) => `${i + 1}. ${a.title}${a.detail ? ` – ${p(a.detail)}` : ""} (Owner: ${a.owner}; When: ${a.timing}${a.check ? `; Done when: ${a.check}` : ""})`)] : []),
    ...(n.next ? ["", `3. Next working day – what to check: ${p(n.next)}`] : []),
    ...(n.note ? ["", `Note: ${n.note}`] : []),
  ];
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
    const n = readPerf2Narrative(row.narrative);
    const link = `${baseUrl()}/new/dashboard2`;
    await transport.sendMail({
      from: cfg.from, to, subject: `Daily Performance Report (2 pages) – ${row.organization.tradeName} – ${dmy}`,
      text: [`Daily Performance Report (2 pages) – ${longDay(day)}`, "", ...(n ? perf2MailText(n) : ["The AI report could not be written this evening."]), "", "Both pages of the dashboard are attached as a PDF.", link].join("\n"),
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
