import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";

// Live check (11 Dec 2026) of the two-page Daily Performance Report at /new/dashboard2: signed-out
// redirect, all 28 KPI cards (with sparklines) and 27 charts load with real figures or a placeholder
// (never blank, never an error), Next page / Previous page, every period, the five filters, the detail
// lists, the AI panel and Ask AI, Export PDF (two pages), and nothing spilling out of its box.
// Read-only: signs in as the client's demo login (an administrator of S S Dimri & Associates).
const DEMO = { email: process.env.PERF_DEMO_EMAIL ?? "demo@gmail.com", password: process.env.PERF_DEMO_PASSWORD ?? "Demo@12345" };
const SHOTS = "test-results/visual/perf-dashboard2";
mkdirSync(SHOTS, { recursive: true });
test.describe.configure({ mode: "serial" });
test.setTimeout(360_000);

const KPIS = ["Overall Utilisation Rate", "Workload Gap", "Underutilised Resources", "Overloaded Resources", "Task Completion Rate", "On-time Completion Rate", "Average Time per Task", "Overdue Tasks", "Overdue Rate", "Team Avg On-time Rate", "Total Client Hours", "Top Client Hours", "Top Service Time Share", "Avg Completion Time", "Within-estimate Rate", "Open Pending Items", "Avg Pending Age", "Total Pending Approvals", "Oldest Pending Approval", "Unallocated Tasks", "Delayed Engagements", "Delay Rate", "Missing Timesheet Days", "Missing Timesheet Rate", "Top Bottleneck Stage", "Late Arrivals", "Absent Days", "Total Estimated Penalty"];
const PAGE1 = ["Overall Utilisation Rate", "Available vs Recorded Hours", "Workload Distribution – Hours Booked", "Weekly Workload Intensity (hrs)", "Utilisation Rate vs Capacity Limits (%)", "Tasks Assigned vs Tasks Completed", "On-time vs Late Task Completion", "On-time Completion Trend (%)", "Average Hours per Task by Work Type", "Overdue Tasks by Ageing", "Productivity Scorecard", "Top 10 Clients by Hours Spent"];
const PAGE2 = ["Client Hours Split by Team Member", "Time Spent by Service Type", "Time Spent by Type of Work (hrs)", "Engagement Completion Time (days)", "Pending Work by Category and Ageing", "Delayed Engagements Overview (days late)", "Pending Approvals by Type and Ageing", "Unallocated Tasks Register", "Missing Timesheet Days (calendar)", "Open Tasks by Workflow Stage", "Pending Reviews per Checker", "Attendance Exceptions Summary", "Late Arrivals Trend", "Estimated Penalty Amount (₹)", "Penalties by Type"];

const problems: string[] = [];
let page: Page;

async function signedIn(browser: Browser, width = 1800, height = 1000) {
  const p = await (await browser.newContext({ viewport: { width, height } })).newPage();
  p.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  p.on("response", (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  await p.goto("/login?next=/new/dashboard2");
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

async function overflow(p: Page) {
  return p.evaluate(() => {
    const out: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>("[data-page] *")) {
      const parent = el.parentElement;
      if (!parent || el instanceof SVGElement || el.closest("svg")) continue;
      const cs = getComputedStyle(parent);
      if (cs.overflowX !== "visible" || cs.display === "contents") continue;
      const r = el.getBoundingClientRect();
      const pr = parent.getBoundingClientRect();
      if (r.width > 0 && r.right > pr.right + 2 && !el.closest(".overflow-x-auto,.overflow-auto")) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 40)}" sticks out ${Math.round(r.right - pr.right)}px`);
    }
    return [...new Set(out)].slice(0, 20);
  });
}

/** Every KPI card shows a figure (a number, a name or the "—" placeholder) — never blank, never "NaN"/"undefined". */
async function kpiValues(p: Page) {
  return p.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-kpi]")].map((el) => {
    const value = el.querySelector("[data-value]")?.textContent?.trim() ?? "";
    return { key: el.dataset.kpi!, value, text: el.textContent ?? "", spark: !!el.querySelector("svg") };
  }));
}
async function noEmptyValues(p: Page) {
  const v = await kpiValues(p);
  expect(v.length).toBe(28);
  for (const k of v) {
    expect(k.value, `KPI ${k.key} has a figure`).not.toBe("");
    expect(k.text, `KPI ${k.key}`).not.toMatch(/NaN|undefined|null|Infinity/);
    expect(k.spark, `KPI ${k.key} has a sparkline`).toBe(true);
  }
  const charts = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-chart]")].map((el) => ({ t: el.dataset.chart!, text: el.textContent ?? "", h: el.getBoundingClientRect().height, drawn: !!el.querySelector("svg, table") || /No |Nobody|Every open task|could not/.test(el.textContent ?? "") })));
  for (const c of charts) {
    expect(c.text, c.t).not.toMatch(/NaN|undefined|Infinity/);
    expect(c.drawn, `${c.t} shows a chart, a table or a placeholder`).toBe(true);
    expect(c.h, c.t).toBeGreaterThan(150);
  }
  return v;
}

test.beforeEach(async ({ browser }, info) => {
  if (page || info.title.startsWith("signed out") || info.title.startsWith("page 1 ")) return;
  page = await signedIn(browser);
  await page.goto("/new/dashboard2");
  await ready(page);
});

test("signed out: /new/dashboard2 asks for sign-in", async ({ page: p }) => {
  await p.goto("/new/dashboard2");
  await expect(p).toHaveURL(/\/login\?next=%2Fnew%2Fdashboard2|\/login\?next=\/new\/dashboard2/);
});

test("page 1 today: 28 KPIs with sparklines and 12 charts, no sidebar, nothing blank", async ({ browser }) => {
  page = await signedIn(browser);
  await expect(page).toHaveURL(/\/new\/dashboard2/);
  await expect(page.getByRole("heading", { name: "Daily Performance Report" })).toBeVisible();
  await expect(page.locator("nav[aria-label='Main']")).toHaveCount(0);
  await ready(page);
  for (const k of KPIS) await expect(page.locator("[data-kpi]").getByText(k, { exact: true }).first()).toBeVisible();
  for (const c of PAGE1) await expect(page.getByRole("heading", { name: c, exact: true })).toBeVisible();
  await expect(page.getByText("Page 1 of 2").first()).toBeVisible();
  await expect(page.getByText("could not be calculated")).toHaveCount(0);
  const v = await noEmptyValues(page);
  console.log(JSON.stringify(v.map((k) => `${k.key}=${k.value}`)));
  expect(await overflow(page)).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/page1-today-1800.png`, fullPage: true });
});

test("Next page opens page 2: 15 charts and the AI panel; Previous page goes back", async () => {
  await page.getByTestId("page-nav").first().click();
  await expect(page).toHaveURL(/page=2/);
  await ready(page);
  for (const c of PAGE2) await expect(page.getByRole("heading", { name: c, exact: true })).toBeVisible();
  await expect(page.getByText("Page 2 of 2").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Daily Management Report" })).toBeVisible();
  await expect(page.getByText("could not be calculated")).toHaveCount(0);
  const charts = await page.locator("[data-chart]").count();
  expect(charts).toBe(15);
  expect(await overflow(page)).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/page2-today-1800.png`, fullPage: true });
  await page.getByTestId("page-nav").first().click();
  await expect(page).not.toHaveURL(/page=2/);
  await ready(page);
  await expect(page.getByText("Page 1 of 2").first()).toBeVisible();
});

test("a KPI and a chart open their detail list", async () => {
  await page.getByRole("button", { name: /^Overdue Tasks: .* Open the list$/ }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole("heading", { name: "Open tasks past their due date" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await page.getByRole("button", { name: "Open the list behind Available vs Recorded Hours" }).click();
  await expect(page.getByRole("dialog").getByText("Available vs recorded hours")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
});

for (const period of ["Yesterday", "This Week", "This Month"]) {
  test(`period ${period}: both pages reload with the right comparison and no blanks`, async () => {
    await page.goto("/new/dashboard2");
    await ready(page);
    await page.getByRole("button", { name: period, exact: true }).click();
    const key = period === "Yesterday" ? "yesterday" : period === "This Week" ? "week" : "month";
    await expect(page).toHaveURL(new RegExp(`period=${key}`));
    await ready(page);
    await expect(page.getByText(period === "Yesterday" ? /^Day before \(/ : period === "This Week" ? /^Last week \(/ : /^Last month \(/).first()).toBeVisible();
    await expect(page.getByText("could not be calculated")).toHaveCount(0);
    await noEmptyValues(page);
    await page.screenshot({ path: `${SHOTS}/page1-${key}.png`, fullPage: true });
    await page.getByTestId("page-nav").first().click();
    await expect(page).toHaveURL(new RegExp(`period=${key}.*page=2|page=2.*period=${key}`));
    await ready(page);
    await expect(page.getByText("could not be calculated")).toHaveCount(0);
    expect(await overflow(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/page2-${key}.png`, fullPage: true });
  });
}

test("custom range", async () => {
  await page.goto("/new/dashboard2");
  await ready(page);
  await page.getByRole("button", { name: "Custom", exact: true }).click();
  await page.locator("#p2-from").fill("2026-12-01");
  await page.locator("#p2-to").fill("2026-12-05");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/period=custom&from=2026-12-01&to=2026-12-05/);
  await ready(page);
  await expect(page.getByText(/Custom \(01 Dec – 05 Dec\)/)).toBeVisible();
  await noEmptyValues(page);
});

for (const key of ["staff", "dept", "service", "work", "client"] as const) {
  test(`filter ${key}: picks the first choice, every card still loads, Reset clears it`, async () => {
    await page.goto("/new/dashboard2?period=month");
    await ready(page);
    const sel = page.locator(`select[aria-label$="filter"]`).nth(["staff", "client", "service", "dept", "work"].indexOf(key));
    const value = await sel.locator("option").nth(1).getAttribute("value");
    expect(value).toBeTruthy();
    await sel.selectOption(value!);
    await expect(page).toHaveURL(new RegExp(`${key}=`));
    await ready(page);
    await expect(page.getByText("Filters applied.")).toBeVisible();
    await expect(page.getByText("could not be calculated")).toHaveCount(0);
    await noEmptyValues(page);
    await page.screenshot({ path: `${SHOTS}/filter-${key}.png`, fullPage: true });
    await page.getByRole("button", { name: "Reset" }).click();
    await expect(page).not.toHaveURL(new RegExp(`${key}=`));
  });
}

// 16 Dec 2026: the AI part follows the client's "Daily Management Report" PDF, in simpler words.
test("AI report: glance, 4 key points, actions with who / when / done when, next-day check", async () => {
  await page.goto("/new/dashboard2?page=2");
  await ready(page);
  const ai = page.locator("[data-ai-panel]");
  await expect(ai.getByRole("heading", { name: "Daily Management Report" })).toBeVisible();
  await expect(ai.getByText(/^Report date: \w+, \d{1,2} \w+ \d{4}/)).toBeVisible();
  await expect(ai.locator("[data-ai-overview]")).toContainText("Today at a glance");
  const areas = await ai.locator("[data-ai-highlights] > div > div:first-child").allTextContents();
  expect(areas).toEqual(["Team time", "Work progress", "Clients & engagements", "Approvals & task queue"]);
  const actions = ai.locator("[data-ai-actions] > li");
  expect(await actions.count()).toBeGreaterThanOrEqual(1);
  for (const li of await actions.all()) {
    await expect(li.getByText("Who:", { exact: true })).toBeVisible();
    await expect(li.getByText("When:", { exact: true })).toBeVisible();
  }
  await expect(ai.getByRole("heading", { name: "3. NEXT WORKING DAY — WHAT TO CHECK" })).toBeVisible();
  await expect(ai.locator("strong").first()).toBeVisible();
  const text = (await ai.textContent()) ?? "";
  expect(text).not.toContain("**");
  expect(text).not.toMatch(/OVERALL PICTURE|CRITICAL FOCUS AREAS|STAFF TO REVIEW/);
  console.log("AI report:", text.slice(0, 600));
  await ai.screenshot({ path: `${SHOTS}/ai-report.png` });
});

test("Ask AI answers from the figures", async () => {
  await page.goto("/new/dashboard2?page=2");
  await ready(page);
  await page.locator("#ask-ai").fill("How many tasks are overdue, and who has the most?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByTestId("ask-busy")).toHaveCount(0, { timeout: 150_000 });
  const answer = page.locator("[aria-live=polite] p").nth(1);
  await expect(answer).toBeVisible();
  const text = (await answer.textContent()) ?? "";
  console.log("Ask AI:", text);
  expect(text.length).toBeGreaterThan(20);
  expect(text).not.toMatch(/could not/);
  await page.screenshot({ path: `${SHOTS}/ask-ai.png`, fullPage: true });
});

test("Export PDF downloads both pages", async () => {
  await page.goto("/new/dashboard2");
  await ready(page);
  const res = await page.request.get("/api/perf2/pdf", { timeout: 300_000 });
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  const body = await res.body();
  expect(body.subarray(0, 4).toString()).toBe("%PDF");
  const pages = (body.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  expect(pages).toBe(2);
  mkdirSync("test-results/pdf", { recursive: true });
  await import("node:fs").then((fs) => fs.writeFileSync("test-results/pdf/dashboard2.pdf", body));
  const dl = page.waitForEvent("download", { timeout: 300_000 });
  await page.getByRole("button", { name: "Export PDF" }).click();
  expect((await dl).suggestedFilename()).toMatch(/^Daily_Performance_Report_2_pages_\d{2}-\d{2}-\d{4}\.pdf$/);
});

for (const [w, h] of [[1920, 1080], [1440, 900], [1280, 800], [1024, 768], [390, 844]] as const) {
  test(`fits at ${w}px (both pages)`, async ({ browser }) => {
    const p = await (await browser.newContext({ viewport: { width: w, height: h }, storageState: await page.context().storageState() })).newPage();
    p.on("pageerror", (e) => problems.push(`pageerror@${w}: ${e.message}`));
    for (const pg of ["", "&page=2"]) {
      await p.goto(`/new/dashboard2?period=yesterday${pg}`);
      await ready(p);
      expect(await overflow(p)).toEqual([]);
      await p.screenshot({ path: `${SHOTS}/yesterday-${w}${pg ? "-p2" : ""}.png`, fullPage: true });
    }
    await p.close();
  });
}

test("no page errors or server errors", async () => {
  expect(problems).toEqual([]);
});
