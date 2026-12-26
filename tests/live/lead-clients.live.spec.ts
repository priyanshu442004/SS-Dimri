import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedService, seedTeam } from "../e2e/rules-db";

// Live check (12 Dec 2026, Kamal / Gaurav / Kripal "see all clients"): a Senior sees the clients allotted to their
// line and the ones whose tasks they are on themselves — not a client that only has a task of someone in their line
// (e.g. an automatic compliance task for an unallocated client sent to the rule's fallback person). Not in Clients,
// and not in Tasks, Trackers, the compliance tracker, Search, a service's client list or bulk allocation either.
// A client login sees only its own business. Throw-away @e2e.invalid firm: `npm run test:e2e:cleanup` afterwards.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Lead Clients ${run}`, email: `lc12-${run}@e2e.invalid`, password: "Lc12-Pass-12345" };
const mail = (k: string) => `lc12-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/lead-clients";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const C = {
  alpha: `Alpha Allotted ${run}`, // allotted to Sita (in the Senior's line); has a client login
  beta: `Beta Unallotted Task ${run}`, // nobody allotted; an automatic compliance task with maker Sita
  gamma: `Gamma Lead Checks ${run}`, // nobody allotted; a task the Senior checks
  delta: `Delta Nobody ${run}`, // nothing at all
  epsilon: `Epsilon Other Team ${run}`, // allotted to Ravi, outside the Senior's line
};
const T = { alpha: `Alpha books ${run}`, beta: `Beta GSTR-3B auto ${run}`, gamma: `Gamma TDS check ${run}`, epsilon: `Epsilon audit ${run}` };
const SERVICE = `Audit Service ${run}`;

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
const client: Record<string, string> = {};
const task: Record<string, string> = {};
let serviceId = "";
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
const text = (page: Page, s: string) => page.getByText(s, { exact: false }).filter({ visible: true });
const notFound = (page: Page) => expect(page.getByText("Page not found").first()).toBeAttached();
async function seedTask(clientId: string, title: string, maker: string | null, checker: string | null, opts: { compliance?: boolean; clientVisible?: boolean } = {}) {
  const id = (await pool.query(
    `INSERT INTO tasks (id, organization_id, client_id, title, status, maker_employee_id, checker_employee_id, workflow_code, stage_no, start_at, due_at, client_visible, created_at, updated_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'ASSIGNED', $4, $5, 'WF_GST', 0, now() - interval '1 hour', now() + interval '5 days', $6, now(), now()) RETURNING id`,
    [org, clientId, title, maker, checker, !!opts.clientVisible])).rows[0].id;
  if (maker) await pool.query(`INSERT INTO task_assignments (id, task_id, employee_id, assigned_at) VALUES (gen_random_uuid(), $1, $2, now())`, [id, maker]);
  if (opts.compliance) {
    await pool.query(
      `INSERT INTO compliance_entries (id, organization_id, client_id, department, compliance_type, due_date, internal_due_date, period_label, responsible_employee_id, task_id, auto_created, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'GST', $3, $4::date, $5::date, 'Nov 2026', $6, $7, true, now(), now())`,
      [org, clientId, `GSTR-3B ${run}`, ist(10), ist(5), maker, id]);
  }
  return id;
}
async function sees(page: Page, yes: string[], no: string[], views = [""]) {
  // A Senior has "My clients" and "My team's clients" (15 Dec 2026): each client is on one of them.
  const found = new Set<string>();
  for (const v of views) {
    await page.goto(`/app/clients${v}`);
    await expect(page.getByRole("row").nth(1)).toBeVisible();
    for (const n of no) await expect(clientLink(page, n), `should not see ${n}`).toHaveCount(0);
    for (const n of yes) if (await clientLink(page, n).count()) found.add(n);
  }
  expect([...found].sort()).toEqual([...yes].sort());
}

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, a Senior with one staff member, someone outside their line, five clients, a client login", async ({ browser }) => {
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
      { key: "lead", name: "Kunal Senior", email: mail("lead"), role: "SENIOR", salary: 45000 },
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", reportsTo: "lead", salary: 30000 },
      { key: "ravi", name: "Ravi Outside", email: mail("ravi"), role: "STAFF", salary: 30000 },
    ])).ids;
  } else {
    for (const k of ["lead", "sita", "ravi"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
  }
  // Like Kamal / Kripal: Services and Allocations given to the Senior by name.
  await pool.query(`UPDATE organization_memberships SET granted_capabilities = ARRAY['services.manage','allocations.manage'] WHERE employee_id = $1`, [ids.lead]);
  serviceId = (await pool.query(`SELECT id FROM services WHERE organization_id = $1 AND name = $2`, [org, SERVICE])).rows[0]?.id ?? (await seedService(org, SERVICE));
  for (const [k, name] of Object.entries(C)) {
    client[k] = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, name])).rows[0]?.id ?? "";
    if (!client[k]) {
      client[k] = await seedClient(org, name);
      if (k === "alpha") await allocate(org, client[k], ids.sita, ist(-30));
      if (k === "epsilon") await allocate(org, client[k], ids.ravi, ist(-30));
      if (k === "alpha" || k === "epsilon") await pool.query(`INSERT INTO client_services (id, organization_id, client_id, service_id, status, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, 'ACTIVE', now(), now())`, [org, client[k], serviceId]);
    }
  }
  for (const k of Object.keys(T) as (keyof typeof T)[]) {
    task[k] = (await pool.query(`SELECT id FROM tasks WHERE organization_id = $1 AND title = $2`, [org, T[k]])).rows[0]?.id ?? "";
    if (task[k]) continue;
    if (k === "alpha") task[k] = await seedTask(client.alpha, T.alpha, ids.sita, null, { clientVisible: true });
    if (k === "beta") task[k] = await seedTask(client.beta, T.beta, ids.sita, null, { compliance: true });
    if (k === "gamma") task[k] = await seedTask(client.gamma, T.gamma, null, ids.lead, { clientVisible: true });
    if (k === "epsilon") task[k] = await seedTask(client.epsilon, T.epsilon, ids.ravi, null, { clientVisible: true });
  }
  // A client login for Alpha (same password as the owner).
  const cu = (await pool.query(`SELECT id FROM users WHERE email = $1`, [mail("client")])).rows[0]?.id;
  if (!cu) {
    const hash = (await pool.query(`SELECT a.password FROM accounts a JOIN users u ON u.id = a.user_id WHERE u.email = $1 AND a.provider_id = 'credential'`, [owner.email])).rows[0].password;
    const user = (await pool.query(`INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (gen_random_uuid(), 'Alpha Owner', $1, true, now(), now()) RETURNING id`, [mail("client")])).rows[0].id;
    await pool.query(`INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (gen_random_uuid(), $1::text, 'credential', $1::uuid, $2, now(), now())`, [user, hash]);
    await pool.query(`INSERT INTO organization_memberships (id, organization_id, user_id, role, status, client_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, 'CLIENT', 'ACTIVE', $3, now(), now())`, [org, user, client.alpha]);
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password);
});

test("1 · Clients: the Senior sees the line's allotted client and the one they check — not a line member's unallotted task client", async () => {
  await sees(pages.lead, [C.alpha, C.gamma], [C.beta, C.delta, C.epsilon], ["", "?view=team"]);
  await shot(pages.lead, "1-senior-clients");
  await pages.lead.goto(`/app/clients/${client.beta}`);
  await notFound(pages.lead);
});

test("2 · Clients: the staff member sees their allotted client and the one with their own task only", async () => {
  await sees(pages.sita, [C.alpha, C.beta], [C.gamma, C.delta, C.epsilon]);
  await shot(pages.sita, "2-staff-clients");
});

test("3 · Clients: the owner sees all five", async () => {
  await sees(pages.owner, Object.values(C), []);
});

test("4 · Tasks, task page, Trackers and Search: the Senior does not see the line member's task on the unallotted client", async () => {
  const l = pages.lead;
  await l.goto("/app/tasks?scope=all");
  await expect(text(l, T.alpha).first()).toBeVisible();
  await expect(text(l, T.beta)).toHaveCount(0);
  await expect(text(l, T.epsilon)).toHaveCount(0);
  await shot(l, "4-senior-tasks");
  await l.goto(`/app/tasks/${task.beta}`);
  await notFound(l);
  await l.goto("/app/trackers?tab=compliance");
  await expect(text(l, T.beta)).toHaveCount(0);
  await l.goto(`/app/search?q=${encodeURIComponent(`Beta Unallotted Task ${run}`)}`);
  await expect(text(l, T.beta)).toHaveCount(0);
  await expect(clientLink(l, C.beta)).toHaveCount(0);
  await l.goto(`/app/search?q=${encodeURIComponent(`Alpha Allotted ${run}`)}`);
  await expect(clientLink(l, C.alpha).first()).toBeVisible();
});

test("5 · compliance tracker: the owner sees the Beta row, the Senior does not; Sita still has her own task", async () => {
  await pages.owner.goto("/app/compliances?dept=GST&month=all");
  await expect(text(pages.owner, C.beta).first()).toBeVisible();
  await pages.lead.goto("/app/compliances?dept=GST&month=all");
  await expect(text(pages.lead, C.beta)).toHaveCount(0);
  await shot(pages.lead, "5-senior-compliance");
  await pages.sita.goto("/app/tasks");
  await expect(text(pages.sita, T.beta).first()).toBeVisible();
});

test("6 · a service's client list and bulk allocation show only the Senior's own / allocatable clients", async () => {
  const l = pages.lead;
  await l.goto(`/app/services/${serviceId}`);
  await expect(text(l, C.alpha).first()).toBeVisible();
  await expect(text(l, C.epsilon)).toHaveCount(0);
  await pages.owner.goto(`/app/services/${serviceId}`);
  await expect(text(pages.owner, C.epsilon).first()).toBeVisible();
  await l.goto("/app/allocations/bulk");
  // Allocatable: their line's client and the ones nobody has yet — never Ravi's client.
  await expect(l.getByText(C.epsilon)).toHaveCount(0);
  await expect(l.getByText(C.alpha).first()).toBeAttached();
  await expect(l.getByText(C.delta).first()).toBeAttached();
  await shot(l, "6-senior-bulk");
  const res = await l.request.get("/app/allocations/import/template");
  expect(res.status()).toBe(200);
});

test("7 · the client login sees only its own business", async ({ browser }) => {
  const c = await signedIn(browser, "client", mail("client"), owner.password);
  await expect(c).toHaveURL(/\/client/);
  await c.goto("/client/work");
  await expect(text(c, T.alpha).first()).toBeVisible();
  for (const t of [T.gamma, T.epsilon, T.beta]) await expect(text(c, t)).toHaveCount(0);
  await shot(c, "7-client-work");
  await c.goto(`/client/work/${task.gamma}`);
  await notFound(c);
  // Staff pages are closed to a client login.
  await c.goto("/app/clients");
  await expect(c).toHaveURL(/\/client/);
  await c.goto(`/app/clients/${client.epsilon}`);
  await expect(c).toHaveURL(/\/client/);
  await c.context().close();
});

test("8 · observations: the Senior sees their line's client and their own, not the line member's on an unallotted client", async () => {
  const obs = { alpha: `Alpha obs ${run}`, beta: `Beta obs ${run}`, epsilon: `Epsilon obs ${run}` };
  for (const [k, details] of Object.entries(obs)) {
    if ((await pool.query(`SELECT 1 FROM client_observations WHERE organization_id = $1 AND details = $2`, [org, details])).rows.length) continue;
    const who = k === "epsilon" ? ids.ravi : ids.sita;
    await pool.query(`INSERT INTO client_observations (id, organization_id, client_id, observed_on, details, responsible_employee_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3::date, $4, $5, now(), now())`,
      [org, client[k], ist(-1), details, who]);
  }
  await pages.owner.goto("/app/observations");
  for (const d of Object.values(obs)) await expect(text(pages.owner, d).first()).toBeVisible();
  await pages.lead.goto("/app/observations");
  await expect(text(pages.lead, obs.alpha).first()).toBeVisible();
  await expect(text(pages.lead, obs.beta)).toHaveCount(0);
  await expect(text(pages.lead, obs.epsilon)).toHaveCount(0);
  await pages.sita.goto("/app/observations");
  await expect(text(pages.sita, obs.beta).first()).toBeVisible();
  await expect(text(pages.sita, obs.epsilon)).toHaveCount(0);
  await shot(pages.lead, "8-senior-observations");
});
