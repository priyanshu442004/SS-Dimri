import { existsSync, mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, missedEodDay, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 18 Dec 2026 round (tracker S.No. 189-205 and the client's Trackers video) in a throw-away
// @e2e.invalid firm (remove it afterwards with `npm run test:e2e:cleanup`).
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec18 Firm ${run}`, email: `dec18-${run}@e2e.invalid`, password: "Dec18-Pass-12345" };
const mail = (k: string) => `dec18-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec18";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const OTHER = `Meera Stores ${run}`;
const CLIENT = `Kushal Traders ${run}`;

test.describe.configure({ timeout: 110_000 });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
let clientId = "";
const REVIEW = { ok: "Bank reconciliation Nov", back: "Ledger scrutiny Nov" };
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

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

// Runs again after a failure (new worker) and finds the same firm: start with LIVE_RUN=<id>.
test.use({ actionTimeout: 20_000 });
test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  mkdirSync(SHOTS, { recursive: true });
  const existing = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0];
  if (existing) org = existing.organization_id;
  else {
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
    clientId = await seedClient(org, CLIENT);
    await seedClient(org, OTHER);
    await pool.query(
      `INSERT INTO team_allocations (id, organization_id, client_id, employee_id, seniority_level, start_date, status, frequency, created_at, updated_at)
       SELECT gen_random_uuid(), $1, $2, e.id, e.lvl::"SeniorityLevel", '2026-04-01', 'ACTIVE', 'DAILY', now(), now() FROM (VALUES ($3::uuid, 'JUNIOR'), ($4::uuid, 'MID_LEVEL'), ($5::uuid, 'JUNIOR')) e(id, lvl)`,
      [org, clientId, ids.sita, ids.lead, ids.ravi]);
    // A task Sita sent to the Team Lead, twice: one to approve, one to send back.
    for (const t of [REVIEW.ok, REVIEW.back]) {
      const id = (await pool.query(
        `INSERT INTO tasks (id, organization_id, client_id, title, status, maker_employee_id, checker_employee_id, due_at, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, 'PENDING_REVIEW', $4, $5, now() + interval '5 days', now(), now()) RETURNING id`, [org, clientId, t, ids.sita, ids.lead])).rows[0].id;
      await pool.query(`INSERT INTO task_assignments (id, task_id, employee_id, assigned_at) VALUES (gen_random_uuid(), $1, $2, now())`, [id, ids.sita]);
    }
    const bill = (await pool.query(
      `INSERT INTO utility_bills (id, organization_id, name, frequency, due_day, next_due_date, lead_days, usual_amount, maker_id, checker_id, owner_id, is_active, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'Electricity office', 'MONTHLY', 15, $2::date, 2, 1500, $3, $4, $4, true, now(), now()) RETURNING id`, [org, ist(25), ids.sita, ids.lead])).rows[0].id;
    await pool.query(
      `INSERT INTO utility_bill_payments (id, organization_id, bill_id, due_date, paid_on, amount, reference, created_at) VALUES (gen_random_uuid(), $1, $2, $3::date, $3::date, 1500, 'UPI 123', now())`, [org, bill, ist(-2)]);
    // Sita forgot an EOD report (a fine); she and Ravi are at work today.
    await missedEodDay(org, ids.sita);
    for (const k of ["sita", "ravi"]) await pool.query(
      `INSERT INTO attendance_records (id, organization_id, employee_id, attendance_date, time_in, status, work_location, time_in_latitude, time_in_longitude, scheduled_start, scheduled_end, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3::date, now() - interval '1 hour', 'PRESENT', 'OFFICE', 28.6304, 77.1425, '09:30', '18:30', now(), now())`, [org, ids[k], ist(0)]);
  } else {
    for (const k of ["lead", "sita", "ravi"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
    clientId = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, CLIENT])).rows[0].id;
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password);
  pages.ravi = await signedIn(browser, "ravi", mail("ravi"), owner.password);
});

const admin = async (path: string) => {
  await pages.owner.goto(path);
  const popup = pages.owner.getByTestId("birthday-popup");
  if (await popup.isVisible().catch(() => false)) await popup.getByRole("button", { name: "Close" }).last().click();
  return pages.owner;
};
/** Choose a person in a search-select. */
async function pick(page: Page, label: string, text: string) {
  const box = page.getByRole("combobox", { name: label }).first();
  await box.fill(text);
  await page.getByRole("option", { name: new RegExp(text) }).first().click();
}

const stage = async (client: string) => (await pool.query(`SELECT max(stage_no)::int n FROM tasks WHERE client_id = $1 AND title LIKE '%GSTR-1%'`, [client])).rows[0].n as number;

test("video · Trackers: choose a return, mark it Yes for a client, create its task, tick a step, mark No", async () => {
  const page = await admin("/app/trackers?tab=gst&reg=steps"); // the registers open first since 25 Dec 2026
  const item = page.getByRole("combobox", { name: "Return / compliance" });
  await expect(item).toBeVisible();
  const gstr1 = await item.locator("option", { hasText: /^GSTR-1\b/ }).first().getAttribute("value");
  await item.selectOption(gstr1!);
  await page.waitForURL(/item=/);
  await page.getByRole("tab", { name: /Applicable to which clients/ }).click();
  await page.waitForURL(/view=apply/);
  await expect(page.getByRole("button", { name: "Yes — applicable" })).toBeVisible();
  await expect(page.getByRole("link", { name: CLIENT })).toBeVisible();
  await expect(page.getByRole("link", { name: OTHER })).toBeVisible();
  for (const c of [CLIENT, OTHER]) {
    const row = page.getByRole("row", { name: new RegExp(c) });
    if (await row.getByRole("button", { name: "Mark Yes" }).isVisible()) await row.getByRole("button", { name: "Mark Yes" }).click();
    await expect(row.getByRole("button", { name: "Mark No" })).toBeVisible({ timeout: 20_000 });
  }
  await shot(page, "01-applicable");
  await page.getByRole("tab", { name: /^Status of/ }).click();
  await page.waitForURL((u) => !u.search.includes("view=apply"));
  await expect(page.getByRole("columnheader", { name: "Filed on / ARN" }).first()).toBeVisible();
  const mine = page.getByRole("row", { name: new RegExp(CLIENT) }).first();
  await expect(mine).toBeVisible();
  await shot(page, "02-status");
  const made = async () => (await pool.query(`SELECT count(*)::int n FROM tasks WHERE client_id = $1 AND title LIKE '%GSTR-1%'`, [clientId])).rows[0].n as number;
  if (!(await made())) { await mine.getByRole("button", { name: "Create task" }).click(); await expect.poll(made, { timeout: 30_000 }).toBe(1); }
  // The row with its task (it moves to its due date's place in the list).
  const task = page.getByRole("row", { name: new RegExp(CLIENT) }).filter({ has: page.getByRole("button", { name: /^(Mark step 1 done|Step 1 )/ }) }).first();
  if (await stage(clientId) === 0) await task.getByRole("button", { name: /^Mark step 1 done/ }).click();
  await expect(task.getByRole("button", { name: /^Step 1 .*done/ })).toBeVisible({ timeout: 20_000 });
  expect((await pool.query(`SELECT max(stage_no)::int n FROM tasks WHERE client_id = $1 AND title LIKE '%GSTR-1%'`, [clientId])).rows[0].n).toBe(1);
  await shot(page, "03-step-ticked");
  // No again for the second client: it leaves the client's compliances.
  await page.getByRole("tab", { name: /Applicable to which clients/ }).click();
  await page.waitForURL(/view=apply/);
  await expect(page.getByRole("button", { name: "Yes — applicable" })).toBeVisible();
  const other = page.getByRole("row", { name: new RegExp(OTHER) });
  await other.getByRole("button", { name: "Mark No" }).click();
  await expect(other.getByRole("button", { name: "Mark Yes" })).toBeVisible({ timeout: 20_000 });
  const dl = await page.request.get(`/app/trackers/export?tab=gst&item=${gstr1}`);
  expect(dl.status()).toBe(200);
});

test("189 · a new asset is allocated to a person while adding it; the register shows to whom and since when", async () => {
  const page = await admin("/app/assets");
  if (!(await pool.query(`SELECT 1 FROM office_assets WHERE organization_id = $1 AND code = $2`, [org, `LAP-${run}`])).rowCount) {
    await page.getByRole("textbox", { name: /Asset code/ }).fill(`LAP-${run}`);
    await page.locator('form select[name="category"]').last().selectOption({ index: 1 });
    await page.getByRole("textbox", { name: /Description/ }).fill("Dell Latitude");
    await pick(page, "Allocated to", "Ravi");
    await shot(page, "04a-asset-form");
    await page.getByRole("button", { name: "Add asset" }).click();
  }
  await expect.poll(async () => (await pool.query(`SELECT count(*)::int n FROM office_assets WHERE organization_id = $1 AND code = $2`, [org, `LAP-${run}`])).rows[0].n, { timeout: 20_000 }).toBe(1);
  await page.goto("/app/assets");
  const row = page.getByRole("row", { name: new RegExp(`LAP-${run}`) });
  await expect(row).toContainText("Ravi Staff", { timeout: 20_000 });
  await shot(page, "04-assets");
});

test("190 · resignation: staff apply, the administrator accepts, the letter downloads", async () => {
  const s = pages.ravi;
  await s.goto("/app/resignation");
  const apply = s.getByRole("button", { name: "Apply for resignation" });
  if (await apply.isVisible().catch(() => false)) {
    await s.getByLabel("Last working day (asked for)").fill(ist(30));
    await s.getByLabel("Reason").fill("Higher studies");
    await apply.click();
  }
  await expect(s.getByText("Resigned on").first()).toBeVisible({ timeout: 20_000 });
  const inbox = await admin("/app/notifications?tab=requests");
  await shot(inbox, "05-requests");
  const page = await admin("/app/resignation");
  const accept = page.getByRole("button", { name: "Accept", exact: true });
  if (await accept.isVisible().catch(() => false)) await accept.click();
  await expect(page.getByRole("link", { name: "Download letter (PDF)" })).toBeVisible({ timeout: 20_000 });
  await shot(page, "06-resignation");
  await s.goto("/app/resignation");
  const link = await s.getByRole("link", { name: /letter \(PDF\)/ }).getAttribute("href");
  const pdf = await s.request.get(link!);
  expect(pdf.headers()["content-type"]).toContain("pdf");
  // A colleague cannot open it.
  expect((await pages.sita.request.get(link!, { maxRedirects: 0 })).headers()["content-type"] ?? "").not.toContain("pdf");
});

test("191 · an advance may come off last month's salary until that salary is paid", async () => {
  const page = await admin("/app/payroll?tab=advances");
  await expect(page.getByText(/Last month's salary can be chosen until it is paid/)).toBeVisible();
  const before = new Date(`${ist(0)}T00:00:00Z`); before.setUTCDate(0);
  const prev = before.toISOString().slice(0, 7), month = ist(0).slice(0, 7);
  const n = async () => (await pool.query(`SELECT count(*)::int n FROM employee_advances WHERE employee_id = $1`, [ids.sita])).rows[0].n as number;
  const record = async (given: string) => {
    await page.goto("/app/payroll?tab=advances");
    await pick(page, "Team member", "Sita");
    await page.getByLabel("Given on").fill(given);
    await page.getByLabel("Advance amount (₹)").fill("3000");
    await page.getByLabel("Deduct every month (₹)").fill("1000");
    await page.getByLabel("Deduct in salary of (first month)").fill(prev);
    await page.getByRole("button", { name: "Record advance" }).click();
  };
  const had = await n();
  // Given on the 2nd, before last month's salary was paid on the 10th: allowed.
  await record(`${month}-02`);
  await expect.poll(n, { timeout: 20_000 }).toBe(had + 1);
  await shot(page, "07-advance");
  // Given after that pay day: refused, with the reason.
  if (Number(ist(0).slice(8)) > 10) {
    await record(ist(0));
    await expect(page.getByText(/last month's salary was released on the 10th/).first()).toBeVisible();
    expect(await n()).toBe(had + 1);
  }
});

test("192, 193 · the manager shows in the employees list and team plans; the Day report is gone from the menu", async () => {
  const page = await admin("/app/employees");
  await expect(page.getByRole("row", { name: /Sita Staff/ })).toContainText("Kiran Lead");
  await expect(page.getByRole("columnheader", { name: "Team Lead / Manager" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Day reports?$/ })).toHaveCount(0);
  await page.goto("/app/day-reports");
  await expect(page.locator("#main")).toBeVisible();
  await page.goto("/app/timesheet?tab=team-plans");
  await expect(page.locator("#main")).toContainText("Kiran Lead");
  await shot(page, "08-team-plans");
});

test("194 · attendance shows the street address, not only the map point", async () => {
  // Opening the page looks the missing addresses up in the background.
  let a: string | null = null;
  for (let i = 0; i < 8 && !a; i++) {
    await admin("/app/attendance?tab=team");
    await pages.owner.waitForTimeout(5000);
    a = (await pool.query(`SELECT time_in_address a FROM attendance_records WHERE employee_id = $1 AND attendance_date = $2::date`, [ids.sita, ist(0)])).rows[0].a;
  }
  expect(a, "address filled").toBeTruthy();
  await pages.sita.goto("/app/attendance");
  await expect(pages.sita.getByText(a!).first()).toBeAttached();
  await shot(pages.sita, "09-address");
});

test("195, 199, 200 · one exception report; its tiles filter; the Fines tile opens the penalties with who, when, why", async () => {
  const lead = pages.lead;
  await lead.goto("/app/notifications?tab=exceptions");
  const report = lead.getByRole("region", { name: "Exception report" });
  await expect(report.getByText("Sita Staff").first()).toBeVisible();
  await shot(lead, "10-exceptions");
  await report.getByRole("link", { name: /Not filed(?! yet)/ }).first().click();
  await lead.waitForURL(/kind=MISSED/);
  await expect(report.getByText("Sita Staff").first()).toBeVisible();
  await report.getByRole("link", { name: /Fines/ }).click();
  await lead.waitForURL(/\/app\/penalties/);
  await expect(lead.getByRole("row", { name: /Sita Staff/ }).first()).toBeVisible();
  await expect(lead.getByText(/Every penalty \(\d+\)/)).toBeVisible();
  await shot(lead, "11-penalties");
  const owner = await admin("/app/penalties");
  await expect(owner.getByRole("row", { name: /Sita Staff/ }).first()).toBeVisible();
  expect((await owner.request.get("/app/penalties/export")).status()).toBe(200);
  expect((await owner.request.get("/app/exceptions/export?tab=all")).status()).toBe(200);
  // Staff see only their own.
  await pages.ravi.goto("/app/penalties");
  await expect(pages.ravi.locator("#main").getByText("Sita Staff")).toHaveCount(0);
});

test("196 · a client's compliance joins the morning plan of everyone on its team; one finishing it finishes it for all", async () => {
  const t = (await pool.query(`SELECT id, title FROM tasks WHERE client_id = $1 AND title LIKE '%GSTR-1%' ORDER BY created_at LIMIT 1`, [clientId])).rows[0];
  await pool.query(`UPDATE tasks SET start_at = now() - interval '1 hour' WHERE id = $1`, [t.id]);
  for (const k of ["sita", "ravi", "lead"]) {
    await pages[k].goto("/app/timesheet?tab=plan");
    await expect(pages[k].getByText(t.title).first(), k).toBeVisible();
  }
  const stages = (await pool.query(`SELECT stage_no FROM tasks WHERE id = $1`, [t.id])).rows[0].stage_no;
  expect(stages).toBe(1);
  // Ravi, not the maker, can open the shared task and sends nothing wrong: the page answers.
  await pages.ravi.goto(`/app/tasks/${t.id}`);
  await expect(pages.ravi.getByRole("heading", { name: t.title }).first()).toBeVisible();
  // Finished from the task page by the maker: the line is Done for all three.
  await pages.sita.goto(`/app/tasks/${t.id}`);
  await expect(pages.sita.getByRole("heading", { name: t.title }).first()).toBeVisible(); // the page, not its loading picture
  const start = pages.sita.getByRole("button", { name: /^Start/ });
  if (await start.first().isVisible().catch(() => false)) { await start.first().click(); await pages.sita.waitForTimeout(4000); }
  await shot(pages.sita, "12-task");
  await pages.sita.getByRole("button", { name: /(Submit|Send) for review/ }).first().click();
  await expect.poll(async () => (await pool.query(`SELECT status FROM tasks WHERE id = $1`, [t.id])).rows[0].status, { timeout: 20_000 }).toMatch(/PENDING_REVIEW|COMPLETED/);
  const lines = (await pool.query(`SELECT i.status FROM daily_plan_items i JOIN daily_plans p ON p.id = i.plan_id WHERE i.task_id = $1 AND p.plan_date = $2::date`, [t.id, ist(0)])).rows;
  expect(lines.length).toBe(3);
  expect(lines.every((l) => l.status === "DONE")).toBe(true);
  await pages.ravi.goto("/app/timesheet?tab=plan");
  await shot(pages.ravi, "13-plan-shared-done");
});

test("197 · EOD 'Pending with: Client' and a task waiting for the client fill the client pending report", async () => {
  const plan = (await pool.query(`SELECT id FROM daily_plans WHERE employee_id = $1 AND plan_date = $2::date`, [ids.sita, ist(0)])).rows[0].id;
  const item = "Bank statement awaited";
  if (!(await pool.query(`SELECT 1 FROM daily_plan_items WHERE plan_id = $1 AND task = $2`, [plan, item])).rowCount)
    await pool.query(`INSERT INTO daily_plan_items (id, plan_id, client_id, client_name, task, origin, sort_order, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'PLANNED', 0, now(), now())`, [plan, clientId, CLIENT, item]);
  await pool.query(`UPDATE daily_plans SET plan_submitted_at = COALESCE(plan_submitted_at, now() - interval '30 minutes') WHERE id = $1`, [plan]);
  const s = pages.sita;
  await s.goto("/app/timesheet?tab=plan");
  await shot(s, "14-eod");
  const filed = (await pool.query(`SELECT eod_submitted_at e FROM daily_plans WHERE id = $1`, [plan])).rows[0].e;
  if (!filed) {
    const li = s.locator("li").filter({ has: s.locator(`input[value="${item}"]`) }).last();
    await li.getByText("Pending", { exact: true }).first().click();
    await li.getByRole("combobox", { name: /^Reason/ }).selectOption("Data awaited from client"); // from the list since 26 Dec 2026
    await li.getByLabel(/^Note, /).fill("November statement");
    const others = s.locator("li").filter({ has: s.locator("fieldset") });
    for (let i = 0; i < await others.count(); i++) {
      const o = others.nth(i);
      if (!(await o.locator('input[type="radio"]:checked').count())) await o.getByText("Done", { exact: true }).first().click();
    }
    await s.getByRole("button", { name: /EOD/ }).last().click();
    await expect.poll(async () => (await pool.query(`SELECT pending_with w FROM daily_plan_items WHERE plan_id = $1 AND task = $2`, [plan, item])).rows[0].w, { timeout: 20_000 }).toBe("CLIENT");
  }
  const page = await admin("/app/timesheet?tab=report");
  await expect(page.getByText(new RegExp(`${CLIENT} \\(\\d+\\)`, "i")).last()).toBeVisible();
  await expect(page.getByText(/Bank statement awaited/).first()).toBeVisible();
  await shot(page, "15-client-pending");
  await page.getByRole("link", { name: "Letter to the client" }).first().click();
  await expect(page.getByText("PENDING INFORMATION / DOCUMENTS LIST")).toBeVisible();
});

test("201 · the checker approves or sends back on the row itself", async () => {
  const page = pages.lead;
  await page.goto("/app/tasks?scope=review&state=all");
  await shot(page, "16-review");
  const ok = page.getByRole("button", { name: new RegExp(`^Approve.*${REVIEW.ok}`) });
  if (await ok.first().isVisible().catch(() => false)) await ok.first().click();
  const st = async (t: string) => (await pool.query(`SELECT status FROM tasks WHERE organization_id = $1 AND title = $2`, [org, t])).rows[0].status;
  await expect.poll(() => st(REVIEW.ok), { timeout: 20_000 }).toBe("COMPLETED");
  const back = page.getByRole("button", { name: `Send back: ${REVIEW.back}` });
  if (await back.first().isVisible().catch(() => false)) {
    await back.first().click();
    await page.getByLabel("What needs to change?").fill("Check the suspense ledger");
    await page.getByRole("button", { name: "Send back", exact: true }).click();
  }
  await expect.poll(() => st(REVIEW.back), { timeout: 20_000 }).not.toBe("PENDING_REVIEW");
});

test("202 · a bill payment is verified on its row", async () => {
  const page = pages.lead;
  await page.goto("/app/trackers?tab=utility&sub=payments");
  await shot(page, "17-payments");
  const v = page.getByRole("button", { name: "Verify" }).first();
  if (await v.isVisible().catch(() => false)) await v.click();
  await expect.poll(async () => !!(await pool.query(`SELECT verified_at v FROM utility_bill_payments WHERE organization_id = $1`, [org])).rows[0].v, { timeout: 20_000 }).toBe(true);
});

test("200, 203, 204 · dashboard tiles are clickable; Back returns to the previous page with its filters", async () => {
  const page = await admin("/app/admin");
  await shot(page, "18-dashboard");
  await page.goto("/app/employees?q=sita");
  await page.getByRole("row", { name: /Sita Staff/ }).getByRole("link", { name: "Sita Staff" }).click();
  await page.waitForURL(/\/app\/employees\/[0-9a-f-]+/);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.waitForURL(/\/app\/employees\?q=sita/);
  // Straight to a page (no history): Back goes to the page above, never nowhere.
  for (const path of ["/app/trackers", "/app/penalties", "/app/trackers?tab=utility", "/app/attendance", "/app/payroll", "/app/reports/clients", "/app/exceptions", "/app/settings"]) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: "Back", exact: true }), path).toHaveCount(1);
  }
});

test("every main page opens for the owner, lead and staff without an error", async () => {
  test.setTimeout(240_000);
  await Promise.all(["owner", "lead", "sita"].map(async (who) => {
    const page = pages[who];
    await page.goto("/app");
    await page.waitForLoadState("networkidle");
    const links = await page.locator('nav a[href^="/app"]').evaluateAll((a) => [...new Set(a.map((x) => x.getAttribute("href")!))]);
    expect(links.length, who).toBeGreaterThan(5);
    for (const l of links) {
      const r = await page.goto(l);
      expect(r!.status(), `${who} ${l}`).toBeLessThan(400);
      if (l === "/app") await page.waitForURL(/\/app\/.+/); // forwards each person to their own home page
      await expect(page.getByText(/Something went wrong|Application error/), `${who} ${l}`).toHaveCount(0);
    }
  }));
});
