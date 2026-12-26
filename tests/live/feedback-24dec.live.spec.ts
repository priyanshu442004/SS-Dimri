import { existsSync, mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the client video of 24 Dec 2026 (Trackers: December shows only what is due in December; the ARN is
// typed in the row) in a throw-away @e2e.invalid firm (`npm run test:e2e:cleanup` removes it).
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec24 Firm ${run}`, email: `dec24-${run}@e2e.invalid`, password: "Dec24-Pass-12345" };
const mail = (k: string) => `dec24-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec24";
const CLIENT = `Kushal Traders ${run}`;
const now = new Date(Date.now() + 5.5 * 3600_000);
const month = (n: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1)).toISOString().slice(0, 7);
/** "Nov-2026", as the rules name a period. */
const label = (n: number) => { const d = new Date(`${month(n)}-01T00:00:00Z`); return `${d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })}-${d.getUTCFullYear()}`; };

test.describe.configure({ mode: "serial", timeout: 110_000 });
test.use({ actionTimeout: 20_000 });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows as R[];
let org = "", clientId = "", item = "";
const pages: Record<string, Page> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string) {
  // A sign-in is kept for re-runs of the same LIVE_RUN (the site allows only a few sign-ins a minute).
  const state = `test-results/auth/${run}-${who}.json`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(existsSync(state) ? { storageState: state } : {}) });
  const page = watch(await context.newPage(), who);
  if (existsSync(state)) {
    await page.goto("/app");
    if (!page.url().includes("/login")) return page;
  }
  await page.goto("/login");
  await page.getByLabel("Login ID or email").fill(email);
  await page.locator("#password").fill(password);
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Sign in" }).click();
    const r = await Promise.race([
      page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 }).then(() => "in"),
      page.getByText("Too many attempts").waitFor({ timeout: 30_000 }).then(() => "wait"),
    ]);
    if (r === "in") { await context.storageState({ path: state }); return page; }
    await page.waitForTimeout(65_000);
  }
  throw new Error(`could not sign in ${who}`);
}
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const rows = (p: Page) => p.getByRole("row", { name: new RegExp(CLIENT) });

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: a firm whose client files GSTR-3B; the tasks are made after the due dates", async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const found = async () => (await q<{ id: string }>(`SELECT m.organization_id AS id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email]))[0]?.id ?? "";
  org = await found();
  if (!org) {
    const p = await (await browser.newContext()).newPage();
    await p.goto("/register/firm");
    await p.getByLabel("Your full name").fill(`Owner ${owner.name}`);
    await p.getByLabel("Email").fill(owner.email);
    await p.getByRole("textbox", { name: "Password", exact: true }).fill(owner.password);
    await p.getByLabel("Confirm password").fill(owner.password);
    await p.getByLabel("Trade name").fill(owner.name);
    await p.getByLabel("Constitution").selectOption({ label: "Partnership Firm" });
    await p.getByRole("textbox", { name: "Full name", exact: true }).first().fill("Partner One");
    await p.getByRole("button", { name: "Create account" }).click();
    await p.waitForURL(/\/app\/admin/, { timeout: 60_000 });
    await p.context().close();
    org = await found();
    await pool.query(`UPDATE organizations SET licensed_user_limit = 10 WHERE id = $1`, [org]);
    const { ids } = await seedTeam(owner.email, [{ key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", salary: 30000 }]);
    clientId = await seedClient(org, CLIENT);
    await allocate(org, clientId, ids.sita, "2026-04-01");
  }
  clientId = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, CLIENT]))[0].id;
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password);
  const p = pages.owner;
  await p.goto("/app/trackers?tab=gst&reg=steps");
  item = (await p.getByRole("combobox", { name: "Return / compliance" }).locator("option", { hasText: /^GSTR-3B \(monthly/ }).first().getAttribute("value"))!;
  await p.goto(`/app/trackers?tab=gst&item=${item}&view=apply`);
  const yes = rows(p).getByRole("button", { name: "Mark Yes" });
  await expect(rows(p).getByRole("button", { name: /Mark (Yes|No)/ })).toBeVisible();
  if (await yes.isVisible()) await yes.click();
  await expect(rows(p).getByRole("button", { name: "Mark No" })).toBeVisible();
  // Last month's return: no task yet, made now, after its due date.
  await p.goto(`/app/trackers?tab=gst&item=${item}&month=${month(-1)}`);
  await expect(rows(p)).toHaveCount(1);
  const make = rows(p).getByRole("button", { name: "Create task" });
  if (await make.isVisible()) await make.click();
  await expect.poll(async () => (await q(`SELECT 1 FROM compliance_entries WHERE client_id = $1 AND period_label = $2 AND task_id IS NOT NULL`, [clientId, label(-2)])).length, { timeout: 30_000 }).toBe(1);
});

test("a month shows only the returns due in it, though the late task carries a later date", async () => {
  const p = pages.owner;
  // The case of the video: the task of last month's return is itself due this month.
  const [t] = await q<{ due: string }>(`SELECT to_char(t.due_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS due FROM tasks t JOIN compliance_entries e ON e.task_id = t.id WHERE e.client_id = $1 AND e.period_label = $2`, [clientId, label(-2)]);
  expect(t.due >= month(0)).toBe(true); // near the month end the late task gets its few days in the next month
  for (const [m, period, other] of [[month(0), label(-1), label(-2)], [month(-1), label(-2), label(-1)]]) {
    await p.goto(`/app/trackers?tab=gst&item=${item}&month=${m}`);
    await expect(rows(p)).toHaveCount(1);
    await expect(rows(p)).toContainText(period);
    await expect(p.getByRole("table").first()).not.toContainText(other);
    await expect(p.getByText(/Only returns with a due date in/)).toContainText(period);
    await shot(p, `month-${m}`);
    expect((await p.request.get(`/app/trackers/export?tab=gst&item=${item}&month=${m}`)).status()).toBe(200);
  }
  // Without a choice the tracker opens on this month (26 Dec 2026); "All months" shows both.
  await p.goto(`/app/trackers?tab=gst&item=${item}`);
  await expect(rows(p)).toHaveCount(1);
  await p.goto(`/app/trackers?tab=gst&item=${item}&month=all`);
  await expect(rows(p)).toHaveCount(2);
});

test("the ARN and filing date are typed in the row, also when the return is closed; staff on it can too", async () => {
  await pool.query(`UPDATE tasks SET status = 'COMPLETED', stage_no = 9, completed_at = now() WHERE id = (SELECT task_id FROM compliance_entries WHERE client_id = $1 AND period_label = $2)`, [clientId, label(-2)]);
  for (const [who, arn] of [["owner", "AA0711260012345"], ["sita", "AA0711260099999"]] as const) {
    const p = pages[who];
    await p.goto(`/app/trackers?tab=gst&item=${item}&month=${month(-1)}`);
    await p.getByRole("button", { name: new RegExp(`(Add|Change) ARN of ${CLIENT}`) }).click();
    await p.getByLabel(`ARN of ${CLIENT}`, { exact: true }).fill(arn);
    await p.getByLabel(`Filed on, ${CLIENT}`).fill(`${month(-1)}-18`);
    await shot(p, `arn-typing-${who}`);
    await p.getByLabel(`ARN of ${CLIENT}`, { exact: true }).press("Enter");
    await expect(rows(p)).toContainText(arn);
    await expect(rows(p)).toContainText(/18 \w+ \d{4}/);
    await p.reload();
    await expect(rows(p)).toContainText(arn);
    await shot(p, `arn-saved-${who}`);
  }
  expect(await q(`SELECT filing_reference, filed_on::text FROM compliance_entries WHERE client_id = $1 AND period_label = $2`, [clientId, label(-2)])).toEqual([{ filing_reference: "AA0711260099999", filed_on: `${month(-1)}-18` }]);
  expect((await q<{ status: string }>(`SELECT t.status FROM tasks t JOIN compliance_entries e ON e.task_id = t.id WHERE e.client_id = $1 AND e.period_label = $2`, [clientId, label(-2)]))[0].status).toBe("COMPLETED");
  const task = (await q<{ id: string }>(`SELECT task_id AS id FROM compliance_entries WHERE client_id = $1 AND period_label = $2`, [clientId, label(-2)]))[0].id;
  await pages.owner.goto(`/app/tasks/${task}`);
  await expect(pages.owner.getByText(/ARN \/ acknowledgement: AA0711260099999/).first()).toBeVisible();
});

test("every tracker tab opens with a month, also on a phone", async () => {
  const p = pages.owner;
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 850 });
    for (const tab of ["compliance", "gst", "tds", "itr", "audit", "roc", "notices", "appeals", "refunds", "others"]) {
      await p.goto(`/app/trackers?tab=${tab}&reg=steps&month=${month(0)}`);
      await expect(p.getByRole("heading", { name: "Trackers" })).toBeVisible();
      await expect(p.getByLabel("Due in (month)")).toBeVisible();
      expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${tab} ${width}`).toBeLessThanOrEqual(2);
    }
  }
  await p.goto(`/app/trackers?tab=gst&item=${item}&month=${month(-1)}`);
  await expect(rows(p)).toHaveCount(1);
  await shot(p, "phone");
});
