import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 2 Dec 2026 request in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`). Client: "give the right on the admin portal to enable the rights to team
// to see the security passwords, and admin will allow the person who is required for the same."
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Pw Firm ${run}`, email: `pw-${run}@e2e.invalid`, password: "PwCheck-Pass-12345" };
const mail = (k: string) => `pw-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/client-passwords";
const GST_PW = `Gst@Secret-${run}`;
const IT_PW = `It#Secret-${run}`;

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let clientId = "";
let seniorId = "";
const clientName = `Gamma Exports ${run}`;
const pages: Record<string, Page> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string) {
  const ctx = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = watch(await ctx.newPage(), who);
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
const views = async () => (await pool.query(`SELECT a.metadata->>'portal' AS portal, u.email FROM audit_logs a JOIN users u ON u.id = a.actor_user_id WHERE a.organization_id = $1 AND a.action = 'client.password_viewed' ORDER BY a.created_at`, [org])).rows;

test.afterAll(async () => { await disconnectRules(); await pool.end(); });

test("setup: firm, a senior and a staff member, one client", async ({ browser }) => {
  if (process.env.LIVE_RUN) {
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
    clientId = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, clientName])).rows[0].id;
    seniorId = (await pool.query(`SELECT id FROM employees WHERE email = $1`, [mail("s")])).rows[0].id;
    await pool.query(`UPDATE organization_memberships SET granted_capabilities = '{}' WHERE employee_id = $1`, [seniorId]);
    await pool.query(`DELETE FROM audit_logs WHERE organization_id = $1 AND action = 'client.password_viewed'`, [org]);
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
    const team = await seedTeam(owner.email, [
      { key: "s", name: "Sonu Senior", email: mail("s"), role: "SENIOR", salary: 30000 },
      { key: "t", name: "Tara Staff", email: mail("t"), role: "STAFF", salary: 20000 },
    ]);
    org = team.org;
    seniorId = team.ids.s;
    clientId = await seedClient(org, clientName);
  }
  // The senior works on this client (a team member opens only the clients of their work).
  const allocated = await pool.query(`SELECT 1 FROM team_allocations WHERE client_id = $1 AND employee_id = $2`, [clientId, seniorId]);
  if (!allocated.rowCount) await allocate(org, clientId, seniorId, new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10));
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.s = await signedIn(browser, "senior", mail("s"), owner.password);
});

test("1: admin saves portal passwords; they stay hidden until Show, and each view is logged", async () => {
  const o = pages.owner;
  await o.goto(`/app/clients/${clientId}?tab=details`);
  await o.getByLabel("GST user ID").fill(`gstuser${run}`);
  await o.getByLabel("GST password").fill(GST_PW);
  await o.getByLabel("Income Tax user ID").fill("ABCDE1234F");
  await o.getByLabel("Income Tax password").fill(IT_PW);
  await o.getByRole("button", { name: "Save details" }).click();
  await toast(o, /^Saved/);
  const stored = (await pool.query(`SELECT gst_password_encrypted g FROM clients WHERE id = $1`, [clientId])).rows[0].g as string;
  expect(stored).toBeTruthy();
  expect(stored).not.toContain(GST_PW); // stored encrypted

  await o.goto(`/app/clients/${clientId}`);
  await expect(o.getByText(`GST: gstuser${run}`)).toBeVisible();
  expect(await o.content()).not.toContain(GST_PW); // not in the page until asked for
  await o.getByRole("button", { name: "Show GST password" }).click();
  await expect(o.getByTestId("password-GST")).toHaveText(GST_PW);
  await expect(o.getByRole("button", { name: "Show Income Tax password" })).toBeVisible(); // only the one asked for
  await shot(o, "1-admin-shown");
  await o.getByRole("button", { name: "Copy" }).click();
  await expect(o.getByRole("button", { name: "Copied" })).toBeVisible();
  await o.getByRole("button", { name: "Hide GST password" }).click();
  await expect(o.getByTestId("password-GST")).toHaveCount(0);
  expect(await views()).toEqual([{ portal: "gst", email: owner.email }]);
});

test("2: a senior without the right sees that a password is saved, never the password", async () => {
  const s = pages.s;
  await s.goto(`/app/clients/${clientId}`);
  await expect(s.getByText(`GST: gstuser${run}`)).toBeVisible();
  await expect(s.getByText("(password saved)").first()).toBeVisible();
  await expect(s.getByText(/Passwords are shown only to people an administrator allows/)).toBeVisible();
  await expect(s.getByRole("button", { name: /Show .* password/ })).toHaveCount(0);
  expect(await s.content()).not.toContain(GST_PW);
  await shot(s, "2-senior-without-right");
});

test("3: admin grants the right; the senior can now see the password (logged)", async () => {
  const o = pages.owner;
  await o.goto(`/app/employees/${seniorId}`);
  const right = o.getByRole("checkbox", { name: /See client portal passwords/ });
  await expect(right).toBeEnabled();
  await right.check();
  await o.getByRole("button", { name: "Save rights" }).click();
  await toast(o, /saved|updated/i);
  await shot(o, "3-admin-grants");

  const s = pages.s;
  await s.goto(`/app/clients/${clientId}`);
  await s.getByRole("button", { name: "Show Income Tax password" }).click();
  await expect(s.getByTestId("password-Income Tax")).toHaveText(IT_PW);
  await shot(s, "3-senior-with-right");
  expect((await views()).at(-1)).toEqual({ portal: "incomeTax", email: mail("s") });
});

test("4: admin takes the right back; the senior can no longer see it", async () => {
  const before = (await views()).length;
  const o = pages.owner;
  await o.goto(`/app/employees/${seniorId}`);
  await o.getByRole("checkbox", { name: /See client portal passwords/ }).uncheck();
  await o.getByRole("button", { name: "Save rights" }).click();
  await toast(o, /saved|updated/i);

  const s = pages.s;
  await s.goto(`/app/clients/${clientId}`);
  await expect(s.getByRole("button", { name: /Show .* password/ })).toHaveCount(0);
  await expect(s.getByText("(password saved)").first()).toBeVisible();
  expect(await views()).toHaveLength(before);
  expect(problems).toEqual([]);
});
