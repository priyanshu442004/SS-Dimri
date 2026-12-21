import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 8 Dec 2026 round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`):
//   morning plan: a compliance task and due utility bills join the to-do list by themselves; the compliance
//                 step is updated from the line (→ Trackers, "Compliance" category); the bill is marked paid there;
//   bills:        a ₹0 (nil) bill is accepted without a reference;
//   attendance:   only an administrator corrects a day by hand (reason, history, the person told);
//   leave:        once an approved leave's date has passed, the person and the Team Lead cannot change it —
//                 only senior management (Owner / Administrator) can.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec08 Firm ${run}`, email: `dec08-${run}@e2e.invalid`, password: "Dec08-Pass-12345" };
const mail = (k: string) => `dec08-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec08";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const CLIENT = `Alpha Traders ${run}`;
const BILL = { paid: `TPDDL Office ${run}`, nil: `Airtel Fibre ${run}` };

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
let clientId = "";
let taskId = "";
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
/** A line of the To-do list card (not the plan editor below it). */
const todoLine = (page: Page, text: string) => page.locator("section").filter({ has: page.getByRole("heading", { name: "To-do list" }) }).locator("li").filter({ hasText: text }).first();

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, a Team Lead with two staff, a client with a compliance task, two due bills, leave and an absent day", async ({ browser }) => {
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
  clientId = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, CLIENT])).rows[0]?.id ?? (await seedClient(org, CLIENT));
  taskId = (await pool.query(`SELECT id FROM tasks WHERE organization_id = $1 AND workflow_code = 'WF_GST'`, [org])).rows[0]?.id ?? "";
  if (!taskId) {
    // A compliance task as the rules create it: maker Sita, GST steps, its compliance row.
    taskId = (await pool.query(
      `INSERT INTO tasks (id, organization_id, client_id, title, status, maker_employee_id, checker_employee_id, workflow_code, stage_no, start_at, due_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'GSTR-3B · Nov 2026', 'ASSIGNED', $3, $4, 'WF_GST', 0, now() - interval '1 hour', now() + interval '5 days', now(), now()) RETURNING id`,
      [org, clientId, ids.sita, ids.lead])).rows[0].id;
    await pool.query(`INSERT INTO task_assignments (id, task_id, employee_id, assigned_at) VALUES (gen_random_uuid(), $1, $2, now())`, [taskId, ids.sita]);
    await pool.query(
      `INSERT INTO compliance_entries (id, organization_id, client_id, department, compliance_type, due_date, internal_due_date, period_label, responsible_employee_id, task_id, auto_created, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'GST', 'GSTR-3B (Nov 2026)', $3::date, $4::date, 'Nov 2026', $5, $6, true, now(), now())`,
      [org, clientId, ist(10), ist(5), ids.sita, taskId]);
    // Two bills Sita pays: one on its last date today, one due tomorrow (internal due date already come).
    for (const [name, due, amount] of [[BILL.paid, ist(0), 1500], [BILL.nil, ist(1), 799]] as const) {
      await pool.query(
        `INSERT INTO utility_bills (id, organization_id, name, frequency, due_day, next_due_date, lead_days, usual_amount, maker_id, checker_id, owner_id, is_active, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, 'MONTHLY', $3, $4::date, 2, $5, $6, $7, $7, true, now(), now())`,
        [org, name, Number(due.slice(8, 10)), due, amount, ids.sita, ids.lead]);
    }
    // Leave: Sita's approved leave in the past and one to come; Ravi asked to cancel an approved past leave.
    for (const [who, day, cancel] of [["sita", ist(-3), false], ["sita", ist(6), false], ["ravi", ist(-2), true]] as const) {
      await pool.query(
        `INSERT INTO leave_requests (id, organization_id, employee_id, from_date, to_date, is_half_day, is_paid, status, with_intimation, leave_type, cancel_status, cancel_reason, cancel_requested_at, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3::date, $3::date, false, true, 'APPROVED', true, 'CASUAL', $4, $5, $6, now(), now())`,
        [org, ids[who], day, cancel ? "PENDING" : null, cancel ? "Came to office after all" : null, cancel ? new Date() : null]);
    }
    // Ravi marked Absent by the ERP four days ago (no mark-in): an administrator will correct it.
    await pool.query(
      `INSERT INTO attendance_records (id, organization_id, employee_id, attendance_date, status, auto_absent_at, scheduled_start, scheduled_end, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3::date, 'ABSENT', ($3::date + time '12:00') AT TIME ZONE 'Asia/Kolkata', '09:30', '18:30', now(), now())`,
      [org, ids.ravi, ist(-4)]);
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password);
  pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
});

test("1 · Morning plan: the compliance task and both bills are on Sita's to-do list by themselves", async () => {
  const page = pages.sita;
  // A re-run (same LIVE_RUN) starts from step 0 with the line open again.
  await pool.query(`UPDATE tasks SET stage_no = 0 WHERE id = $1`, [taskId]);
  await pool.query(`UPDATE daily_plan_items SET status = NULL WHERE task_id = $1`, [taskId]);
  await page.goto("/app/timesheet?tab=plan");
  await expect(page.getByRole("heading", { name: "To-do list" })).toBeVisible();
  const task = todoLine(page, "GSTR-3B · Nov 2026");
  await expect(task.getByText("Compliance", { exact: true })).toBeVisible();
  await expect(task.getByText(/Not started \(9 steps\)/)).toBeVisible();
  for (const b of [BILL.paid, BILL.nil]) {
    const line = todoLine(page, `Pay utility bill: ${b}`);
    await expect(line.getByText("Utility bill", { exact: true })).toBeVisible();
    await expect(line.locator("summary", { hasText: "Mark paid" })).toBeVisible();
  }
  const rows = await pool.query(`SELECT task_id, utility_bill_id FROM daily_plan_items i JOIN daily_plans p ON p.id = i.plan_id WHERE p.employee_id = $1 AND p.plan_date = $2::date`, [ids.sita, ist(0)]);
  expect(rows.rows.filter((r) => r.task_id === taskId)).toHaveLength(1);
  expect(rows.rows.filter((r) => r.utility_bill_id)).toHaveLength(2);
  // Opening the page again adds nothing twice.
  await page.reload();
  const again = await pool.query(`SELECT count(*)::int AS n FROM daily_plan_items i JOIN daily_plans p ON p.id = i.plan_id WHERE p.employee_id = $1 AND p.plan_date = $2::date`, [ids.sita, ist(0)]);
  expect(again.rows[0].n).toBe(rows.rows.length);
  await shot(page, "1-todo");
});

test("2 · Compliance status updated from the morning plan goes into the Trackers (Compliance category)", async () => {
  const page = pages.sita;
  const task = todoLine(page, "GSTR-3B · Nov 2026");
  await task.locator("summary", { hasText: "Update status (work step)" }).click();
  await task.getByLabel("Step reached").selectOption("3");
  await task.getByLabel("Evidence / note").fill("Tax summary shared");
  await task.getByRole("button", { name: "Update step" }).click();
  await toast(page, /Step updated/);
  await expect(todoLine(page, "GSTR-3B · Nov 2026").getByText(/Step 3 of 9: Compliance summary prepared/)).toBeVisible();
  expect((await pool.query(`SELECT stage_no FROM tasks WHERE id = $1`, [taskId])).rows[0].stage_no).toBe(3);

  const own = pages.owner;
  await own.goto("/app/trackers");
  // The Compliance category is the first tab and opens by default.
  const tab = own.locator('a[href="/app/trackers?tab=compliance"]').first();
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute("aria-current", "page");
  const row = own.locator("tr").filter({ hasText: CLIENT });
  await expect(row.getByText(/Step 3 of 9/)).toBeVisible();
  await expect(row.getByText("In progress")).toBeVisible();
  await shot(own, "2-trackers-compliance");
  await own.goto("/app/trackers?tab=gst");
  await expect(own.locator("tr").filter({ hasText: CLIENT }).getByText(/Step 3 of 9/)).toBeVisible();
  // "Compliance" is also a type of work in the firm's daily log.
  expect((await pool.query(`SELECT count(*)::int AS n FROM work_types WHERE organization_id = $1 AND name = 'Compliance'`, [org])).rows[0].n).toBe(1);
});

test("3 · Return filed (step 8) from the plan: the line is done and the tracker shows it filed", async () => {
  const page = pages.sita;
  await page.goto("/app/timesheet?tab=plan");
  const task = todoLine(page, "GSTR-3B · Nov 2026");
  await task.locator("summary", { hasText: "Update status (work step)" }).click();
  await task.getByLabel("Step reached").selectOption("8");
  await task.getByLabel("Evidence / note").fill(`ARN AA07${run}`);
  await task.getByRole("button", { name: "Update step" }).click();
  await toast(page, /Step updated/);
  const line = todoLine(page, "GSTR-3B · Nov 2026");
  await expect(line.getByText("Done", { exact: true })).toBeVisible();
  await expect(line.getByText("Update status (work step)")).toHaveCount(0);
  const item = await pool.query(`SELECT i.status FROM daily_plan_items i JOIN daily_plans p ON p.id = i.plan_id WHERE p.employee_id = $1 AND p.plan_date = $2::date AND i.task_id = $3`, [ids.sita, ist(0), taskId]);
  expect(item.rows[0].status).toBe("DONE");
  const own = pages.owner;
  await own.goto("/app/trackers?tab=compliance");
  const row = own.locator("tr").filter({ hasText: CLIENT });
  await expect(row.getByText("Filed / done")).toBeVisible();
  await expect(row.getByText(new RegExp(`ARN AA07${run}`))).toBeVisible();
});

test("4 · Utility bill marked paid from the morning plan: line Paid, cycle moved on", async () => {
  const page = pages.sita;
  await page.goto("/app/timesheet?tab=plan");
  const line = todoLine(page, `Pay utility bill: ${BILL.paid}`);
  await line.locator("summary", { hasText: "Mark paid" }).click();
  await expect(line.getByLabel("Amount paid (₹)")).toHaveValue("1500");
  await line.getByLabel("Payment ref / UTR").fill(`UTR${run}`);
  await shot(page, "4-pay-from-plan");
  await line.getByRole("button", { name: "Mark paid" }).click();
  await toast(page, /Marked paid/);
  await expect(todoLine(page, `Pay utility bill: ${BILL.paid}`).getByText("Paid", { exact: true })).toBeVisible();
  const pay = await pool.query(`SELECT p.amount::text, p.reference, b.next_due_date::text AS next FROM utility_bill_payments p JOIN utility_bills b ON b.id = p.bill_id WHERE b.organization_id = $1 AND b.name = $2`, [org, BILL.paid]);
  expect(pay.rows[0].reference).toBe(`UTR${run}`);
  expect(Number(pay.rows[0].amount)).toBe(1500);
  expect(pay.rows[0].next > ist(0)).toBe(true);
  const item = await pool.query(`SELECT i.status FROM daily_plan_items i JOIN daily_plans p ON p.id = i.plan_id JOIN utility_bills b ON b.id = i.utility_bill_id WHERE p.employee_id = $1 AND b.name = $2`, [ids.sita, BILL.paid]);
  expect(item.rows[0].status).toBe("DONE");
});

test("5 · Bill acceptance: a ₹0 (nil) bill is accepted without a reference; a negative amount is refused", async () => {
  const page = pages.sita;
  const billId = (await pool.query(`SELECT id FROM utility_bills WHERE organization_id = $1 AND name = $2`, [org, BILL.nil])).rows[0].id;
  await page.goto(`/app/trackers/utility-bills/${billId}`);
  const amount = page.getByLabel("Amount paid (₹)");
  await amount.fill("-5");
  await page.getByRole("button", { name: "Mark paid" }).click();
  // The browser refuses below the minimum (min=0); nothing is saved.
  expect((await pool.query(`SELECT count(*)::int AS n FROM utility_bill_payments WHERE bill_id = $1`, [billId])).rows[0].n).toBe(0);
  await amount.fill("0");
  await page.getByRole("button", { name: "Mark paid" }).click();
  await toast(page, /Marked paid/);
  const pay = await pool.query(`SELECT amount::text, reference FROM utility_bill_payments WHERE bill_id = $1`, [billId]);
  expect(Number(pay.rows[0].amount)).toBe(0);
  expect(pay.rows[0].reference).toBe("Nil bill");
  await page.reload();
  await expect(page.getByText("₹0").first()).toBeVisible();
  await shot(page, "5-nil-bill");
});

test("6 · Leave: Sita cannot change approved leave whose date has passed; she still can for a leave to come", async () => {
  const page = pages.sita;
  await page.goto("/app/attendance?tab=leave");
  await expect(page.getByText("My leave requests", { exact: true })).toBeVisible();
  await expect(page.getByText(/The date of this leave has passed, so it can no longer be changed here/)).toHaveCount(1);
  await expect(page.getByText(/Didn.t take this leave\? Cancel it/)).toHaveCount(1); // only the one to come
  await shot(page, "6-leave-staff");
});

test("7 · Leave: the Team Lead cannot approve changing a passed leave; senior management (Owner) can", async () => {
  const lead = pages.lead;
  await lead.goto("/app/attendance?tab=leave");
  await expect(lead.getByText(/Leave cancellations to decide/)).toHaveCount(0);
  await expect(lead.getByText(/Leave already taken — change/)).toHaveCount(0);
  await lead.goto("/app/notifications?tab=requests");
  await expect(lead.getByText(/cancel leave of/i)).toHaveCount(0);

  const own = pages.owner;
  await own.goto("/app/attendance?tab=leave");
  await expect(own.getByText(/Leave cancellations to decide \(1\)/)).toBeVisible();
  const passed = own.locator("li").filter({ hasText: "Sita Staff" }).filter({ has: own.locator("summary") }).first();
  await expect(own.getByText(/Leave already taken — change/)).toBeVisible();
  await shot(own, "7-leave-owner");
  await passed.locator("summary").click();
  await passed.getByLabel("Reason for the change").fill("Sita attended the client meeting that day");
  await passed.getByRole("button", { name: "Cancel this leave" }).click();
  await toast(own, /Leave cancelled; the person is told/);
  const l = await pool.query(`SELECT status, cancel_status, cancel_note FROM leave_requests WHERE employee_id = $1 AND from_date = $2::date`, [ids.sita, ist(-3)]);
  expect(l.rows[0].status).toBe("CANCELLED");
  expect(l.rows[0].cancel_note).toMatch(/senior management/);
  const rec = await pool.query(`SELECT status FROM attendance_records WHERE employee_id = $1 AND attendance_date = $2::date`, [ids.sita, ist(-3)]);
  const off = new Date(`${ist(-3)}T00:00:00Z`).getUTCDay() === 0;
  if (!off) expect(rec.rows[0]?.status).toBe("PRESENT");
  const note = await pool.query(`SELECT count(*)::int AS n FROM notifications n JOIN organization_memberships m ON m.user_id = n.user_id WHERE m.employee_id = $1 AND n.type = 'leave.cancel_decided'`, [ids.sita]);
  expect(note.rows[0].n).toBeGreaterThan(0);
});

test("8 · Attendance correction: only the administrator has it; Ravi's ERP-absent day becomes Present with the reason kept", async () => {
  const lead = pages.lead;
  await lead.goto("/app/attendance?tab=correct");
  await expect(lead.getByRole("link", { name: "Correct attendance" })).toHaveCount(0);
  await expect(lead.getByRole("heading", { name: "Correct a day's attendance" })).toHaveCount(0);

  const own = pages.owner;
  const day = ist(-4);
  await own.goto(`/app/attendance?tab=team&from=${day}&to=${day}`);
  const row = own.locator("tr").filter({ hasText: "Ravi Staff" });
  await row.getByRole("link", { name: "Correct", exact: true }).click();
  await own.waitForURL(/tab=correct/);
  await expect(own.getByText(/now Absent \(marked Absent by the ERP\)/)).toBeVisible();
  await expect(own.getByLabel("Date")).toHaveValue(day);
  await own.getByLabel("Status").selectOption("PRESENT");
  await own.getByLabel("Mark-in time").fill("09:35");
  await own.getByLabel("Mark-out time").fill("18:40");
  await own.getByLabel("Reason for the correction").fill("Phone not working; confirmed by Kiran");
  await shot(own, "8-correct-form");
  await own.getByRole("button", { name: "Save correction" }).click();
  await toast(own, /Attendance of Ravi Staff corrected/);
  const rec = await pool.query(
    `SELECT status, auto_absent_at, to_char(time_in AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS i, to_char(time_out AT TIME ZONE 'Asia/Kolkata', 'HH24:MI') AS o, id FROM attendance_records WHERE employee_id = $1 AND attendance_date = $2::date`, [ids.ravi, day]);
  expect(rec.rows[0]).toMatchObject({ status: "PRESENT", auto_absent_at: null, i: "09:35", o: "18:40" });
  const corr = await pool.query(`SELECT reason, original_values, new_values FROM attendance_corrections WHERE attendance_record_id = $1`, [rec.rows[0].id]);
  expect(corr.rows[0].reason).toMatch(/Phone not working/);
  expect(corr.rows[0].original_values.status).toBe("ABSENT");
  expect(corr.rows[0].new_values.status).toBe("PRESENT");
  await expect(own.getByText(/Absent → Present · in/).first()).toBeVisible();
  // The corrected day reads as a normal worked day in the team list.
  await own.goto(`/app/attendance?tab=team&from=${day}&to=${day}`);
  await expect(own.locator("tr").filter({ hasText: "Ravi Staff" }).getByText("Present", { exact: true })).toBeVisible();
  await shot(own, "8-corrected");
  const note = await pool.query(`SELECT count(*)::int AS n FROM notifications n JOIN organization_memberships m ON m.user_id = n.user_id WHERE m.employee_id = $1 AND n.type = 'attendance.corrected'`, [ids.ravi]);
  expect(note.rows[0].n).toBe(1);
  // Correcting a time still to come is refused.
  await own.goto(`/app/attendance?tab=correct&employee=${ids.ravi}&date=${ist(0)}`);
  await own.getByLabel("Status").selectOption("PRESENT");
  await own.getByLabel("Mark-in time").fill("23:59");
  await own.getByLabel("Reason for the correction").fill("Checking a future time");
  await own.getByRole("button", { name: "Save correction" }).click();
  await toast(own, /still to come|Nothing to change/);
});
