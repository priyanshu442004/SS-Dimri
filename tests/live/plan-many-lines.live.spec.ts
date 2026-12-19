import { existsSync, mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedTeam, workedDay } from "../e2e/rules-db";

// Live check (client, 19 Dec 2026): a day may hold any number of lines — plan draft, plan sent, the Team Lead's
// edit, EOD draft, EOD filed, and an earlier day filed late. In a throw-away @e2e.invalid firm (remove it
// afterwards with `npm run test:e2e:cleanup`; LIVE_RUN=<id> re-uses the firm).
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Lines Firm ${run}`, email: `lines-${run}@e2e.invalid`, password: "Lines-Pass-12345" };
const mail = (k: string) => `lines-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/lines";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const today = ist();
const before = ist(-1);
const GROUPS = ["GST return A", "TDS return B", "ROC filing C"];
const EACH = 400;
const TYPED = 350;

loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const problems: string[] = [];
const ids: Record<string, string> = {};
let sita: Page, ravi: Page, lead: Page;

async function signedIn(browser: Browser, who: string) {
  const state = `test-results/auth/${run}-${who}.json`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(existsSync(state) ? { storageState: state } : {}) });
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  await page.goto("/app");
  if (!page.url().includes("/login")) return page;
  await page.getByLabel("Login ID or email").fill(mail(who));
  await page.locator("#password").fill(owner.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 });
  await context.storageState({ path: state });
  return page;
}
type Row = { total: number; done: number; pending: number; carried: number; none: number; tasks: number; orders: number };
const rows = async (who: string, iso: string) => (await pool.query<Row>(
  `SELECT count(*)::int total, count(*) FILTER (WHERE i.status = 'DONE')::int done, count(*) FILTER (WHERE i.status = 'PENDING')::int pending,
          count(*) FILTER (WHERE i.status = 'CARRIED_FORWARD')::int carried, count(*) FILTER (WHERE i.status IS NULL)::int none,
          count(i.task_id)::int tasks, count(DISTINCT i.sort_order)::int orders
     FROM daily_plan_items i JOIN daily_plans p ON p.id = i.plan_id WHERE p.employee_id = $1 AND p.plan_date = $2::date`, [ids[who], iso])).rows[0];
const plan = async (who: string, iso: string) => (await pool.query(`SELECT * FROM daily_plans WHERE employee_id = $1 AND plan_date = $2::date`, [ids[who], iso])).rows[0];
/** Presses a button and reports how long the answer took; the old limit's message must never show. */
async function press(page: Page, form: ReturnType<Page["locator"]>, button: string, answer: RegExp) {
  const t = Date.now();
  await form.getByRole("button", { name: button, exact: true }).click();
  const limit = page.getByText(/lines a day/);
  await expect(page.getByText(answer).or(limit).first()).toBeVisible({ timeout: 60_000 });
  await expect(limit).toHaveCount(0);
  console.log(`${button}: ${((Date.now() - t) / 1000).toFixed(1)} s`);
}
const formWith = (page: Page, button: string) => page.locator("form").filter({ has: page.getByRole("button", { name: button, exact: true }) });
const group = (form: ReturnType<Page["locator"]>, task: string) => form.getByRole("radiogroup", { name: `Status of ${task}`, exact: true });

test.describe.configure({ timeout: 170_000 });
test.use({ actionTimeout: 30_000 });
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const find = async () => (await pool.query(`SELECT m.organization_id org FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0]?.org as string | undefined;
  let org = await find();
  if (!org) {
    const page = await (await browser.newContext()).newPage();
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
    org = (await find())!;
    await pool.query(`UPDATE organizations SET licensed_user_limit = 10 WHERE id = $1`, [org]);
    const made = (await seedTeam(owner.email, [
      { key: "lead", name: "Kiran Lead", email: mail("lead"), role: "MANAGER", salary: 45000 },
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", reportsTo: "lead", salary: 30000 },
      { key: "ravi", name: "Ravi Staff", email: mail("ravi"), role: "STAFF", reportsTo: "lead", salary: 30000 },
    ])).ids;
    await workedDay(org, made.sita, today, "09:30", null, { eod: false });
    await workedDay(org, made.ravi, today, "09:30", null, { eod: false });
    await workedDay(org, made.ravi, before, "09:30", "18:30", { eod: false });
    const day = async (who: string, iso: string) => (await pool.query(`INSERT INTO daily_plans (id, organization_id, employee_id, plan_date, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3::date, now(), now()) RETURNING id`, [org, made[who], iso])).rows[0].id;
    // Sita: 3 pieces of work for 400 clients each, joined to her plan by themselves.
    const p = await day("sita", today);
    for (const [g, title] of GROUPS.entries()) await pool.query(
      `WITH t AS (INSERT INTO tasks (id, organization_id, title, status, maker_employee_id, due_at, created_at, updated_at)
         SELECT gen_random_uuid(), $1, $2, 'ASSIGNED', $3, now(), now(), now() FROM generate_series(1, $4::int) RETURNING id)
       INSERT INTO daily_plan_items (id, plan_id, task_id, client_name, task, expected_by, priority, sort_order, created_at, updated_at)
         SELECT gen_random_uuid(), $5, id, 'Client ' || row_number() OVER (), $2, $6::date, 'HIGH', $7::int + row_number() OVER (), now(), now() FROM t`,
      [org, title, made.sita, EACH, p, today, g * EACH]);
    // Ravi: yesterday's report not filed, 350 lines typed by hand, every second one not done.
    await pool.query(
      `INSERT INTO daily_plan_items (id, plan_id, client_name, task, expected_by, priority, sort_order, status, reason, created_at, updated_at)
       SELECT gen_random_uuid(), $1, 'Client ' || n, 'Typed work ' || n, $2::date, 'MEDIUM', n, (CASE WHEN n % 2 = 0 THEN 'PENDING' ELSE 'DONE' END)::"PlanItemStatus", CASE WHEN n % 2 = 0 THEN 'Waiting for papers' END, now(), now() FROM generate_series(1, $3::int) n`,
      [await day("ravi", before), before, TYPED]);
  }
  for (const k of ["lead", "sita", "ravi"]) ids[k] = (await pool.query(`SELECT id FROM employees WHERE email = $1`, [mail(k)])).rows[0].id;
  [sita, ravi, lead] = await Promise.all(["sita", "ravi", "lead"].map((k) => signedIn(browser, k)));
});
test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

// Two people at the same time: each works on their own plan, as on a real evening.
test("1,200 lines: plan, Team Lead, EOD draft and filing · an earlier day with 350 typed lines", async () => {
  const all = GROUPS.length * EACH;
  const sitaDay = async () => {
    await sita.goto("/app/timesheet?tab=plan");
    const planForm = formWith(sita, "Send plan to my Team Lead");
    await press(sita, planForm, "Save draft", /Plan saved as a draft/);
    expect(await rows("sita", today)).toMatchObject({ total: all, tasks: all, none: all, orders: all });
    await press(sita, planForm, "Send plan to my Team Lead", /Morning plan sent/);
    const sent = await plan("sita", today);
    expect(sent.plan_submitted_at).not.toBeNull();

    await lead.goto(`/app/timesheet?tab=team-plans&date=${today}&open=${sent.id}`);
    const leadForm = formWith(lead, "Save changes & approve");
    await leadForm.getByRole("button", { name: "Add a task" }).click();
    await leadForm.getByLabel("Task", { exact: true }).fill("Added by the Team Lead");
    await press(lead, leadForm, "Save changes & approve", /Changes saved and approved/);
    expect((await plan("sita", today)).approved_at).not.toBeNull();
    expect(await rows("sita", today)).toMatchObject({ total: all + 1, tasks: all });

    await sita.reload();
    const eod = formWith(sita, "File EOD report");
    await group(eod, GROUPS[0]).getByText("Done", { exact: true }).click();
    await press(sita, eod, "Save draft", /EOD saved as a draft/);
    expect(await rows("sita", today)).toMatchObject({ total: all + 1, done: EACH, none: 2 * EACH + 1 });
    expect((await plan("sita", today)).eod_submitted_at).toBeNull();

    // After a reload the draft is kept; a line without an answer is still refused.
    await sita.reload();
    await expect(group(eod, GROUPS[0]).getByRole("radio", { name: "Done" })).toBeChecked();
    await press(sita, eod, "File EOD report", /Choose Done, Pending or Carried Forward/);
    await group(eod, GROUPS[1]).getByText("Pending", { exact: true }).click();
    await eod.getByLabel(`Pending with, ${GROUPS[1]}`).selectOption("CLIENT");
    await eod.getByLabel(`Reason for ${GROUPS[1]}`).fill("Waiting for the client's data");
    await group(eod, GROUPS[2]).getByText("Carried forward", { exact: true }).click();
    await eod.getByLabel(`Reason for ${GROUPS[2]}`).fill("Tomorrow");
    await eod.locator("ol").getByText("Done", { exact: true }).click();
    await eod.locator("textarea[name=eodNote]").fill("ok");
    await sita.screenshot({ path: `${SHOTS}/01-before-filing.png` });
    await press(sita, eod, "File EOD report", /EOD report filed/);
    expect(await rows("sita", today)).toMatchObject({ total: all + 1, done: EACH + 1, pending: EACH, carried: EACH, none: 0, tasks: all });
    expect((await plan("sita", today)).eod_submitted_at).not.toBeNull();
    const kept = (await pool.query(`SELECT count(*)::int n FROM daily_plan_items WHERE plan_id = $1 AND status = 'PENDING' AND pending_with = 'CLIENT' AND reason = 'Waiting for the client''s data' AND client_name LIKE 'Client %' AND expected_by = $2::date AND priority = 'HIGH'`, [sent.id, today])).rows[0].n;
    expect(kept).toBe(EACH);
    await sita.reload();
    await expect(sita.getByText(/EOD report · filed/)).toBeVisible();
    await sita.screenshot({ path: `${SHOTS}/02-filed.png` });
    await lead.goto(`/app/timesheet?tab=team-plans&date=${today}&open=${sent.id}`);
    await expect(lead.getByText(/^EOD filed/).first()).toBeVisible();
  };
  const raviDay = async () => {
    await ravi.goto(`/app/timesheet?tab=plan&date=${before}`);
    const eod = formWith(ravi, "File EOD report");
    await eod.getByRole("button", { name: "Remove line 1", exact: true }).click();
    await eod.getByRole("button", { name: "Add work not in the plan" }).click();
    await eod.getByLabel("Task", { exact: true }).last().fill("New work typed in the evening");
    await press(ravi, eod, "File EOD report", /EOD (report )?filed/);
    expect(await rows("ravi", before)).toMatchObject({ total: TYPED, done: TYPED / 2, pending: TYPED / 2, none: 0 });
    // What was not done is today's old work, all of it.
    await ravi.goto("/app/timesheet?tab=plan");
    await expect.poll(async () => (await rows("ravi", today)).total, { timeout: 30_000 }).toBe(TYPED / 2);
  };
  const results = await Promise.allSettled([sitaDay(), raviDay()]);
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed.length) throw new Error(failed.map((f) => String(f.reason?.stack ?? f.reason)).join("\n----\n"));
});
