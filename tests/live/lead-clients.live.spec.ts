import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check (12 Dec 2026, Kamal / Gaurav / Kripal "see all clients"): a Senior's client list holds the clients
// allotted to their line and the ones whose tasks they are on themselves — not a client that only has a task of
// someone in their line (e.g. an automatic compliance task for an unallocated client sent to the rule's fallback
// person). Throw-away @e2e.invalid firm: remove it afterwards with `npm run test:e2e:cleanup`.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Lead Clients ${run}`, email: `lc12-${run}@e2e.invalid`, password: "Lc12-Pass-12345" };
const mail = (k: string) => `lc12-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/lead-clients";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const C = {
  alpha: `Alpha Allotted ${run}`, // allotted to Sita (in the Senior's line)
  beta: `Beta Unallotted Task ${run}`, // nobody allotted; an automatic task with maker Sita
  gamma: `Gamma Lead Checks ${run}`, // nobody allotted; a task the Senior checks
  delta: `Delta Nobody ${run}`, // nothing at all
};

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
const clientLink = (page: Page, name: string) => page.getByRole("link", { name }).filter({ visible: true });
async function task(clientId: string, title: string, maker: string | null, checker: string | null) {
  const id = (await pool.query(
    `INSERT INTO tasks (id, organization_id, client_id, title, status, maker_employee_id, checker_employee_id, workflow_code, stage_no, start_at, due_at, created_at, updated_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'ASSIGNED', $4, $5, 'WF_GST', 0, now() - interval '1 hour', now() + interval '5 days', now(), now()) RETURNING id`,
    [org, clientId, title, maker, checker])).rows[0].id;
  if (maker) await pool.query(`INSERT INTO task_assignments (id, task_id, employee_id, assigned_at) VALUES (gen_random_uuid(), $1, $2, now())`, [id, maker]);
}
async function sees(page: Page, yes: string[], no: string[]) {
  await page.goto("/app/clients");
  for (const n of yes) await expect(clientLink(page, n), `should see ${n}`).toBeVisible();
  for (const n of no) await expect(clientLink(page, n), `should not see ${n}`).toHaveCount(0);
}

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, a Senior with one staff member, four clients", async ({ browser }) => {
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
  const emp = await pool.query<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE email = ANY($1)`, [["lead", "sita"].map(mail)]);
  if (emp.rows.length < 2) {
    ids = (await seedTeam(owner.email, [
      { key: "lead", name: "Kunal Senior", email: mail("lead"), role: "SENIOR", salary: 45000 },
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", reportsTo: "lead", salary: 30000 },
    ])).ids;
  } else {
    for (const k of ["lead", "sita"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
  }
  for (const [k, name] of Object.entries(C)) {
    client[k] = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, name])).rows[0]?.id ?? "";
    if (client[k]) continue;
    client[k] = await seedClient(org, name);
    if (k === "alpha") await allocate(org, client[k], ids.sita, ist(-30));
    if (k === "beta") await task(client[k], "GSTR-3B · Nov 2026 (automatic)", ids.sita, null);
    if (k === "gamma") await task(client[k], "TDS return · Q2", null, ids.lead);
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password);
});

test("1 · the Senior sees the line's allotted client and the one they check — not a line member's unallotted task client", async () => {
  await sees(pages.lead, [C.alpha, C.gamma], [C.beta, C.delta]);
  await shot(pages.lead, "1-senior-clients");
  // Opening it directly does not work either.
  await pages.lead.goto(`/app/clients/${client.beta}`);
  await expect(pages.lead.getByText("Page not found").first()).toBeAttached();
});

test("2 · the staff member sees their allotted client and the one with their own task only", async () => {
  await sees(pages.sita, [C.alpha, C.beta], [C.gamma, C.delta]);
  await shot(pages.sita, "2-staff-clients");
});

test("3 · the owner sees all four", async () => {
  await sees(pages.owner, Object.values(C), []);
});
