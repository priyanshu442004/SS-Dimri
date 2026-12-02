import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedTeam } from "../e2e/rules-db";

// Live check of the 2 Dec 2026 change in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`). Client: "Conveyance per day approval not required; conveyance need to
// add direct in payroll sheet; if any confusion I will reject from payroll sheet."
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec02 Firm ${run}`, email: `dec02-${run}@e2e.invalid`, password: "Dec02-Pass-12345" };
const mail = (k: string) => `dec02-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec02";
const month = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
const pages: Record<string, Page> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string) {
  const page = watch(await (await browser.newContext()).newPage(), who);
  await page.goto("/login");
  await page.getByLabel("Login ID or email").fill(email);
  await page.locator("#password").fill(password);
  for (let i = 0; i < 4; i++) {
    await page.getByRole("button", { name: "Sign in" }).click();
    const r = await Promise.race([
      page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 }).then(() => "in"),
      page.getByText("Too many attempts").waitFor({ timeout: 30_000 }).then(() => "wait"),
    ]);
    if (r === "in") { await page.waitForLoadState("networkidle").catch(() => undefined); return page; }
    await page.waitForTimeout(65_000);
  }
  throw new Error(`could not sign in ${who}`);
}
const toast = (page: Page, text: RegExp) => expect(page.getByText(text).first()).toBeVisible();
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

test.afterAll(async () => { await disconnectRules(); await pool.end(); });

test("setup: firm and one staff member", async ({ browser }) => {
  if (process.env.LIVE_RUN) {
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
    await pool.query(`DELETE FROM conveyance_claims WHERE organization_id = $1`, [org]);
    await pool.query(`DELETE FROM notifications WHERE organization_id = $1`, [org]);
  } else {
    const page = watch(await (await browser.newContext()).newPage(), "owner");
    await page.goto("/register/firm");
    await page.getByLabel("Your full name").fill(`Owner ${owner.name}`);
    await page.getByLabel("Email").fill(owner.email);
    await page.getByRole("textbox", { name: "Password", exact: true }).fill(owner.password);
    await page.getByLabel("Confirm password").fill(owner.password);
    await page.getByLabel("Trade name").fill(owner.name);
    await page.getByLabel("Constitution").selectOption({ label: "Partnership Firm" });
    await page.getByRole("textbox", { name: "Full name", exact: true }).first().fill("Partner One");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForURL(/\/app\/admin/);
    await page.context().close();
    org = (await seedTeam(owner.email, [{ key: "a", name: "Asha Staff", email: mail("a"), role: "STAFF", salary: 25000 }])).org;
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.a = await signedIn(browser, "asha", mail("a"), owner.password);
});

test("1: staff enters conveyance — it goes straight into payroll, no approval", async () => {
  const a = pages.a;
  await a.goto("/app/payroll?tab=conveyance");
  await expect(a.getByText(/no approval needed/)).toBeVisible();
  await a.getByLabel("Mode of conveyance").selectOption("Metro");
  await a.getByLabel("From – to / place").fill("GST office");
  await a.getByLabel("Fare / amount paid (₹)").fill("120");
  await a.getByRole("button", { name: "Add to payroll" }).click();
  await toast(a, /Conveyance of ₹120 added to that month's salary/);
  await a.reload();
  await expect(a.getByText("In payroll").first()).toBeVisible();
  await expect(a.getByRole("button", { name: "Withdraw" })).toBeVisible();
  await shot(a, "1-staff-claim");
  const row = await pool.query(`SELECT status, decided_by_id FROM conveyance_claims WHERE organization_id = $1`, [org]);
  expect(row.rows).toEqual([{ status: "APPROVED", decided_by_id: null }]);
});

test("2: admin has nothing to approve; the amount is already in the payroll sheet", async () => {
  const o = pages.owner;
  await o.goto("/app/notifications?tab=requests");
  await expect(o.getByRole("heading", { name: /Conveyance claims/ })).toHaveCount(0);
  await o.goto(`/app/payroll?tab=team&month=${month}`);
  await expect(o.getByRole("row", { name: /Asha Staff/ }).getByText("₹ 120.00", { exact: true }).first()).toBeVisible();
  await o.goto(`/app/payroll?tab=conveyance&month=${month}`);
  await expect(o.getByText(/In payroll · .*\(1\)/)).toBeVisible();
  await expect(o.getByText(/Total in .* salaries: ₹ 120\.00/)).toBeVisible();
  await shot(o, "2-admin-in-payroll");
});

test("3: admin rejects it from the payroll sheet, then adds it back", async () => {
  const o = pages.owner;
  await o.getByLabel("Note (optional)").fill("Not office work");
  await o.getByRole("button", { name: "Reject" }).click();
  await toast(o, /Rejected: taken out of that month's salary/);
  await o.reload();
  await expect(o.getByText(/Rejected · .*\(1\)/)).toBeVisible();
  await expect(o.getByText("Not office work")).toBeVisible();
  await o.goto(`/app/payroll?tab=team&month=${month}`);
  await expect(o.getByRole("row", { name: /Asha Staff/ }).getByText("₹ 120.00", { exact: true })).toHaveCount(0);
  await shot(o, "3-rejected");

  const a = pages.a;
  await a.goto("/app/payroll?tab=conveyance");
  await expect(a.getByText("Rejected").first()).toBeVisible();
  await expect(a.getByRole("button", { name: "Withdraw" })).toHaveCount(0);

  await o.goto(`/app/payroll?tab=conveyance&month=${month}`);
  await o.getByRole("button", { name: "Add back to payroll" }).click();
  await toast(o, /Saved: it is in that month's salary/);
  await o.reload();
  await expect(o.getByText(/In payroll · .*\(1\)/)).toBeVisible();
  await o.goto(`/app/payroll?tab=team&month=${month}`);
  await expect(o.getByRole("row", { name: /Asha Staff/ }).getByText("₹ 120.00", { exact: true }).first()).toBeVisible();
  expect(problems).toEqual([]);
});
