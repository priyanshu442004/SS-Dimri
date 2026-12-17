import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";

// Live check (17 Dec 2026) of the two dashboard views: View 1 = /new/dashboard (by dimension, wireframe
// "Dashboard by Dimension v2"), View 2 = /new/dashboard2 (unchanged, plus the AI report page 3 without its
// title bar and with "you" instead of "Admin"). Read-only: signs in as the client's demo login.
const DEMO = { email: process.env.PERF_DEMO_EMAIL ?? "demo@gmail.com", password: process.env.PERF_DEMO_PASSWORD ?? "Demo@12345" };
const SHOTS = "test-results/visual/perf-views";
mkdirSync(SHOTS, { recursive: true });
mkdirSync("test-results/pdf", { recursive: true });
test.describe.configure({ mode: "serial" });
test.setTimeout(360_000);

const problems: string[] = [];
let page: Page;

async function signedIn(browser: Browser, width = 1800, height = 1000) {
  const p = await (await browser.newContext({ viewport: { width, height } })).newPage();
  p.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  p.on("response", (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  await p.goto("/login?next=/new/dashboard");
  await p.getByLabel("Login ID or email").fill(DEMO.email);
  await p.locator("#password").fill(DEMO.password);
  for (let i = 0; i < 4; i++) {
    await p.getByRole("button", { name: "Sign in" }).click();
    const r = await Promise.race([
      p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 }).then(() => "in"),
      p.getByText("Too many attempts").waitFor({ timeout: 30_000 }).then(() => "wait"),
    ]);
    if (r === "in") return p;
    await p.waitForTimeout(65_000);
  }
  throw new Error("could not sign in");
}
async function ready(p: Page) {
  await p.waitForFunction(() => document.querySelectorAll("[data-skeleton]").length === 0, undefined, { timeout: 240_000 });
  await p.waitForTimeout(400);
}
async function sideways(p: Page) {
  return p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}
async function figures(p: Page) {
  const kpis = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-kpi]")].map((el) => ({ key: el.dataset.kpi!, value: el.querySelector("[data-value]")?.textContent?.trim() ?? "", text: el.textContent ?? "" })));
  for (const k of kpis) { expect(k.value, k.key).not.toBe(""); expect(k.text, k.key).not.toMatch(/NaN|undefined|Infinity/); }
  const charts = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-chart]")].map((el) => ({ t: el.dataset.chart!, text: el.textContent ?? "", drawn: !!el.querySelector("svg, table") || /No |Nobody|Nothing |Every open task|With Maker|With Checker|With Client/.test(el.textContent ?? "") })));
  for (const c of charts) { expect(c.text, c.t).not.toMatch(/NaN|undefined|Infinity|could not be calculated/); expect(c.drawn, c.t).toBe(true); }
  return { kpis: kpis.length, charts: charts.length };
}

/** Every chart fills its card: no sideways scroll, nothing cut at the right, no empty half under the drawing. */
async function filled(p: Page) {
  const bad = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-chart]")].flatMap((card) => {
    const plot = card.querySelector<HTMLElement>("[data-plot]")!;
    const gap = card.getBoundingClientRect().bottom - plot.getBoundingClientRect().bottom;
    const wide = [plot, ...plot.querySelectorAll<HTMLElement>("div")].some((x) => x.scrollWidth > x.clientWidth + 1);
    return gap > 24 || wide ? [`${card.dataset.chart}: gap ${Math.round(gap)}, cut ${wide}`] : [];
  }));
  expect(bad).toEqual([]);
}

test.beforeEach(async ({ browser }, info) => {
  if (page || info.title.startsWith("signed out")) return;
  page = await signedIn(browser);
});

test("signed out: /new/dashboard asks for sign-in", async ({ page: p }) => {
  await p.goto("/new/dashboard");
  await expect(p).toHaveURL(/\/login\?next=(%2F|\/)new(%2F|\/)dashboard/);
});

test("View 1 page 1: three dimensions, 17 KPIs, 17 charts, insight + status each, no wireframe words", async () => {
  await page.goto("/new/dashboard");
  await ready(page);
  await expect(page.getByRole("heading", { level: 1, name: "Daily Performance Dashboard" })).toBeVisible();
  await expect(page.getByTestId("view-1")).toHaveAttribute("aria-current", "page");
  for (const t of ["Resource Utilisation", "Employee Productivity", "Client & Engagement Productivity"]) await expect(page.getByRole("heading", { name: t })).toBeVisible();
  expect(await figures(page)).toEqual({ kpis: 17, charts: 17 });
  const heads = await page.locator("[data-section-head]").evaluateAll((els) => els.map((e) => e.textContent ?? ""));
  expect(heads).toHaveLength(3);
  for (const h of heads) { expect(h).toMatch(/Key insight: \S/); expect(h).toMatch(/Section status\s*(GOOD|WATCH|BAD|TREND)/); }
  expect(await page.locator("[data-status-summary]").count()).toBe(2);
  const body = await page.locator("body").innerText();
  expect(body).not.toMatch(/WIREFRAME|SAMPLE DATA|sample data/);
  expect(body).toContain("Page 1 of 2");
  expect(await sideways(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}/view1-page1.png`, fullPage: true });
});

test("View 1 page 2: Operational Efficiency (11 KPIs, 10 charts) and the action plan, owner never Admin", async () => {
  await page.goto("/new/dashboard");
  await ready(page);
  await page.getByTestId("page-nav").first().click();
  await page.waitForURL(/\/new\/dashboard\?.*page=2/);
  await ready(page);
  await expect(page.getByRole("heading", { name: "Operational Efficiency" })).toBeVisible();
  expect(await figures(page)).toEqual({ kpis: 11, charts: 10 });
  await expect(page.getByRole("heading", { name: "Critical Focus Areas & Action Plan" })).toBeVisible();
  const table = await page.locator("[data-focus] table").innerText();
  expect(table).toMatch(/Critical Focus Area/);
  expect(table).not.toMatch(/\bAdmin\b/);
  const rows = await page.locator("[data-focus-row]").count();
  expect(rows).toBeLessThanOrEqual(5);
  if (!rows) expect(table).toContain("no urgent action");
  expect(await page.locator("body").innerText()).toContain("Page 2 of 2");
  await expect(page.getByTestId("page-nav")).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/view1-page2.png`, fullPage: true });
});

test("AI Reporting in the header of both views opens the AI report; no LIVE DATA pill", async () => {
  for (const path of ["/new/dashboard", "/new/dashboard2", "/new/dashboard?page=2&period=yesterday"]) {
    await page.goto(path);
    expect(await page.locator("header").first().innerText()).not.toMatch(/LIVE DATA/);
    await page.getByTestId("ai-reporting").click();
    await page.waitForURL((u) => u.pathname === "/new/dashboard2" && u.searchParams.get("page") === "3" && (u.searchParams.get("period") ?? "") === (path.includes("yesterday") ? "yesterday" : ""), { timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1, name: "AI Powered Daily Report" })).toBeVisible();
  }
});

test("charts fill their cards in both views, for a day, a week, a month and one employee", async () => {
  const staff = await page.goto("/new/dashboard").then(() => page.getByLabel("Staff filter").locator("option").nth(1).getAttribute("value"));
  for (const width of [1800, 1300]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const path of ["/new/dashboard", "/new/dashboard2"]) for (const q of ["", "?page=2", "?period=week", "?period=month", "?period=month&page=2", `?staff=${staff}`]) {
      await page.goto(path + q);
      await ready(page);
      await test.step(`${path}${q} at ${width}`, () => filled(page));
    }
  }
  await page.setViewportSize({ width: 1800, height: 1000 });
});

test("the view switch goes to /new/dashboard2 and back, keeping the period", async () => {
  await page.goto("/new/dashboard?period=yesterday");
  await ready(page);
  await page.getByTestId("view-2").click();
  await page.waitForURL(/\/new\/dashboard2\?period=yesterday$/);
  await ready(page);
  await expect(page.getByRole("heading", { level: 1, name: "Daily Performance Report" })).toBeVisible();
  await expect(page.getByTestId("view-2")).toHaveAttribute("aria-current", "page");
  expect(await page.locator("[data-kpi]").count()).toBe(28);
  expect(await page.locator("body").innerText()).toContain("Page 1 of 3");
  await page.getByTestId("view-1").click();
  await page.waitForURL(/\/new\/dashboard\?period=yesterday$/);
  await ready(page);
  await expect(page.getByRole("heading", { level: 1, name: "Daily Performance Dashboard" })).toBeVisible();
});

test("a staff filter on View 1 reloads the figures", async () => {
  await page.goto("/new/dashboard");
  await ready(page);
  const select = page.getByLabel("Staff filter");
  const first = await select.locator("option").nth(1).getAttribute("value");
  test.skip(!first, "no staff to pick");
  await select.selectOption(first!);
  await page.waitForURL(/staff=/);
  await ready(page);
  expect(await figures(page)).toEqual({ kpis: 17, charts: 17 });
});

test("View 2 page 3: no report title bar or 'written at' note, header dated at 6:00 PM, 'you' not 'Admin'", async () => {
  await page.goto("/new/dashboard2?page=3");
  await ready(page);
  await expect(page.getByRole("heading", { level: 1, name: "AI Powered Daily Report" })).toBeVisible();
  const date = await page.locator("[data-header-date]").innerText();
  expect(date).toMatch(/\d{1,2} \w+ \d{4}\s*\|\s*6:00 PM/);
  expect(date).not.toContain("Generated");
  const panel = await page.locator("[data-ai-panel]").innerText();
  expect(panel).not.toMatch(/Daily Management Report|Written at|Report date|Showing the report of/);
  expect(panel).not.toMatch(/\bAdmin\b/);
  await page.screenshot({ path: `${SHOTS}/view2-page3.png`, fullPage: true });
});

test("Export PDF: View 1 (two pages) and the AI report", async () => {
  for (const [url, name, pages] of [["/api/perf2/pdf?view=1", "view1.pdf", 2], ["/api/perf2/pdf?only=report", "report.pdf", 1]] as const) {
    const res = await page.request.get(url, { timeout: 240_000 });
    expect(res.status(), url).toBe(200);
    expect(res.headers()["content-type"]).toBe("application/pdf");
    if (url.includes("view=1")) expect(res.headers()["content-disposition"]).toContain("Daily_Performance_Dashboard_");
    const body = await res.body();
    writeFileSync(`test-results/pdf/${name}`, body);
    expect((body.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length, name).toBe(pages);
  }
});

for (const w of [390, 1280]) {
  test(`View 1 fits at ${w}px`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, storageState: await page.context().storageState() });
    const p = await ctx.newPage();
    await p.goto("/new/dashboard");
    await ready(p);
    expect(await sideways(p)).toBeLessThanOrEqual(1);
    await filled(p);
    await p.screenshot({ path: `${SHOTS}/view1-${w}.png`, fullPage: true });
    await ctx.close();
  });
}

test("no page errors or server errors", async () => {
  expect(problems).toEqual([]);
});
