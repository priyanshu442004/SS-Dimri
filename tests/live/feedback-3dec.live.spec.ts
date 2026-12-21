import { writeFileSync, mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";
import { buildXlsx } from "../../src/lib/xlsx";

// Live check of the 3 Dec 2026 round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`): the dashboard tiles and work steps, a Team Lead seeing only their own
// line, the six staff departments, a driver's reporting time changed for a day, the advance policy,
// the utility bill tracker end to end (add, Morning Plan, pay, verify, Excel import with errors) and Trackers.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec03 Firm ${run}`, email: `dec03-${run}@e2e.invalid`, password: "Dec03-Pass-12345" };
const mail = (k: string) => `dec03-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec03";

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
let clientId = "";
const pages: Record<string, Page> = {};
const problems: string[] = [];
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const billName = `Office electricity ${run}`;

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

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: firm, a Team Lead with one reportee, someone outside the line, a driver, a client", async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  if (process.env.LIVE_RUN) {
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
    const emp = await pool.query<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE email = ANY($1)`, [["lead", "sita", "om", "dev"].map(mail)]);
    for (const k of ["lead", "sita", "om", "dev"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
    clientId = (await pool.query(`SELECT id FROM clients WHERE organization_id = $1 LIMIT 1`, [org])).rows[0].id;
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
    const team = await seedTeam(owner.email, [
      { key: "lead", name: "Kiran Lead", email: mail("lead"), role: "SENIOR", salary: 40000 },
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", reportsTo: "lead", salary: 30000 },
      { key: "om", name: "Om Other", email: mail("om"), role: "STAFF", salary: 30000 },
      { key: "dev", name: "Dev Driver", email: mail("dev"), role: "STAFF", salary: 20000, restricted: true },
    ]);
    org = team.org;
    ids = team.ids;
    clientId = await seedClient(org, `Beta Traders ${run}`);
    await pool.query(`UPDATE employees SET attendance_profile = 'DRIVER' WHERE id = $1`, [ids.dev]);
    // A GSTR-1 task at step 2 of 7 for the Trackers check.
    await pool.query(
      `INSERT INTO tasks (id, organization_id, client_id, title, status, maker_employee_id, workflow_code, stage_no, stage_updated_at, due_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'GSTR-1 Nov-2026', 'IN_PROGRESS', $3, 'WF_GSTR1', 2, now(), now() + interval '8 days', now(), now())`, [org, clientId, ids.sita]);
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
});

test("1 · Departments: exactly the six staff departments; the team follows the department", async () => {
  const page = pages.owner;
  await page.goto("/app/services");
  await expect(page.getByText(/Staff departments \(6\)/)).toBeVisible();
  await page.goto(`/app/employees/${ids.sita}`);
  const dept = page.getByLabel("Department", { exact: true });
  const options = (await dept.locator("option").allTextContents()).map((s) => s.trim()).filter((s) => s && !/^select/i.test(s));
  expect(options).toEqual(["Backend Team", "Multi-Client Visit Team", "Outsourcing – Full Time", "Driver", "Office boy", "Audit department"]);
  await shot(page, "1-departments");
});

test("2 · Utility bills: the owner adds a bill (Maker Sita, Checker Kiran), due now", async () => {
  const page = pages.owner;
  await page.goto("/app/trackers?tab=utility&sub=add");
  await page.getByLabel("Utility / bill name").fill(billName);
  await page.getByLabel("Provider").fill("TPDDL");
  await page.getByLabel("Account / consumer no.").fill(`600${Date.now() % 1_000_000}`);
  await page.getByLabel("Location").fill("Office");
  await page.getByLabel("Last due date (final date to pay)").fill(ist(1));
  await expect(page.getByLabel("Internal due date")).toHaveValue(ist(-1));
  await page.getByLabel("Usual amount (₹)").fill("4500");
  await page.getByLabel("Maker (pays the bill)").selectOption({ label: "Sita Staff" });
  await page.getByLabel("Checker (verifies the payment)").selectOption({ label: "Kiran Lead" });
  await page.getByRole("button", { name: "Add bill" }).click();
  await toast(page, /added\. The Maker and Checker are reminded/);
  await page.goto("/app/trackers?tab=utility");
  const row = page.getByRole("row").filter({ hasText: billName });
  await expect(row.getByText("Pay now")).toBeVisible();
  await expect(row.getByText(/Sita Staff \/ Kiran Lead/)).toBeVisible();
  await shot(page, "2-bills");
});

test("3 · Utility bills: Excel import checks every row and gives an error report", async () => {
  const page = pages.owner;
  const file = `${SHOTS}/bills-import.xlsx`;
  writeFileSync(file, buildXlsx([{ name: "Bills", rows: [
    ["Utility / bill name *", "Provider", "Account / consumer no.", "Location", "Frequency *", "Every N days", "Internal due date", "Last due date *", "Amount (usual)", "Maker *", "Checker *", "Owner", "Remark"],
    [`Jio office ${run}`, "Jio", "1135908676", "Office", "Monthly", "", "", ist(20), "1171", "Sita Staff", "Kiran", "", ""],
    [billName, "TPDDL", "x", "Office", "Monthly", "", "", "31/31/2026", "", "Sita", "Kiran", "", ""],
    [`No maker ${run}`, "", "", "", "Fortnightly", "", "", ist(5), "", "", "Kiran", "", ""],
  ] }]));
  await page.goto("/app/trackers?tab=utility&sub=add");
  await page.locator('input[type="file"]').setInputFiles(file);
  await expect(page.getByText("1 ready")).toBeVisible();
  await expect(page.getByText("2 with errors (skipped)")).toBeVisible();
  await expect(page.getByText(/not a date \(use DD-MM-YYYY\)/)).toBeVisible();
  await expect(page.getByText(/Frequency "Fortnightly" is not one of/)).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download error report" }).click();
  expect((await download).suggestedFilename()).toMatch(/error report\.csv$/);
  await page.getByRole("button", { name: "Import 1 bills" }).click();
  await toast(page, /1 bill imported/);
  await shot(page, "3-import");
});

test("4 · Maker: the bill is in Sita's Morning Plan and dashboard; she marks it paid", async ({ browser }) => {
  const page = (pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password));
  // Dashboard tiles for everyone (client, 3 Dec 2026), and the bill to pay.
  for (const t of ["My attendance", "My timesheet today", "My tasks"]) await expect(page.getByText(t, { exact: true }).first()).toBeVisible();
  // A re-run with LIVE_RUN after the bill was paid only checks how the paid bill is shown.
  const paid = (await pool.query(`SELECT count(*)::int AS n FROM utility_bill_payments p JOIN utility_bills b ON b.id = p.bill_id WHERE b.organization_id = $1 AND b.name = $2`, [org, billName])).rows[0].n > 0;
  if (!paid) {
  await expect(page.getByText(/Utility bills to pay \/ check today/).first()).toBeVisible();
  await page.goto("/app/timesheet?tab=plan");
  const plan = page.locator("section, div").filter({ hasText: /Utility bills to pay \/ check today/ }).last();
  await expect(page.getByRole("link", { name: billName }).first()).toBeVisible();
  await expect(plan.getByText("Maker").first()).toBeVisible();
  await shot(page, "4-plan");
  await page.getByRole("link", { name: "Mark paid" }).first().click();
  await page.waitForURL(/\/app\/trackers\/utility-bills\//);
  await page.getByLabel("Amount paid (₹)").fill("4512.50");
  await page.getByLabel("Payment ref / UTR").fill(`UTR${run}`);
  await page.getByRole("button", { name: "Mark paid" }).click();
  await toast(page, /Marked paid — reminders stopped/);
  }
  const next = (await pool.query(`SELECT next_due_date::text AS d, last_reminder_on FROM utility_bills WHERE organization_id = $1 AND name = $2`, [org, billName])).rows[0];
  expect(next.d > ist(20)).toBe(true);
  await page.goto("/app/timesheet?tab=plan");
  // It leaves "bills to pay"; its line in the day's list stays, marked Paid (since 8 Dec 2026).
  await expect(page.getByRole("link", { name: billName })).toHaveCount(1);
  await expect(page.locator("li, tr, div").filter({ has: page.getByRole("link", { name: billName }) }).last().getByText("Paid", { exact: true })).toBeVisible();
  await expect(page.getByText(/Utility bills to pay \/ check today/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Mark paid" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Mark paid" })).toHaveCount(0);
});

test("5 · Checker: Kiran verifies; a Team Lead sees only their own line of people", async ({ browser }) => {
  const page = (pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password));
  const verified = (await pool.query(`SELECT count(*)::int AS n FROM utility_bill_payments p JOIN utility_bills b ON b.id = p.bill_id WHERE b.organization_id = $1 AND p.verified_at IS NOT NULL`, [org])).rows[0].n > 0;
  if (!verified) await expect(page.getByText(/Utility bills to pay \/ check today/).first()).toBeVisible();
  await expect(page.getByText("Work steps").first()).toBeVisible();
  await expect(page.getByText("Quick actions").first()).toBeVisible();
  if (!verified) {
    await page.getByRole("link", { name: "Verify" }).first().click();
    await page.getByRole("button", { name: "Verify" }).click();
    await toast(page, /Payment verified/);
  }
  const p = (await pool.query(`SELECT verified_at, amount::text FROM utility_bill_payments p JOIN utility_bills b ON b.id = p.bill_id WHERE b.organization_id = $1 AND b.name = $2`, [org, billName])).rows[0];
  expect(p.verified_at).not.toBeNull();
  expect(p.amount).toBe("4512.50");
  // Hierarchy rule: Kiran sees himself and Sita, not Om.
  await page.goto("/app/employees");
  await expect(page.getByRole("link", { name: /Sita Staff/ }).first()).toBeVisible();
  await expect(page.getByText("Om Other")).toHaveCount(0);
  await page.goto(`/app/employees/${ids.om}`);
  await expect(page.getByText("Page not found.").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: /Om Other/ })).toHaveCount(0);
  await shot(page, "5-lead");
});

test("6 · Driver: the owner moves Dev's reporting time for today; Dev sees it and is not late against it", async ({ browser }) => {
  const page = pages.owner;
  await page.goto("/app/attendance?tab=schedules");
  const card = page.locator("form").filter({ hasText: "New reporting time" });
  await card.getByLabel("Person").selectOption({ label: (await card.getByLabel("Person").locator("option", { hasText: "Dev Driver" }).first().textContent())!.trim() });
  await card.getByLabel("Date").fill(ist(0));
  await card.getByLabel("New reporting time").fill("11:30");
  await card.getByLabel("Reason").fill("Late-night duty yesterday");
  await card.getByRole("button", { name: "Change reporting time" }).click();
  await toast(page, /Dev Driver's reporting time is changed/);
  await expect(page.getByRole("row").filter({ hasText: "Dev Driver" }).filter({ hasText: "11:30" }).first()).toBeVisible();
  const o = (await pool.query(`SELECT reporting_time, reason FROM reporting_time_overrides WHERE employee_id = $1 AND work_date = $2`, [ids.dev, ist(0)])).rows[0];
  expect(o.reporting_time).toBe("11:30");
  const audit = (await pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE organization_id = $1 AND action = 'attendance.reporting_time_set'`, [org])).rows[0].n;
  expect(audit).toBe(1);
  await shot(page, "6-override");
  const dev = await signedIn(browser, "dev", mail("dev"), owner.password);
  await dev.goto("/app/attendance");
  await expect(dev.getByText(/reporting time.*11:30/i).first()).toBeVisible();
  await dev.context().close();
});

test("7 · Advance policy: a request beyond the limit is stopped before approval", async ({ browser }) => {
  const page = pages.sita ?? (pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password));
  await page.goto("/app/payroll#advances");
  await page.getByLabel("Advance needed (₹)").fill("90000");
  await page.getByLabel("Deduct from my salary every month (₹)").fill("9000");
  await page.getByLabel("Reason").fill("Medical");
  await page.getByRole("button", { name: "Request advance" }).click();
  await expect(page.getByText(/Not as per the advance policy/).first()).toBeVisible();
  const n = (await pool.query(`SELECT count(*)::int AS n FROM advance_requests WHERE employee_id = $1`, [ids.sita])).rows[0].n;
  expect(n).toBe(0);
});

test("8 · Trackers: the GSTR-1 task shows step by step; the step button on the home screen opens it", async () => {
  const page = pages.owner;
  await page.goto("/app/trackers?tab=gst");
  await expect(page.getByText(/GST – returns without payment.*\(1\)/)).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: `Beta Traders ${run}` });
  await expect(row.getByText("In progress")).toBeVisible();
  await expect(row.getByText(/Step 2 of 7/)).toBeVisible();
  await shot(page, "8-trackers");
  const xlsx = await page.request.get("/app/trackers/export?tab=gst");
  expect(xlsx.status()).toBe(200);
  expect(xlsx.headers()["content-type"]).toContain("spreadsheet");
  await page.goto("/app/admin?steps=gstr1");
  const step3 = page.getByRole("link", { name: /STEP 3/ }).first();
  await expect(step3).toContainText("1");
  await step3.click();
  await page.waitForURL(/step=3/);
  await expect(page.getByRole("row").filter({ hasText: `Beta Traders ${run}` })).toBeVisible();
  await page.goto("/app/trackers?tab=utility");
  await expect(page.getByText("Paid, to verify")).toBeVisible();
});
