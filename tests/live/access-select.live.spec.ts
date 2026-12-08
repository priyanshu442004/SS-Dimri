import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of "Select Clients / Select Staff" (client feedback 8 Dec 2026) in a throw-away @e2e.invalid firm
// (remove it afterwards with `npm run test:e2e:cleanup`). On the employee page of a Manager, and on
// Client & team access: each list first offers Select All or Select Manually; nothing is ticked by default;
// Select Manually opens the full list with Select All / Unselect All; the Manager then sees only the ticked ones.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Access Firm ${run}`, email: `acc08-${run}@e2e.invalid`, password: "Acc08-Pass-12345" };
const mail = (k: string) => `acc08-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/access08";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const C = { alpha: `Alpha Traders ${run}`, beta: `Beta Foods ${run}`, gamma: `Gamma Steel ${run}` };
/** A client nobody in the Manager's line works on: never listed for them on the employee page. */
const OUTSIDE = `Delta Outside ${run}`;

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
const client: Record<string, string> = {};
const pages: Record<string, Page> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string) {
  const page = watch(await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(), who);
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
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const toast = (page: Page, text: RegExp) => expect(page.getByText(text).first()).toBeVisible({ timeout: 20_000 });
const picker = (page: Page, which: "clientMode" | "staffMode"): Locator => page.getByTestId(`picker-${which}`);
const clientLink = (page: Page, name: string) => page.getByRole("link", { name }).filter({ visible: true });

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, a Manager with two staff, three clients allotted to the staff", async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  const existing = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0];
  if (existing) {
    org = existing.organization_id;
  } else {
    const page = watch(await (await browser.newContext()).newPage(), "register");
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
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
  }
  await pool.query(`UPDATE organizations SET licensed_user_limit = 10 WHERE id = $1`, [org]);
  const emp = await pool.query<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE email = ANY($1)`, [["lead", "sita", "ravi"].map(mail)]);
  if (emp.rows.length < 3) {
    ids = (await seedTeam(owner.email, [
      { key: "lead", name: "Kiran Lead", email: mail("lead"), role: "MANAGER", salary: 45000 },
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", reportsTo: "lead", salary: 30000 },
      { key: "ravi", name: "Ravi Staff", email: mail("ravi"), role: "STAFF", reportsTo: "lead", salary: 30000 },
    ])).ids;
  } else {
    for (const k of ["lead", "sita", "ravi"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
  }
  for (const [k, name] of Object.entries(C)) {
    client[k] = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, name])).rows[0]?.id ?? "";
    if (!client[k]) {
      client[k] = await seedClient(org, name);
      await allocate(org, client[k], k === "gamma" ? ids.ravi : ids.sita, ist(-30));
    }
  }
  client.delta = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, OUTSIDE])).rows[0]?.id ?? (await seedClient(org, OUTSIDE));
  await pool.query(`DELETE FROM access_restrictions WHERE organization_id = $1`, [org]);
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
});

test("1 · employee page of the Manager: Select Clients / Select Staff, Select All by default, no list until Select Manually", async () => {
  const page = pages.owner;
  await page.goto(`/app/employees/${ids.lead}`);
  await expect(page.getByRole("heading", { name: "Client & staff access" })).toBeVisible();
  for (const [which, title] of [["clientMode", "Select Clients"], ["staffMode", "Select Staff"]] as const) {
    const p = picker(page, which);
    await expect(p.getByRole("heading", { name: title })).toBeVisible();
    await expect(p.getByRole("radio", { name: /Select All/ })).toBeChecked();
    await expect(p.getByRole("radio", { name: /Select Manually/ })).not.toBeChecked();
    await expect(p.getByRole("checkbox")).toHaveCount(0); // no list yet
  }
  // The Manager sees all three clients and both staff before any choice.
  await pages.lead.goto("/app/clients");
  for (const n of Object.values(C)) await expect(clientLink(pages.lead, n)).toBeVisible();
  await shot(page, "1-default");
});

test("2 · Select Manually opens the full list, nothing ticked; Select All / Unselect All work; save Alpha + Sita only", async () => {
  const page = pages.owner;
  const cl = picker(page, "clientMode");
  await cl.getByRole("radio", { name: /Select Manually/ }).check();
  for (const n of Object.values(C)) await expect(cl.getByRole("checkbox", { name: n, exact: true })).not.toBeChecked();
  await expect(cl.getByText("0 of 3 selected")).toBeVisible();
  // Only what the Manager can be given: the client outside their line is not offered here.
  await expect(cl.getByRole("checkbox", { name: OUTSIDE, exact: true })).toHaveCount(0);
  await expect(cl.getByText(/Listed: the 3 clients Kiran can see/)).toBeVisible();
  await cl.getByRole("button", { name: "Select All", exact: true }).click();
  await expect(cl.getByText("3 of 3 selected")).toBeVisible();
  for (const n of Object.values(C)) await expect(cl.getByRole("checkbox", { name: n, exact: true })).toBeChecked();
  await cl.getByRole("button", { name: "Unselect All", exact: true }).click();
  await expect(cl.getByText("0 of 3 selected")).toBeVisible();
  await expect(cl.getByText(/Nothing ticked/)).toBeVisible();
  await cl.getByRole("checkbox", { name: C.alpha, exact: true }).check();
  await expect(cl.getByText("1 of 3 selected")).toBeVisible();

  const st = picker(page, "staffMode");
  await st.getByRole("radio", { name: /Select Manually/ }).check();
  await expect(st.getByRole("checkbox", { name: "Kiran Lead", exact: true })).toHaveCount(0); // not themselves
  await st.getByRole("checkbox", { name: "Sita Staff", exact: true }).check();
  await shot(page, "2-manual");
  await page.getByRole("button", { name: "Save access" }).click();
  await toast(page, /Saved — Clients: 1 selected manually; Staff: 1 selected manually/);

  // Re-opened: Select Manually kept, Alpha and Sita ticked, the rest not.
  await page.goto(`/app/employees/${ids.lead}`);
  await expect(picker(page, "clientMode").getByRole("radio", { name: /Select Manually/ })).toBeChecked();
  await expect(picker(page, "clientMode").getByRole("checkbox", { name: C.alpha, exact: true })).toBeChecked();
  await expect(picker(page, "clientMode").getByRole("checkbox", { name: C.beta, exact: true })).not.toBeChecked();
  await expect(picker(page, "staffMode").getByRole("checkbox", { name: "Sita Staff", exact: true })).toBeChecked();
  await expect(picker(page, "staffMode").getByRole("checkbox", { name: "Ravi Staff", exact: true })).not.toBeChecked();
  const r = (await pool.query(`SELECT manual_clients, manual_employees, hidden_client_ids, hidden_employee_ids FROM access_restrictions WHERE organization_id = $1 AND scope_kind = 'MEMBER'`, [org])).rows[0];
  expect(r.manual_clients && r.manual_employees).toBe(true);
  expect(new Set(r.hidden_client_ids)).toEqual(new Set([client.beta, client.gamma, client.delta]));
  expect(r.hidden_employee_ids).toContain(ids.ravi);
});

test("3 · the Manager now sees only Alpha and Sita", async () => {
  const l = pages.lead;
  await l.goto("/app/clients");
  await expect(clientLink(l, C.alpha)).toBeVisible();
  await expect(clientLink(l, C.beta)).toHaveCount(0);
  await expect(clientLink(l, C.gamma)).toHaveCount(0);
  await l.goto("/app/employees");
  await expect(l.getByText("Sita Staff").filter({ visible: true }).first()).toBeVisible();
  await expect(l.getByText("Ravi Staff").filter({ visible: true })).toHaveCount(0);
  await shot(l, "3-lead-employees");
});

test("4 · same pickers on Client & team access; back to Select All shows everything again", async () => {
  const page = pages.owner;
  const m = (await pool.query(`SELECT id FROM organization_memberships WHERE employee_id = $1`, [ids.lead])).rows[0].id;
  await page.goto(`/app/access?kind=MEMBER&key=${m}`);
  await expect(picker(page, "clientMode").getByRole("radio", { name: /Select Manually/ })).toBeChecked();
  await page.goto("/app/access?kind=ROLE&key=STAFF");
  await expect(picker(page, "clientMode").getByRole("heading", { name: "Select Clients" })).toBeVisible();
  await picker(page, "clientMode").getByRole("radio", { name: /Select Manually/ }).check();
  await expect(picker(page, "clientMode").getByRole("checkbox", { name: OUTSIDE, exact: true })).toHaveCount(1); // role page lists the whole firm
  await expect(picker(page, "clientMode").getByText(/^Listed:/)).toHaveCount(0);
  await expect(picker(page, "clientMode").getByRole("radio", { name: /Select All/ })).toBeChecked();

  await page.goto(`/app/employees/${ids.lead}`);
  await picker(page, "clientMode").getByRole("radio", { name: /Select All/ }).check();
  await expect(picker(page, "clientMode").getByRole("checkbox")).toHaveCount(0);
  await picker(page, "staffMode").getByRole("radio", { name: /Select All/ }).check();
  await page.getByRole("button", { name: "Save access" }).click();
  await toast(page, /Saved — Clients: all; Staff: all/);
  expect((await pool.query(`SELECT count(*)::int n FROM access_restrictions WHERE organization_id = $1`, [org])).rows[0].n).toBe(0);
  await pages.lead.goto("/app/clients");
  for (const n of Object.values(C)) await expect(clientLink(pages.lead, n)).toBeVisible();
});
