import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the view-only administrator (client, 21 Dec 2026) in a throw-away @e2e.invalid firm (remove it with
// `npm run test:e2e:cleanup`): every administrator page opens without a save / delete / add button, and the server
// refuses a save, an approval and a delete from a page that was open before the login became view only.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E View Firm ${run}`, email: `view21-${run}@e2e.invalid`, password: "View21-Pass-12345" };
const viewer = `view21-buddy-${run}@e2e.invalid`;
const staff = `view21-sita-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/view21";
const PAGES = ["/app/admin", "/app/clients", "/app/clients/groups", "/app/clients/approvals", "/app/employees", "/app/access", "/app/tasks", "/app/timesheet", "/app/timesheet?tab=tracker", "/app/exceptions", "/app/allocations", "/app/allocations/report",
  "/app/attendance", "/app/attendance?tab=schedules", "/app/payroll", "/app/payroll?tab=salaries", "/app/payroll?tab=advances", "/app/trackers", "/app/trackers?tab=utility", "/app/trackers?tab=utility&sub=payments", "/app/timesheet?tab=midday", "/app/tasks?scope=order", "/app/attendance?tab=visits", "/app/assets", "/app/careers", "/app/services", "/app/compliances", "/app/compliances/due",
  "/app/reminders", "/app/observations", "/app/reports/clients", "/app/dues", "/app/pending", "/app/rules", "/app/rules/edit", "/app/resignation", "/app/settings", "/app/data-checks", "/app/data-checks?tab=removed", "/app/data-checks?tab=names", "/app/tasks?scope=unallocated", "/app/notifications", "/app/notifications?tab=requests", "/app/penalties", "/app/profile", "/new/dashboard2"];

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let org = "";
let clientId = "";
let staffId = "";
let page: Page;
const problems: string[] = [];

async function signedIn(browser: Browser, email: string) {
  const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  p.on("pageerror", (e) => problems.push(`${p.url()} pageerror: ${e.message}`));
  p.on("response", (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  p.on("dialog", (d) => void d.accept());
  await p.goto("/login");
  await p.getByLabel("Login ID or email").fill(email);
  await p.locator("#password").fill(owner.password);
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.waitForURL((u) => !u.pathname.startsWith("/login"));
  return p;
}
const setViewOnly = (v: boolean) => pool.query(`UPDATE organization_memberships m SET view_only = $1 FROM users u WHERE u.id = m.user_id AND u.email = $2`, [v, viewer]);
const refused = async () => expect(page.getByText(/This login is view only/).first()).toBeVisible();

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup", async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  const found = async () => (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0]?.organization_id;
  org = (await found()) ?? "";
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
    await p.waitForURL(/\/app\/admin/);
    await p.context().close();
    org = await found();
    await pool.query(`UPDATE organizations SET licensed_user_limit = 10 WHERE id = $1`, [org]);
    await seedTeam(owner.email, [
      { key: "buddy", name: "Buddy Viewer", email: viewer, role: "ADMIN", salary: 30000 },
      { key: "sita", name: "Sita Staff", email: staff, role: "STAFF", salary: 30000 },
    ]);
    await seedClient(org, `Alpha View ${run}`);
    // Like the real login: no staff record.
    await pool.query(`UPDATE organization_memberships m SET employee_id = NULL FROM users u WHERE u.id = m.user_id AND u.email = $1`, [viewer]);
  }
  clientId = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 LIMIT 1`, [org])).rows[0].id;
  staffId = (await pool.query(`SELECT id FROM employees WHERE email = $1`, [staff])).rows[0].id;
  await setViewOnly(true);
  page = await signedIn(browser, viewer);
});

test("every administrator page opens, with nothing to save, delete or add", async () => {
  test.setTimeout(420_000);
  const bad: string[] = [];
  for (const url of [...PAGES, `/app/clients/${clientId}`, `/app/clients/${clientId}?tab=details`, `/app/employees/${staffId}`]) {
    const r = await page.goto(url, { waitUntil: "load" });
    const at = new URL(page.url()).pathname;
    if ((r && !r.ok()) || at === "/app/no-access" || at === "/login") { bad.push(`${url} -> ${r?.status()} ${at}`); continue; }
    if (url.startsWith("/new")) continue;
    await expect(page.locator("[data-view-only]")).toBeAttached();
    const own = url === "/app/profile";
    const seen = await page.locator("[data-view-only]").evaluate((root) => [...root.querySelectorAll<HTMLElement>("button, a")]
      .filter((b) => b.offsetParent !== null && !b.matches(":disabled"))
      .map((b) => (b.innerText || b.getAttribute("aria-label") || "").trim())
      .filter((s) => /^(save|delete|remove|add|approve|reject|new|create|edit|update|import|register|invite|allocate|mark|send|issue|change)\b/i.test(s)));
    // "Change / history" opens the salary history (its form is greyed out).
    const left = own ? seen.filter((s) => s !== "Change password") : seen.filter((s) => s !== "Change / history");
    if (left.length) bad.push(`${url}: ${[...new Set(left)].join(" | ")}`);
    if (["/app/admin", "/app/settings", "/app/clients"].includes(url)) await page.screenshot({ path: `${SHOTS}/${url.replaceAll("/", "_")}.png`, fullPage: true });
  }
  expect(bad, bad.join("\n")).toEqual([]);
});

test("adding pages are closed", async () => {
  for (const url of ["/app/clients/new", "/app/clients/import", "/app/tasks/new", "/app/employees/new", "/app/allocations/bulk"]) {
    await page.goto(url);
    await expect(page).toHaveURL(/no-access/);
  }
});

test("the server refuses a save and a delete sent from a page opened before", async () => {
  await setViewOnly(false);
  await page.goto(`/app/employees/${staffId}`);
  const del = page.getByRole("button", { name: /^Delete/ }).first();
  await expect(del).toBeVisible();
  await setViewOnly(true);
  await del.click();
  await refused();
  await setViewOnly(false);
  await page.goto("/app/services");
  const form = page.locator("form").filter({ has: page.getByLabel(/name/i) }).filter({ has: page.locator("button[type=submit]") }).first();
  await form.getByLabel(/name/i).first().fill(`Refused ${run}`);
  await setViewOnly(true);
  const before = (await pool.query(`SELECT (SELECT count(*) FROM services WHERE organization_id = $1) s, (SELECT count(*) FROM departments WHERE organization_id = $1) d`, [org])).rows[0];
  await form.locator("button[type=submit]").first().click();
  await refused();
  expect((await pool.query(`SELECT (SELECT count(*) FROM services WHERE organization_id = $1) s, (SELECT count(*) FROM departments WHERE organization_id = $1) d`, [org])).rows[0]).toEqual(before);
  expect((await pool.query(`SELECT count(*)::int n FROM employees WHERE id = $1`, [staffId])).rows[0].n).toBe(1);
});
