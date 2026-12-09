import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";

// Live check (10 Dec 2026) of the Daily Performance Report at /new/dashboard: signed-out redirect, every
// KPI and chart loads on its own with real figures, every period and dimension, the detail lists,
// Export PDF, the AI panel, and nothing spilling out of its box at desktop, laptop and phone widths.
// Read-only: signs in as the client's demo login (an administrator of S S Dimri & Associates).
const DEMO = { email: process.env.PERF_DEMO_EMAIL ?? "demo@gmail.com", password: process.env.PERF_DEMO_PASSWORD ?? "Demo@12345" };
const SHOTS = "test-results/visual/perf-dashboard";
mkdirSync(SHOTS, { recursive: true });
test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);

const problems: string[] = [];
let page: Page;

async function signedIn(browser: Browser, width = 1600, height = 1000) {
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

/** Waits until every skeleton has been replaced by its real widget. */
async function ready(p: Page) {
  await p.waitForFunction(() => document.querySelectorAll("[data-skeleton]").length === 0, undefined, { timeout: 180_000 });
  await p.waitForTimeout(400);
}

/** Anything wider than the box it sits in (chart scroll areas excepted), and page-level sideways scroll. */
async function overflow(p: Page) {
  return p.evaluate(() => {
    const out: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>("main *, aside *, header *")) {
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

// A re-run of only the failed tests starts without the shared page: sign in and open the dashboard first.
test.beforeEach(async ({ browser }, info) => {
  if (page || info.title.startsWith("signed out") || info.title.startsWith("all ")) return;
  page = await signedIn(browser);
  await page.goto("/new/dashboard");
  await ready(page);
});

test("signed out: /new/dashboard asks for sign-in and comes back", async ({ page: p }) => {
  await p.goto("/new/dashboard");
  await expect(p).toHaveURL(/\/login\?next=%2Fnew%2Fdashboard|\/login\?next=\/new\/dashboard/);
});

test("all dimensions, today: every KPI and chart loads with no sidebar", async ({ browser }) => {
  page = await signedIn(browser);
  await expect(page).toHaveURL(/\/new\/dashboard/);
  await expect(page.getByRole("heading", { name: "Daily Performance Report" })).toBeVisible();
  await expect(page.locator("nav[aria-label='Main']")).toHaveCount(0);
  await ready(page);
  for (const h of ["1  Resource Utilisation", "2  Employee Productivity", "3  Client & Engagement Productivity", "4  Operational Efficiency"]) await expect(page.getByRole("heading", { name: h.replace("  ", "  ") })).toBeVisible();
  for (const k of ["Overall Utilisation Rate", "Workload Gap", "Underutilised Resources", "Overloaded Resources", "Task Completion Rate", "On-time Completion Rate", "Avg Time per Task", "Overdue Tasks", "Total Client Hours", "Avg Completion Time", "Open Pending Items", "Avg Pending Age", "Pending Approvals", "Unallocated Tasks", "Delayed Engagements", "Missing Timesheets", "Late Arrivals", "Est. Penalty"]) await expect(page.getByText(k, { exact: true }).first()).toBeVisible();
  for (const c of ["Available vs Recorded Hours", "Utilisation Rate vs Capacity Limits (%)", "Tasks Assigned vs Completed", "On-time vs Late Completion", "Overdue Tasks by Ageing", "Top 5 Clients by Hours Spent", "Time Spent by Service Type", "Pending Work by Category & Ageing", "Pending Approvals by Type & Ageing", "Open Tasks by Workflow Stage", "Attendance Exceptions Summary"]) await expect(page.getByRole("heading", { name: c, exact: true })).toBeVisible();
  await expect(page.getByText("AI Summary & Action Plan")).toBeVisible();
  await expect(page.getByText("could not be calculated")).toHaveCount(0);
  expect(await overflow(page)).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/today-all-1600.png`, fullPage: true });
});

test("a KPI and a chart open their detail list", async () => {
  await page.getByRole("button", { name: /^Overdue Tasks: .* Open the list$/ }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole("heading", { name: "Open tasks past their due date" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/detail-overdue.png` });
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await page.getByRole("button", { name: "Open the list behind Pending Approvals by Type & Ageing" }).click();
  await expect(page.getByRole("dialog").getByText("Requests waiting for a decision")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

for (const period of ["Yesterday", "This Week", "This Month"]) {
  test(`period ${period}: reloads with the right comparison`, async () => {
    await page.getByRole("button", { name: period, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`period=${period === "Yesterday" ? "yesterday" : period === "This Week" ? "week" : "month"}`));
    await ready(page);
    await expect(page.getByText(period === "Yesterday" ? /^Day before \(/ : period === "This Week" ? /^Last week \(/ : /^Last month \(/).first()).toBeVisible();
    await expect(page.getByText("could not be calculated")).toHaveCount(0);
    expect(await overflow(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${period.replace(" ", "-").toLowerCase()}-all.png`, fullPage: true });
  });
}

test("custom range", async () => {
  await page.getByRole("button", { name: "Custom", exact: true }).click();
  await page.locator("#perf-from").fill("2026-12-01");
  await page.locator("#perf-to").fill("2026-12-05");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/period=custom&from=2026-12-01&to=2026-12-05/);
  await ready(page);
  await expect(page.getByText(/Custom \(01 Dec – 05 Dec\)/)).toBeVisible();
  await expect(page.getByText(/Previous period \(26 Nov – 30 Nov\)/)).toBeVisible();
  expect(await overflow(page)).toEqual([]);
});

for (const dim of ["1", "2", "3", "4"]) {
  test(`dimension ${dim} alone shows its extra charts`, async () => {
    await page.goto(`/new/dashboard?period=month&dim=${dim}`);
    await ready(page);
    const extra: Record<string, string[]> = {
      "1": ["Overall Utilisation Rate", "Workload Distribution – Hours Booked", "Weekly Workload Intensity (hours)"],
      "2": ["On-time Completion Trend (%)", "Average Hours per Task by Work Type", "Productivity Scorecard"],
      "3": ["Client Hours Split by Team Member", "Time Spent by Type of Work", "Engagement Completion Time – Actual vs Expected Days"],
      "4": ["Unallocated Tasks Register", "Delayed Engagements Overview (days late)", "Missing Timesheet Days", "Pending Reviews per Checker", "Late Arrivals Trend", "Estimated Penalty Amount (₹)", "Penalties by Type"],
    };
    for (const t of extra[dim]) await expect(page.getByRole("heading", { name: t, exact: true })).toBeVisible();
    await expect(page.locator("section[aria-labelledby^='dim-']")).toHaveCount(1);
    await expect(page.getByText("could not be calculated")).toHaveCount(0);
    expect(await overflow(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/dim-${dim}.png`, fullPage: true });
  });
}

test("Export PDF downloads the report", async () => {
  await page.goto("/new/dashboard");
  await ready(page);
  const res = await page.request.get("/api/perf/pdf", { timeout: 240_000 });
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  const body = await res.body();
  expect(body.subarray(0, 4).toString()).toBe("%PDF");
  expect(body.length).toBeGreaterThan(40_000);
  const dl = page.waitForEvent("download", { timeout: 240_000 });
  await page.getByRole("button", { name: "Export PDF" }).click();
  expect((await dl).suggestedFilename()).toMatch(/^Daily_Performance_Report_\d{2}-\d{2}-\d{4}\.pdf$/);
});

for (const [w, h] of [[1920, 1080], [1440, 900], [1280, 800], [1024, 768], [390, 844]] as const) {
  test(`fits at ${w}px`, async ({ browser }) => {
    const p = await (await browser.newContext({ viewport: { width: w, height: h }, storageState: await page.context().storageState() })).newPage();
    p.on("pageerror", (e) => problems.push(`pageerror@${w}: ${e.message}`));
    await p.goto("/new/dashboard?period=yesterday");
    await ready(p);
    expect(await overflow(p)).toEqual([]);
    await p.screenshot({ path: `${SHOTS}/yesterday-${w}.png`, fullPage: true });
    await p.close();
  });
}

test("no page errors or server errors", async () => {
  expect(problems).toEqual([]);
});
