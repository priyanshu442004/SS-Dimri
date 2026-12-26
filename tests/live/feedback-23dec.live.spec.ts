import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam, workedDay } from "../e2e/rules-db";

// Live check of the client feedback of 23 Dec 2026 (S.No. 206–211) in a throw-away @e2e.invalid firm (remove it with
// `npm run test:e2e:cleanup`): debtors, a number for every piece of work, two checks a day, a reason for every
// pending line, the observation report with tasks, bills only in Trackers; for owner, Team Lead and staff.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec23 Firm ${run}`, email: `dec23-${run}@e2e.invalid`, password: "Dec23b-Pass-12345" };
const mail = (k: string) => `dec23-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec23";
const HERE = { latitude: 28.6297, longitude: 77.1386 };
const ist = () => new Date(Date.now() + 5.5 * 3600_000).toISOString();
const today = () => ist().slice(0, 10);
const ALPHA = `Alpha Mills ${run}`;
const BETA = `Beta Foods ${run}`;
const T = (n: number) => `Order task ${n} ${run}`;
const day = (n: number) => new Date(Date.now() + 5.5 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
const PDF = { name: "invoice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF") };

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let org = "";
const ids: Record<string, string> = {};
const pages: Record<string, Page> = {};
const contexts: Record<string, BrowserContext> = {};
const problems: string[] = [];
const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows as R[];

async function signedIn(browser: Browser, who: string, email: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["geolocation"], geolocation: HERE });
  contexts[who] = context;
  const p = await context.newPage();
  p.setDefaultTimeout(30_000);
  p.on("pageerror", (e) => problems.push(`${who} ${p.url()} pageerror: ${e.message}`));
  p.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  p.on("dialog", (d) => void d.accept());
  await p.goto("/login");
  await p.getByLabel("Login ID or email").fill(email);
  await p.locator("#password").fill(owner.password);
  // The site allows 5 sign-ins a minute: wait and press again.
  for (let i = 0; i < 4 && new URL(p.url()).pathname.startsWith("/login"); i++) {
    if (i) await p.waitForTimeout(62_000);
    await p.getByRole("button", { name: "Sign in" }).click();
    await Promise.race([p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 }), p.getByText("Too many attempts").waitFor({ timeout: 30_000 })]);
  }
  await p.waitForLoadState("networkidle").catch(() => undefined);
  pages[who] = p;
  return p;
}
const shot = async (p: Page, name: string) => (await p.waitForLoadState("networkidle").catch(() => undefined), await p.waitForTimeout(400)) ?? p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const toast = (p: Page, text: RegExp | string) => expect(p.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
const card = (p: Page, title: string) => p.locator("section").filter({ has: p.getByRole("heading", { name: title }) }).last();
const choose = async (p: Page, scope: ReturnType<Page["locator"]>, label: string | RegExp, name: string) => {
  await scope.getByRole("combobox", { name: label }).fill(name.slice(0, 10));
  await p.getByRole("option", { name }).first().click();
};

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, a Team Lead, three staff at work, two clients, lunch already over", async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const found = async () => (await q<{ organization_id: string }>(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email]))[0]?.organization_id;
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
    await p.waitForURL(/\/app\/admin/, { timeout: 60_000 });
    await p.context().close();
    org = (await found())!;
    await pool.query(`UPDATE organizations SET licensed_user_limit = 10 WHERE id = $1`, [org]);
    const { ids: made } = await seedTeam(owner.email, [
      { key: "lena", name: "Lena Lead", email: mail("lena"), role: "SENIOR", salary: 50000 },
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", salary: 30000, reportsTo: "lena" },
      { key: "ravi", name: "Ravi Staff", email: mail("ravi"), role: "STAFF", salary: 30000, reportsTo: "lena" },
      { key: "omi", name: "Omi Other", email: mail("omi"), role: "STAFF", salary: 30000 },
    ]);
    const now = ist().slice(11, 16);
    for (const k of ["lena", "sita", "ravi", "omi"]) await workedDay(org, made[k], today(), now > "00:30" ? "00:10" : "00:00", null, { eod: false });
    for (const name of [ALPHA, BETA]) {
      await seedClient(org, name);
      const c = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, name]))[0].id;
      for (const k of ["sita", "ravi", "lena"]) await allocate(org, c, made[k], "2026-12-01");
    }
  }
  for (const k of ["lena", "sita", "ravi", "omi"]) ids[k] = (await q<{ id: string }>(`SELECT id FROM employees WHERE email = $1`, [mail(k)]))[0].id;
  await signedIn(browser, "owner", owner.email);
  await pages.owner.goto("/app/settings"); // the firm's policy row is made when it is first read
  // Lunch ended two minutes ago, whatever the hour of this run.
  const lunchEnd = new Date(Date.now() + 5.5 * 3600_000 - 2 * 60_000).toISOString().slice(11, 16);
  const table = (await q<{ t: string }>(`SELECT table_name AS t FROM information_schema.columns WHERE column_name = 'lunch_end' LIMIT 1`, []))[0].t;
  await pool.query(`INSERT INTO ${table} (id, organization_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, now(), now()) ON CONFLICT DO NOTHING`, [org]).catch(() => undefined);
  await pool.query(`UPDATE ${table} SET lunch_start = '00:00', lunch_end = $2, progress_check_at = $2, plan_check_at = '00:01', morning_plan_by = '23:50', auto_absent_at = '23:59' WHERE organization_id = $1`, [org, lunchEnd]);
  await pool.query(`UPDATE client_contacts SET email = $2 WHERE client_id IN (SELECT id FROM clients WHERE organization_id = $1)`, [org, `client-${run}@e2e.invalid`]);
  for (const [k, n] of [["alpha", ALPHA], ["beta", BETA]]) ids[k] = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, n]))[0].id;
  await signedIn(browser, "lena", mail("lena"));
  await signedIn(browser, "sita", mail("sita"));
});

const xlsx = async (p: Page, url: string) => {
  const r = await p.request.get(url);
  expect(r.status(), url).toBe(200);
  expect(r.headers()["content-type"]).toContain("spreadsheet");
  expect((await r.body()).length).toBeGreaterThan(2000);
};

test("206a – the owner records invoices; the dashboard shows what is outstanding", async () => {
  const p = pages.owner;
  await p.goto("/app/dues?tab=add");
  const c = p.locator("form").filter({ has: p.getByRole("button", { name: "Record invoice" }) });
  for (const [no, amount, ago] of [["SSD-1", "100000", 95], ["SSD-2", "20000", 10]] as const) {
    await choose(p, c, "Client", ALPHA);
    await c.getByLabel("Invoice no.").fill(no);
    await c.getByLabel("Invoice date").fill(day(-ago));
    await c.getByLabel(/Invoice amount/).fill(amount);
    if (no === "SSD-1") await c.locator("input[type=file]").setInputFiles(PDF);
    await c.getByRole("button", { name: "Record invoice" }).click();
    await expect.poll(async () => (await q(`SELECT 1 FROM client_dues WHERE organization_id = $1 AND reference_number = $2`, [org, no])).length, { timeout: 30_000 }).toBe(1);
    await p.reload();
  }
  await p.goto("/app/dues");
  await expect(p.getByRole("row", { name: new RegExp(ALPHA) })).toContainText("₹1,20,000");
  await expect(p.getByRole("row", { name: new RegExp(ALPHA) })).toContainText("₹1,00,000"); // the 90+ part
  await shot(p, "206a-debtors");
  await p.goto(`/app/dues/${ids.alpha}`);
  const who = card(p, "Who follows up");
  await who.getByLabel("Follow-up owner").selectOption({ label: (await who.getByLabel("Follow-up owner").locator("option", { hasText: "Sita" }).first().innerText()).trim() });
  await who.getByLabel("Next follow-up date").fill(today());
  await who.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await q<{ d: string }>(`SELECT next_follow_up_on::text AS d FROM debtors WHERE client_id = $1 AND owner_employee_id = $2`, [ids.alpha, ids.sita]))[0]?.d, { timeout: 20_000 }).toBe(today());
  await p.goto("/app/admin");
  const tiles = p.getByRole("region", { name: "Debtors" });
  await expect(tiles.getByText("₹1,20,000")).toBeVisible();
  await expect(tiles.getByText("Payment follow-ups due today")).toBeVisible();
  await shot(p, "206a-dashboard");
});

test("206b – the follow-up is in Sita's morning plan; logging the answer closes it", async () => {
  const s = pages.sita;
  await s.goto("/app");
  await expect(s.getByRole("region", { name: "Debtors" })).toBeVisible();
  await expect(s.getByRole("link", { name: "Debtors & Fees" }).first()).toBeAttached();
  await s.goto("/app/timesheet?tab=plan");
  await expect(card(s, "To-do list").getByText(new RegExp(ALPHA)).first()).toBeVisible();
  await shot(s, "206b-plan");
  await s.goto(`/app/dues/${ids.alpha}`);
  await expect(s.getByRole("heading", { name: "Payment received" })).toHaveCount(0); // no right to record money
  const copy = await s.request.get((await s.getByRole("link", { name: "Open invoice copy" }).getAttribute("href"))!);
  expect(copy.status()).toBe(200);
  const f = card(s, "Log a follow-up");
  await f.getByLabel("How").selectOption({ label: "Phone call" });
  await f.getByRole("textbox", { name: "What the client said" }).fill("Will pay half this week");
  await f.getByLabel("Promised to pay on").fill(day(2));
  await f.getByRole("button", { name: "Save follow-up" }).click();
  await toast(s, /Follow-up saved/);
  await expect.poll(async () => (await q<{ d: string }>(`SELECT next_follow_up_on::text AS d FROM debtors WHERE client_id = $1`, [ids.alpha]))[0].d).toBe(day(2));
  expect((await q<{ status: string }>(`SELECT i.status FROM daily_plan_items i JOIN daily_plans p ON p.id = i.plan_id WHERE p.employee_id = $1 AND i.debtor_id IS NOT NULL`, [ids.sita]))[0].status).toBe("DONE");
  await shot(s, "206b-followed-up");
});

test("206 rights – a client that is not Sita's to follow up stays closed", async () => {
  const s = pages.sita;
  await s.goto(`/app/dues/${ids.beta}`);
  await expect(s.getByText(/not found|could not be found|does not exist/i).first()).toBeVisible();
  await expect(s.getByRole("heading", { name: BETA })).toHaveCount(0);
});

test("206c – part payment with TDS, balance, missed promise, reminder, write-off, Excel", async () => {
  const p = pages.owner;
  await p.goto(`/app/dues/${ids.alpha}`);
  let c = card(p, "Payment received");
  await c.getByLabel(/Amount received/).fill("40000");
  await c.getByLabel(/TDS deducted/).fill("10000");
  await c.getByLabel(/UTR/).fill("UTR998877");
  await c.getByLabel("Received in account").selectOption({ index: 1 });
  await c.getByRole("button", { name: "Record payment" }).click();
  await toast(p, /Balance: ₹70,000/);
  await p.reload();
  await expect(p.getByRole("row", { name: /SSD-1/ }).first()).toContainText("₹50,000");
  await expect(p.getByRole("row", { name: /SSD-1/ }).first()).toContainText("Part paid");
  await shot(p, "206c-part-paid");
  // Too much money is refused.
  c = card(p, "Payment received");
  await c.getByLabel(/Amount received/).fill("900000");
  await c.getByLabel(/UTR/).fill("X1");
  await c.getByLabel("Received in account").selectOption({ index: 1 });
  await c.getByRole("button", { name: "Record payment" }).click();
  await toast(p, /more than the balance/);
  await pool.query(`UPDATE debtors SET promised_on = $2::date, next_follow_up_on = $2::date WHERE client_id = $1`, [ids.alpha, day(-1)]);
  await p.goto("/app/dues?show=missed");
  await expect(p.getByRole("row", { name: new RegExp(ALPHA) })).toContainText("Promise missed");
  await p.goto(`/app/dues/${ids.alpha}`);
  await p.getByRole("button", { name: "Send reminder" }).click();
  const yes = p.getByRole("alertdialog").getByRole("button").last();
  if (await yes.isVisible({ timeout: 3000 }).catch(() => false)) await yes.click();
  await toast(p, /Reminder sent to/);
});

test("206d – write-off, every tab, Excel files, the client report shows the balance", async () => {
  const p = pages.owner;
  await p.goto(`/app/dues/${ids.alpha}`);
  const row = p.getByRole("row", { name: /SSD-2/ }).first();
  await row.getByText("Write off", { exact: true }).click();
  await row.getByLabel("Reason").fill("Goodwill for the delay");
  await row.getByRole("button", { name: "Write off balance" }).click();
  await expect.poll(async () => (await q<{ status: string }>(`SELECT status FROM client_dues WHERE organization_id = $1 AND reference_number = 'SSD-2'`, [org]))[0].status, { timeout: 20_000 }).toBe("WRITTEN_OFF");
  for (const t of ["invoices", "payments", "fees", "settings"]) { await p.goto(`/app/dues?tab=${t}`); await shot(p, `206c-${t}`); }
  await p.goto("/app/dues?tab=payments");
  await expect(p.getByText("UTR998877").first()).toBeVisible();
  await xlsx(p, "/app/dues/export");
  await xlsx(p, "/app/dues/template");
  await p.goto(`/app/reports/clients/${ids.alpha}?tab=dues`);
  await expect(p.getByRole("row", { name: /SSD-1/ })).toContainText(/₹ ?50,000Part paid/);
  await shot(p, "206c-client-report");
});

test("207 – every task and plan line has its number; the Team Lead types a new one", async () => {
  const p = pages.lena, s = pages.sita;
  await p.goto(`/app/tasks/new?person=${ids.sita}`);
  await p.getByLabel("Task", { exact: true }).fill(T(1));
  for (const n of [2, 3]) {
    await p.getByRole("button", { name: "Add another task for the same people" }).click();
    await p.getByLabel(`Task ${n}`, { exact: true }).fill(T(n));
  }
  await p.getByRole("button", { name: "Create task" }).click();
  await p.waitForURL((u) => !u.pathname.endsWith("/new"), { timeout: 30_000 });
  await s.goto("/app/timesheet?tab=plan");
  const todo = card(s, "To-do list");
  await expect(todo.getByText(T(3)).first()).toBeVisible();
  const lines = await todo.locator("li").count();
  expect(await todo.locator("li").filter({ hasText: /P\d+/ }).count()).toBeGreaterThanOrEqual(lines - 1); // the answered follow-up has none
  await p.goto(`/app/tasks?scope=order&person=${ids.sita}`);
  const box = p.getByLabel(`Priority number of ${T(3)}`);
  await box.fill("1");
  await box.press("Enter");
  await expect.poll(async () => { await s.goto("/app/tasks?scope=mine"); return s.locator("tr, li").filter({ hasText: T(3) }).first().innerText(); }, { timeout: 40_000 }).toMatch(/P1\b/);
  await shot(s, "207-my-tasks");
  await expect(s.locator("tr, li").filter({ hasText: T(1) }).first()).toContainText("P2");
  await p.reload();
  await shot(p, "207-order");
  // The member sees the order and cannot change it.
  await s.goto("/app/tasks?scope=order");
  await expect(s.getByLabel(/^Priority number of/)).toHaveCount(0);
});

test("208 – plan sent, then the 2 pm progress update; the Team Lead sees who has and who has not", async () => {
  const p = pages.lena, s = pages.sita;
  await s.goto("/app/timesheet?tab=plan");
  await s.getByRole("button", { name: "Send plan to my Team Lead" }).click();
  await expect.poll(async () => (await q(`SELECT 1 FROM daily_plans WHERE employee_id = $1 AND plan_submitted_at IS NOT NULL`, [ids.sita])).length, { timeout: 20_000 }).toBe(1);
  await s.reload();
  const c = s.locator("section, form").filter({ has: s.getByRole("button", { name: "Send progress update" }) }).last();
  await c.getByRole("textbox", { name: "What is pending, and why" }).fill("Order task 2 waits for the bank statement");
  await shot(s, "208-progress");
  await c.getByRole("button", { name: "Send progress update" }).click();
  await expect.poll(async () => (await q(`SELECT 1 FROM daily_plans WHERE employee_id = $1 AND progress_at IS NOT NULL`, [ids.sita])).length, { timeout: 20_000 }).toBe(1);
  await p.goto("/app/timesheet?tab=team-plans");
  const checks = card(p, "Checked twice a day: who has updated");
  await expect(checks).toContainText("Sita Staff");
  await expect(checks).toContainText("Ravi Staff");
  await expect(p.getByText("Order task 2 waits for the bank statement").first()).toBeVisible();
  await shot(p, "208-team");
  await p.getByRole("link", { name: "Open plan" }).first().click();
  await expect(p.getByRole("region", { name: "Order of work" })).toBeVisible();
  await shot(p, "208-open-plan");
  await p.goto("/app/exceptions?tab=checks");
  await expect(p.getByRole("row", { name: /Ravi Staff/ })).toContainText("Not updated");
  await shot(p, "208-exceptions");
  await pages.owner.goto("/app/settings?tab=policy");
  await expect(pages.owner.getByLabel(/First check of the day/)).toHaveValue("00:01");
});

test("the to-do list finishes 30 tasks at once in seconds; the order page opens with plan lines", async ({ browser }) => {
  const old = `${day(-1)}T11:00:00+05:30`;
  const made = (await q(`SELECT 1 FROM tasks WHERE organization_id = $1 AND title = $2`, [org, `Bulk return ${run}`])).length; // a repeated run
  for (let i = made; i < 30; i++) {
    const started = i < 6; // work begun yesterday: its time goes to the timesheet when it is sent for review
    const { rows: [t] } = await pool.query<{ id: string }>(
      `INSERT INTO tasks (id, organization_id, client_id, title, status, maker_employee_id, checker_employee_id, due_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4::"TaskStatus", $5, $6, now(), now(), now()) RETURNING id`,
      [org, ids.beta, `Bulk return ${run}`, started ? "IN_PROGRESS" : "ASSIGNED", ids.ravi, ids.lena]);
    await pool.query(`INSERT INTO task_assignments (id, task_id, employee_id, assigned_at) VALUES (gen_random_uuid(), $1, $2, now())`, [t.id, ids.ravi]);
    await pool.query(`INSERT INTO compliance_entries (id, organization_id, department, compliance_type, client_id, due_date, responsible_employee_id, task_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'GST', $2, $3, $4::date, $5, $6, now(), now())`, [org, `Bulk return ${run} ${i}`, ids.beta, today(), ids.ravi, t.id]);
    if (started) await pool.query(`INSERT INTO task_activities (id, task_id, actor_user_id, type, from_value, to_value, created_at) SELECT gen_random_uuid(), $1, u.id, 'STATUS_CHANGED', 'ASSIGNED', 'IN_PROGRESS', $3::timestamptz FROM users u WHERE u.email = $2`, [t.id, mail("ravi"), old]);
  }
  await signedIn(browser, "ravi", mail("ravi"));
  const r = pages.ravi;
  await r.goto("/app/timesheet?tab=plan");
  const from = Date.now();
  if (!made) { // the browser's own question is accepted by itself
    await r.getByRole("button", { name: "Mark all 30 done" }).click();
    await expect(r.getByText(/30 lines marked done/).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  }
  const took = Date.now() - from;
  console.log(`30 tasks finished in ${took} ms`);
  expect(took).toBeLessThan(15_000);
  expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM tasks WHERE organization_id = $1 AND title = $2 AND status = 'PENDING_REVIEW'`, [org, `Bulk return ${run}`]))[0].n).toBe(30);
  const serials = (await q<{ k: string }>(`SELECT work_date::text || '|' || serial_number AS k FROM timesheet_entries WHERE employee_id = $1`, [ids.ravi])).map((x) => x.k);
  expect(serials.length).toBeGreaterThanOrEqual(6);
  expect(new Set(serials).size).toBe(serials.length);
  // A plan line that is not a task is in the order of work too: the page must open with it.
  await pool.query(`INSERT INTO daily_plan_items (id, plan_id, task, origin, sort_order, created_at, updated_at) SELECT gen_random_uuid(), id, $2, 'PLANNED', 99, now(), now() FROM daily_plans WHERE employee_id = $1 AND plan_date = $3::date`, [ids.ravi, `Typed line ${run}`, today()]);
  await pages.lena.goto(`/app/tasks?scope=order&person=${ids.ravi}`);
  await expect(pages.lena.getByText(`Typed line ${run}`).first()).toBeVisible();
  await shot(pages.lena, "207-order-with-plan-line");
});

test("209 – the EOD needs a real reason for each pending line; the Exception report shows it", async () => {
  const s = pages.sita, p = pages.lena;
  await s.goto("/app/timesheet?tab=plan");
  const c = card(s, "EOD report (your timesheet)");
  // P1 comes first, as in the to-do list.
  expect((await c.getByRole("region", { name: "Added automatically" }).innerText()).match(/\bP\d+/g)).toEqual(["P1", "P2", "P3"]);
  const fill = async (choice: string, note: string) => {
    for (const n of [1, 2, 3]) await c.getByRole("radiogroup", { name: `Status of ${T(n)}` }).getByText(n === 2 ? "Pending" : "Done", { exact: true }).click();
    await c.getByLabel(`Reason for ${T(2)}`, { exact: true }).selectOption(choice);
    await c.getByLabel(`Note, Reason for ${T(2)}`).fill(note);
  };
  await fill("Other", "pending");
  await c.getByRole("button", { name: "File EOD report" }).click();
  await toast(s, /write the reason next to/);
  await shot(s, "209-refused");
  await s.reload();
  await fill("Data awaited from client", "bank statement");
  await c.getByRole("button", { name: "File EOD report" }).click();
  await expect.poll(async () => (await q(`SELECT 1 FROM daily_plans WHERE employee_id = $1 AND eod_submitted_at IS NOT NULL`, [ids.sita])).length, { timeout: 30_000 }).toBe(1);
  await s.reload();
  await expect(s.getByText(/Data awaited from client: bank statement/).first()).toBeVisible();
  await shot(s, "209-filed");
  await p.goto("/app/exceptions?tab=reasons");
  await expect(p.getByRole("row", { name: /Data awaited from client: bank statement/ })).toContainText(T(2));
  await shot(p, "209-exceptions");
  for (const t of ["reasons", "checks", "all", "eod"]) await xlsx(p, `/app/exceptions/export?tab=${t}`);
});

test("210 – observation report: log, create the task from it, Excel; a task from the Client Pending Report", async () => {
  const p = pages.lena;
  await p.goto("/app/observations");
  const f = card(p, "Log an observation");
  await f.getByLabel("Client").selectOption({ label: BETA });
  await f.getByRole("textbox", { name: /^Observation/ }).fill("GST figures of October do not match our books");
  await f.getByRole("button", { name: "Log observation" }).click();
  await p.waitForURL(/\/app\/observations\/[0-9a-f-]{36}/);
  await p.goto("/app/observations?tab=report");
  const row = p.getByRole("row", { name: /GST figures of October/ });
  await row.getByRole("link", { name: "Create task" }).click();
  await expect(p.getByLabel("Task", { exact: true })).toHaveValue(/Client observation: GST figures/);
  await choose(p, p.locator("form").last(), /Assign|person/i, "Ravi Staff");
  await p.getByRole("button", { name: "Create task" }).click();
  await p.waitForURL((u) => !u.pathname.endsWith("/new"), { timeout: 30_000 });
  await p.goto("/app/observations?tab=report");
  await expect(row).toContainText("Client observation: GST figures");
  await expect(row).toContainText(/In progress/i);
  await shot(p, "210-report");
  await xlsx(p, "/app/observations/export");
  // The other side: what we wait for from the client.
  await pool.query(`INSERT INTO pending_items (id, organization_id, client_id, category, pending_with, client_visible, request_description, requested_on, status, raised_by_employee_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, 'DAILY', 'CLIENT', false, 'Bank statement of October', $3::date, 'OPEN', $4, now(), now())`, [org, ids.beta, today(), ids.lena]);
  await p.goto("/app/timesheet?tab=report");
  await p.getByRole("row", { name: /Bank statement of October/ }).getByRole("link", { name: "Create task" }).click();
  await expect(p.getByLabel("Task", { exact: true })).toHaveValue("Get from client: Bank statement of October");
  await expect(p.getByText(BETA).first()).toBeVisible();
  await shot(p, "210-task-prefilled");
});

test("211 – utility bills are inside Trackers only", async () => {
  const p = pages.owner;
  await p.goto("/app/trackers?tab=utility");
  await expect(p.getByRole("navigation", { name: "Utility bills" })).toBeVisible();
  await expect(p.locator("aside").getByRole("link", { name: "Utility bills" })).toHaveCount(0);
  await p.goto("/app/utility-bills");
  await expect(p).toHaveURL(/\/app\/trackers\?tab=utility/);
});

test("every page of the round opens for owner, lead and staff on a phone", async () => {
  test.setTimeout(420_000);
  const urls: Record<string, string[]> = {
    owner: ["/app", "/app/dues", "/app/dues?tab=invoices", "/app/dues?tab=add", "/app/dues?tab=settings", `/app/dues/${ids.alpha}`, "/app/exceptions?tab=reasons", "/app/exceptions?tab=checks", "/app/observations?tab=report", "/app/notifications?tab=exceptions", "/app/reports/clients", "/app/timesheet?tab=team-plans&scope=all"],
    lena: ["/app", "/app/tasks", `/app/tasks?scope=order&person=${ids.sita}`, "/app/timesheet?tab=plan", "/app/timesheet?tab=team-plans", "/app/timesheet?tab=midday", "/app/exceptions?tab=reasons", "/app/observations?tab=report", "/app/timesheet?tab=report"],
    sita: ["/app", "/app/tasks", "/app/tasks?scope=order", "/app/timesheet?tab=plan", "/app/dues", `/app/dues/${ids.alpha}`, "/app/observations?tab=report"],
  };
  const bad: string[] = [];
  await Promise.all(Object.keys(urls).map(async (who) => {
    const p = pages[who];
    await p.setViewportSize({ width: 390, height: 844 });
    for (const url of urls[who]) {
      const r = await p.goto(url, { waitUntil: "load" });
      await p.waitForLoadState("networkidle").catch(() => undefined);
      if (r && r.status() >= 400) { bad.push(`${who} ${url} ${r.status()}`); continue; }
      await expect(p.locator("h1").filter({ visible: true }).first()).toBeVisible();
      if (await p.getByText(/Something went wrong|Application error/i).count()) bad.push(`${who} ${url} error page`);
      const wide = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (wide > 2) bad.push(`${who} ${url} is ${wide}px too wide on a phone`);
      await shot(p, `phone-${who}-${url.replace(/[0-9a-f-]{36}/g, "id").replace(/\W+/g, "_")}`);
    }
  }));
  expect(bad, bad.join("\n")).toEqual([]);
});

test("the scheduled call reminds the member and the Team Lead of the 2 pm update (every 15 minutes)", async () => {
  test.setTimeout(19 * 60_000);
  const told = async (who: string, type: string) => (await q(`SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.organization_id = $1 AND n.type = $3 AND u.email = $2`, [org, mail(who), type])).length;
  await expect.poll(() => told("ravi", "daily_plan.progress"), { timeout: 18 * 60_000, intervals: [10_000] }).toBe(1);
  await expect.poll(() => told("lena", "daily_plan.progress_team"), { timeout: 60_000 }).toBe(1);
  const owners = await q<{ title: string }>(`SELECT n.title FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.organization_id = $1 AND n.type = 'debtor.promise_missed' AND u.email = $2`, [org, owner.email]);
  console.log("promise missed notices:", owners.map((o) => o.title)); // only sent between 9 am and 6 pm
});
