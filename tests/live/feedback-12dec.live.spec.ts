import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient, seedTeam, workedDay } from "../e2e/rules-db";

// Live check of the 12 Dec 2026 round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`):
//   search:        suggestions while typing (part of a name, words in any order), choosing one searches;
//   birthdays:     colleagues see birthdays of the coming week, never their own; wishes on the day;
//   to-do:         a compliance ticked WITHOUT a first task date creates its task, which joins the maker's
//                  to-do list by itself with yesterday's unfinished line;
//   notifications: the Exception reports tab with the team's figures.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec12 Firm ${run}`, email: `dec12-${run}@e2e.invalid`, password: "Dec12-Pass-12345" };
const mail = (k: string) => `dec12-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec12";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
/** The last working day before today (Sunday skipped). */
const lastWorking = () => (new Date(`${ist(-1)}T00:00:00Z`).getUTCDay() === 0 ? ist(-2) : ist(-1));
const CLIENT = `Kushal Enterprises ${run}`;

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
let clientId = "";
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

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, Team Lead with two staff (birthdays today and in 2 days), a client with GSTR-3B ticked without a date", async ({ browser }) => {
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
    // Birthdays: Ravi today, Sita in two days (years differ from this one).
    await pool.query(`UPDATE employees SET date_of_birth = $2::date WHERE id = $1`, [ids.ravi, `1994-${ist(0).slice(5)}`]);
    await pool.query(`UPDATE employees SET date_of_birth = $2::date WHERE id = $1`, [ids.sita, `1996-${ist(2).slice(5)}`]);
    clientId = await seedClient(org, CLIENT);
    await pool.query(
      `INSERT INTO team_allocations (id, organization_id, client_id, employee_id, seniority_level, start_date, status, frequency, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'JUNIOR', '2026-04-01', 'ACTIVE', 'DAILY', now(), now()), (gen_random_uuid(), $1, $2, $4, 'MID_LEVEL', '2026-04-01', 'ACTIVE', 'DAILY', now(), now())`,
      [org, clientId, ids.sita, ids.lead]);
    // GSTR-3B ticked for the client, no first task date (12 Dec 2026: the rule alone creates the task).
    await pool.query(`INSERT INTO client_compliances (id, client_id, compliance_item_id, created_at) SELECT gen_random_uuid(), $1, id, now() FROM compliance_items WHERE code = 'GSTR3B' AND organization_id IS NULL`, [clientId]);
    // Sita worked on the last working day, left a line pending and filed no EOD; she is at work today.
    await workedDay(org, ids.sita, lastWorking(), "09:30", "18:30", { eod: false });
    const plan = (await pool.query(`INSERT INTO daily_plans (id, organization_id, employee_id, plan_date, plan_submitted_at, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3::date, now(), now(), now()) RETURNING id`, [org, ids.sita, lastWorking()])).rows[0].id;
    await pool.query(`INSERT INTO daily_plan_items (id, plan_id, task, origin, sort_order, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'Bank reconciliation for Kushal', 'PLANNED', 0, now(), now())`, [plan]);
    await pool.query(
      `INSERT INTO attendance_records (id, organization_id, employee_id, attendance_date, time_in, status, work_location, time_in_latitude, time_in_longitude, scheduled_start, scheduled_end, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3::date, now() - interval '1 hour', 'PRESENT', 'OFFICE', 28.6304, 77.1425, '09:30', '18:30', now(), now())`, [org, ids.sita, ist(0)]);
  } else {
    for (const k of ["lead", "sita", "ravi"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
    clientId = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, CLIENT])).rows[0].id;
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password);
  pages.ravi = await signedIn(browser, "ravi", mail("ravi"), owner.password);
});

test("1 · search boxes suggest while typing: part of a name, words in any order; choosing one searches", async () => {
  const page = pages.owner;
  await page.goto("/app/clients");
  // Administrators get the birthday pop-up of the day (Ravi): it takes the focus, so close it first.
  const popup = page.getByTestId("birthday-popup");
  await popup.waitFor({ timeout: 5_000 }).then(() => popup.getByRole("button", { name: "Close" }).last().click(), () => undefined);
  const box = page.getByRole("combobox", { name: "Search clients" });
  await box.pressSequentially("kushal ent", { delay: 40 });
  const option = page.getByRole("option", { name: new RegExp(CLIENT) });
  await expect(option).toBeVisible({ timeout: 15_000 });
  await shot(page, "01-client-suggestions");
  await option.click();
  await page.waitForURL(/q=/);
  await expect(page.getByRole("link", { name: CLIENT }).first()).toBeVisible();

  await page.goto("/app/employees");
  const people = page.getByRole("combobox", { name: "Search employees" });
  await people.pressSequentially("staff sit", { delay: 40 });
  await expect(page.getByRole("option", { name: /Sita Staff/ })).toBeVisible({ timeout: 15_000 });
  // Enter without choosing: the full name in another order still finds the person.
  await people.press("Escape");
  await people.press("Enter");
  await page.waitForURL(/q=staff/);
  await expect(page.locator("table").getByText("Sita Staff")).toBeVisible();
  await expect(page.locator("table").getByText("Ravi Staff")).toHaveCount(0);
  await shot(page, "02-employee-search");
});

test("2 · birthdays of the week: everyone sees them except the person; wishes on the day", async () => {
  const lead = pages.lead;
  await lead.goto("/app");
  const card = lead.getByTestId("birthday-card");
  await expect(card).toBeVisible();
  await expect(card.getByText("Ravi Staff")).toBeVisible();
  await expect(card.getByText("Sita Staff")).toBeVisible();
  await expect(card.getByText("Today", { exact: true })).toBeVisible();
  await expect(card.getByText("In 2 days", { exact: true })).toBeVisible();
  await shot(lead, "03-birthdays-lead");
  // A re-run finds Ravi already wished today (kept across page loads).
  const send = card.getByRole("button", { name: "Send wishes to Ravi Staff" });
  if (await send.isVisible()) await send.click();
  await expect(card.getByText("Wished")).toBeVisible({ timeout: 20_000 });

  await pages.sita.goto("/app");
  const sitaCard = pages.sita.getByTestId("birthday-card");
  await expect(sitaCard.getByText("Ravi Staff")).toBeVisible();
  await expect(sitaCard.getByText("Sita Staff")).toHaveCount(0);

  await pages.ravi.goto("/app");
  const raviCard = pages.ravi.getByTestId("birthday-card");
  await expect(raviCard.getByText("Sita Staff")).toBeVisible();
  await expect(raviCard.getByText("Ravi Staff")).toHaveCount(0);
  await pages.ravi.goto("/app/notifications");
  await expect(pages.ravi.getByText(/Happy birthday, Ravi/).first()).toBeVisible();
  await expect(pages.ravi.getByText(/Warm wishes from Kiran Lead/).first()).toBeVisible();
});

test("3 · a compliance without a first task date creates its task; it joins the maker's to-do list with yesterday's pending line", async () => {
  // Page loads run the automatic tasks (at most once a minute per firm): wait for the GSTR-3B task.
  let row: { title: string; maker: string } | undefined;
  for (let i = 0; i < 12 && !row; i++) {
    await pages.owner.goto("/app/admin");
    row = (await pool.query(`SELECT t.title, t.maker_employee_id maker FROM compliance_entries e JOIN tasks t ON t.id = e.task_id WHERE e.client_id = $1`, [clientId])).rows[0];
    if (!row) await pages.owner.waitForTimeout(10_000);
  }
  expect(row, "GSTR-3B task created without a date").toBeTruthy();
  expect(row!.maker).toBe(ids.sita);
  expect(row!.title).toMatch(/GSTR-3B/);
  const notes = (await pool.query(`SELECT n.title FROM notifications n JOIN organization_memberships m ON m.user_id = n.user_id WHERE m.employee_id = $1 AND n.type = 'task.assigned'`, [ids.sita])).rows;
  expect(notes.length).toBe(1);

  const page = pages.sita;
  await page.goto("/app");
  await expect(page.getByText("My to-do today")).toBeVisible();
  await page.goto("/app/timesheet?tab=plan");
  const todo = page.locator("section").filter({ has: page.getByRole("heading", { name: "To-do list" }) });
  await expect(todo.getByText(row!.title).first()).toBeVisible();
  await expect(todo.getByText("Bank reconciliation for Kushal")).toBeVisible();
  await shot(page, "04-todo-filled");
  // Opening the page again adds nothing twice.
  await page.reload();
  const lines = (await pool.query(`SELECT i.task FROM daily_plan_items i JOIN daily_plans p ON p.id = i.plan_id WHERE p.employee_id = $1 AND p.plan_date = $2::date`, [ids.sita, ist(0)])).rows.map((r) => r.task);
  expect(lines.length).toBe(new Set(lines).size);
});

test("4 · notifications have an Exception reports tab; the Team Lead sees the team's figures", async () => {
  const page = pages.lead;
  await page.goto("/app/notifications?tab=exceptions");
  await expect(page.getByRole("link", { name: /Exception reports/ }).first()).toBeVisible();
  const eod = page.getByText("EOD reports · last 7 days");
  await expect(eod).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Exception reports" })).toBeVisible();
  await shot(page, "05-exception-tab");
  await pages.sita.goto("/app/notifications?tab=exceptions");
  await expect(pages.sita.getByText("Notices about your own morning plan")).toBeVisible();
});
