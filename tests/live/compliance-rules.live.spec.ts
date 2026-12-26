import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";
import { fromIso, iso, planOccurrences, plusDays, type Schedule } from "../../src/lib/domain/compliance-schedule";

// Live check of the compliance rules round (Dec 2026) in a throw-away @e2e.invalid firm (remove it afterwards
// with `npm run test:e2e:cleanup`): first task dates on a client → automatic tasks to the client's team
// (junior maker, mid-level checker, senior final reviewer) or to the "if not allocated" person; work steps;
// approval marks the filing done; the dashboard due-date calendar with next 7 days / overdue / upcoming;
// the due-dates page and its export; the rules tab (days, extension, bulk start, own compliance); notices
// creating tasks; office utility bills on the calendar.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec02 Firm ${run}`, email: `dec02-${run}@e2e.invalid`, password: "Dec02-Pass-12345" };
const mail = (k: string) => `dec02-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec02";

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
const saved = run[0].toUpperCase() + run.slice(1); // names are saved in Title Case
const alpha = `Alpha Exports ${saved}`;
const beta = `Beta Traders ${saved}`;
let alphaId = "";
let betaId = "";
const pages: Record<string, Page> = {};
const problems: string[] = [];
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const T = fromIso(today);
const gstr3b: Schedule = { kind: "monthly", day: 20 };
const tdsPay: Schedule = { kind: "monthly", day: 7, overrides: [{ month: 3, day: 30 }] };
// What the app must create for a first task date of today (same rules as the server).
const first3b = planOccurrences({ schedule: gstr3b, startDate: T, leadDays: 9, internalDays: 2 }, T, plusDays(T, 400))[0];
const firstTds = planOccurrences({ schedule: tdsPay, startDate: T, leadDays: 6, internalDays: 2 }, T, plusDays(T, 400))[0];
const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string, viewport?: { width: number; height: number }) {
  const ctx = await browser.newContext(viewport ? { viewport } : {});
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
const q = async <T extends Record<string, unknown>>(sql: string, args: unknown[] = []) => (await pool.query<T>(sql, args)).rows;

test.afterAll(async () => { await disconnectRules(); await pool.end(); });
test.afterEach(() => { expect(problems, problems.join("\n")).toEqual([]); });

test("setup: firm, team (junior, mid-level, senior, Sanjay), two clients, Alpha allocated", async ({ browser }) => {
  if (process.env.LIVE_RUN) {
    org = (await q<{ organization_id: string }>(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email]))[0].organization_id;
    for (const r of await q<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE organization_id = $1`, [org])) ids[r.email.split("-")[1]] = r.id;
    alphaId = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, alpha]))[0].id;
    betaId = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, beta]))[0].id;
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
      { key: "junior", name: "Asha Junior", email: mail("junior"), role: "STAFF", salary: 20000 },
      { key: "mid", name: "Mohan Mid", email: mail("mid"), role: "STAFF", salary: 30000 },
      { key: "senior", name: "Sita Senior", email: mail("senior"), role: "SENIOR", salary: 50000 },
      { key: "sanjay", name: "Sanjay Fallback", email: mail("sanjay"), role: "STAFF", salary: 40000 },
    ]);
    org = team.org;
    ids = team.ids;
    alphaId = await seedClient(org, alpha);
    betaId = await seedClient(org, beta);
    await pool.query(`UPDATE clients SET departments = '{}' WHERE id = ANY($1)`, [[alphaId, betaId]]);
    for (const [k, level] of [["junior", "JUNIOR"], ["mid", "MID_LEVEL"], ["senior", "SENIOR"]] as const) {
      await pool.query(
        `INSERT INTO team_allocations (id, organization_id, client_id, employee_id, seniority_level, start_date, status, frequency, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, '2026-04-01', 'ACTIVE', 'DAILY', now(), now())`, [org, alphaId, ids[k], level]);
    }
    await pool.query(`INSERT INTO client_gst_registrations (id, client_id, gstin, created_at, updated_at) VALUES (gen_random_uuid(), $1, '07AAACA1234F1Z5', now(), now())`, [alphaId]);
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
});

test("1. client details: first task dates with live preview; saving creates the tasks whose date has come", async () => {
  const page = pages.owner;
  await page.goto(`/app/clients/${alphaId}?tab=details`);
  await page.locator("label", { hasText: /^GST\d*$/ }).first().click();
  await page.locator("label", { hasText: /^TDS\d*$/ }).first().click();
  const g3b = page.getByLabel("First task date for GSTR-3B (monthly)");
  await expect(g3b).toBeVisible();
  await g3b.fill(today);
  const preview = page.getByTestId("preview-GSTR3B");
  await expect(preview).toContainText(`for ${first3b.label}`);
  await expect(preview).toContainText(fmt(first3b.due).replace(/ /g, " "));
  await expect(preview).toContainText("created when you save");
  await page.getByLabel("First task date for TDS payment (challan, monthly)").fill(today);
  await shot(page, "01-client-dates");
  await page.getByRole("button", { name: "Save details" }).click();
  await toast(page, /compliance tasks? (was|were) created now/);

  const rows = await q<{ code: string; period_key: string; due: string; internal: string; maker: string; checker: string; reviewer: string; status: string; wf: string; unallocated: boolean }>(
    `SELECT i.code, e.period_key, e.due_date::text due, e.internal_due_date::text internal, t.maker_employee_id maker, t.checker_employee_id checker, t.reviewer_employee_id reviewer, t.status, t.workflow_code wf, e.unallocated
       FROM compliance_entries e JOIN compliance_items i ON i.id = e.compliance_item_id JOIN tasks t ON t.id = e.task_id WHERE e.client_id = $1 ORDER BY i.code`, [alphaId]);
  const r3b = rows.find((r) => r.code === "GSTR3B")!;
  expect(r3b).toMatchObject({ period_key: first3b.key, due: iso(first3b.due), internal: iso(first3b.internalDue), maker: ids.junior, checker: ids.mid, reviewer: ids.senior, status: "ASSIGNED", wf: "WF_GST", unallocated: false });
  expect(rows.find((r) => r.code === "TDSPAY")).toMatchObject({ period_key: firstTds.key, due: iso(firstTds.due), wf: "WF_TDSPAY" });
  // Since 12 Dec 2026 the other ticked compliances follow their rule without a date: never twice for a period.
  expect(rows.map((r) => r.code)).toEqual(expect.arrayContaining(["GSTR3B", "TDSPAY"]));
  expect(new Set(rows.map((r) => `${r.code}|${r.period_key}`)).size).toBe(rows.length);
});

test("2. client overview lists each compliance with its date, next due and the filing's task", async () => {
  const page = pages.owner;
  await page.goto(`/app/clients/${alphaId}`);
  const card = page.locator("section", { hasText: /^Compliances \(/ }).first();
  await expect(card.getByText("GSTR-3B (monthly)")).toBeVisible();
  await expect(card.getByText(/First task date/).first()).toBeVisible();
  await expect(card.getByText(/waits for a date|automatic/).first()).toBeVisible();
  await expect(card.getByRole("link", { name: "Task" }).first()).toBeVisible();
  await shot(page, "02-client-overview");
});

test("3. no team: the task stays not allocated, administrators are told to allocate", async () => {
  const page = pages.owner;
  await page.goto(`/app/clients/${betaId}?tab=details`);
  await page.locator("label", { hasText: /^TDS\d*$/ }).first().click();
  await page.getByLabel("First task date for TDS payment (challan, monthly)").fill(today);
  await page.getByRole("button", { name: "Save details" }).click();
  await toast(page, /1 compliance task was created now/);
  const [e] = await q<{ maker: string | null; unallocated: boolean }>(`SELECT t.maker_employee_id maker, e.unallocated FROM compliance_entries e JOIN tasks t ON t.id = e.task_id WHERE e.client_id = $1`, [betaId]);
  expect(e).toEqual({ maker: null, unallocated: true });
  const [n] = await q<{ n: string }>(`SELECT count(*) n FROM notifications WHERE organization_id = $1 AND type = 'compliance.unallocated'`, [org]);
  expect(Number(n.n)).toBeGreaterThan(0);
});

test("4. junior's dashboard: due-date calendar, its tabs and a day's list", async ({ browser }) => {
  pages.junior = await signedIn(browser, "junior", mail("junior"), owner.password);
  const page = pages.junior;
  await page.goto("/app/workspace");
  const cal = page.locator("#due-calendar");
  await expect(cal.getByRole("heading", { name: "Due Date Calendar" })).toBeVisible();
  await expect(cal.getByText("Compliance", { exact: true })).toBeVisible();
  await expect(cal.getByText("Notice / appeal")).toBeVisible();
  await expect(cal.getByText("Utility bill")).toBeVisible();
  // The junior sees Alpha's filings, not Beta's (no team there).
  const lists = cal.locator("[role=tabpanel]");
  const inWeek = iso(first3b.due) <= iso(plusDays(T, 7));
  if (!inWeek) await cal.getByRole("tab", { name: /Upcoming/ }).click();
  await expect(lists.getByText(new RegExp(`${alpha} – GSTR-3B \\(monthly\\)`))).toBeVisible();
  await expect(cal.getByText(beta)).toHaveCount(0);
  if (iso(first3b.due).slice(0, 7) !== today.slice(0, 7)) await cal.getByRole("link", { name: "Next month" }).click();
  await cal.locator(`button[data-day="${iso(first3b.due)}"]`).click();
  await expect(cal.getByRole("heading", { name: /^Due on / })).toBeVisible();
  await expect(cal.getByText(/GSTR-3B \(monthly\)/).first()).toBeVisible();
  await shot(page, "04-junior-dashboard");
});

test("5. the junior works the steps; the final reviewer approves; the filing is done", async ({ browser }) => {
  const page = (pages.junior ??= await signedIn(browser, "junior", mail("junior"), owner.password));
  const [t] = await q<{ id: string }>(`SELECT e.task_id id FROM compliance_entries e JOIN compliance_items i ON i.id = e.compliance_item_id WHERE e.client_id = $1 AND i.code = 'GSTR3B'`, [alphaId]);
  await page.goto(`/app/tasks/${t.id}`);
  await expect(page.getByText("Compliance filing")).toBeVisible();
  await expect(page.getByText(/Work steps · GST – returns with payment/)).toBeVisible();
  const [{ status }] = await q<{ status: string }>(`SELECT status FROM tasks WHERE id = $1`, [t.id]);
  if (!["PENDING_REVIEW", "COMPLETED"].includes(status)) {
    await page.getByLabel("Step reached").selectOption("3");
    await page.getByLabel("Evidence / note").fill("Tax summary shared");
    await page.getByRole("button", { name: "Update step" }).click();
    await toast(page, /Step updated/);
    await expect(page.getByText("3 of 9 · 33%")).toBeVisible();
    await page.getByRole("button", { name: "Start / resume work" }).click();
    await toast(page, /Task updated/);
    await page.getByRole("button", { name: "Submit for review" }).click();
    await toast(page, /Sent for review/);
    await shot(page, "05-task-steps");
  }

  if (status !== "COMPLETED") {
    pages.senior = await signedIn(browser, "senior", mail("senior"), owner.password);
    await pages.senior.goto(`/app/tasks/${t.id}`);
    // Approving needs the ARN (26 Dec 2026).
    await pages.senior.getByLabel(/^ARN/).first().fill("AA0712260012345");
    await pages.senior.getByRole("button", { name: "Approve (checker)" }).click();
  }
  await expect.poll(async () => (await q<{ status: string }>(`SELECT status FROM tasks WHERE id = $1`, [t.id]))[0].status, { timeout: 25_000 }).toBe("COMPLETED");
  const [e] = await q<{ action_taken: boolean; stage_no: number }>(`SELECT e.action_taken, t.stage_no FROM compliance_entries e JOIN tasks t ON t.id = e.task_id WHERE t.id = $1`, [t.id]);
  expect(e).toEqual({ action_taken: true, stage_no: 9 });
});

test("6. overdue after the internal due date: dashboard tab and due-dates page, with export", async () => {
  // Make the TDS filing's internal due date yesterday (as if time had passed).
  await pool.query(`UPDATE compliance_entries SET internal_due_date = $2::date - 1 WHERE client_id = $1 AND task_id IS NOT NULL AND action_taken = false`, [alphaId, today]);
  const page = pages.owner;
  await page.goto("/app/admin");
  const cal = page.locator("#due-calendar");
  await cal.getByRole("tab", { name: /Overdue/ }).click();
  await expect(cal.locator("[role=tabpanel]").getByText(/TDS payment/)).toBeVisible();
  await shot(page, "06-admin-dashboard-overdue");
  await page.goto("/app/compliances/due?view=overdue");
  await expect(page.getByRole("cell", { name: alpha }).first()).toBeVisible();
  await expect(page.getByText("Overdue").first()).toBeVisible();
  const xlsx = await page.request.get("/app/compliances/due/export?view=overdue");
  expect(xlsx.status()).toBe(200);
  expect(xlsx.headers()["content-type"]).toContain("spreadsheetml");
  await page.goto("/app/compliances/due?view=upcoming&days=60");
  await expect(page.getByText("Waits for a date").filter({ visible: true }).first()).toBeVisible();
  await shot(page, "06-due-page");
});

test("7. rules tab: firm's own days, a government extension (filings move), bulk start, own compliance, run now", async () => {
  const page = pages.owner;
  await page.goto("/app/compliances?tab=rules&dept=GST");
  const card = page.locator("section[aria-label='GSTR-3B (monthly)']");
  await expect(card.getByText(/WF_GST|GST – returns with payment/)).toBeVisible();
  await card.getByLabel(/Task created days before the due date/).fill("8");
  await card.getByRole("button", { name: "Save" }).click();
  await toast(page, /Rule saved/);
  // Extension of the GSTR-3B period of the open filing (re-open it first: it was approved).
  await pool.query(`UPDATE compliance_entries e SET action_taken = false FROM compliance_items i WHERE i.id = e.compliance_item_id AND i.code = 'GSTR3B' AND e.client_id = $1`, [alphaId]);
  await card.getByText(/Government extended a due date/).click();
  await card.getByLabel("Period to extend").selectOption(first3b.key);
  const ext = iso(plusDays(first3b.due, 7));
  await card.getByLabel("Extended due date").fill(ext);
  await card.getByRole("button", { name: "Extend" }).click();
  await toast(page, /extended to .*1 open filing moved/);
  const [moved] = await q<{ due: string }>(`SELECT e.due_date::text due FROM compliance_entries e JOIN compliance_items i ON i.id = e.compliance_item_id WHERE i.code = 'GSTR3B' AND e.client_id = $1`, [alphaId]);
  expect(moved.due).toBe(ext);
  await card.getByRole("button", { name: "Remove" }).click();
  await toast(page, /Extension removed/);
  const [back] = await q<{ due: string }>(`SELECT e.due_date::text due FROM compliance_entries e JOIN compliance_items i ON i.id = e.compliance_item_id WHERE i.code = 'GSTR3B' AND e.client_id = $1`, [alphaId]);
  expect(back.due).toBe(iso(first3b.due));
  // Bulk start: GSTR-1 for every client that has it without a date (Alpha).
  const g1 = page.locator("section[aria-label='GSTR-1 (monthly)']");
  await g1.getByRole("button", { name: "Set for all" }).click();
  await toast(page, /First task date set for 1 client/);
  // The firm's own compliance.
  await page.getByLabel("Department").fill("GST");
  await page.getByLabel("Compliance name").fill(`Professional tax ${run}`);
  await page.getByLabel("Due day of the month").fill("15");
  await page.getByRole("button", { name: "Add compliance" }).click();
  await toast(page, /added: it can now be chosen/);
  await page.getByRole("button", { name: "Create due tasks now" }).click();
  await toast(page, /(task|Nothing to create)/);
  await shot(page, "07-rules");
});

test("8. a notice creates its reply task; an office bill shows on the calendar as a utility bill", async () => {
  const page = pages.owner;
  const reply = iso(plusDays(T, 5));
  await page.goto("/app/reminders?tab=notices");
  // The form's client picker (the filter bar above also has a "Client" box).
  await page.locator("form", { has: page.getByRole("button", { name: "Record notice" }) }).getByRole("combobox", { name: "Client" }).click();
  await page.keyboard.type(alpha.slice(0, 12));
  await page.getByRole("option", { name: new RegExp(alpha) }).first().click();
  const form = page.locator("form", { has: page.getByRole("button", { name: "Record notice" }) });
  await form.getByLabel("Department").selectOption("GST");
  await page.getByLabel("Section / form").fill("ASMT-10");
  await page.getByLabel("Reply due by").fill(reply);
  await page.getByRole("button", { name: "Record notice" }).click();
  await toast(page, /a task created for the reply/);
  const [n] = await q<{ maker: string; wf: string }>(`SELECT t.maker_employee_id maker, t.workflow_code wf FROM client_notices n JOIN tasks t ON t.id = n.task_id WHERE n.client_id = $1`, [alphaId]);
  expect(n).toEqual({ maker: ids.junior, wf: "WF_NOTICE" });
  // Office bill: a firm row in the Office module.
  await pool.query(
    `INSERT INTO compliance_entries (id, organization_id, department, compliance_item_id, compliance_type, registration_number, due_date, frequency, created_at, updated_at)
     SELECT gen_random_uuid(), $1, 'Office', id, 'TPDDL electricity – Office', 'CA 60006021772', $2::date, 'Monthly', now(), now() FROM compliance_items WHERE code = 'UTILITY' AND organization_id IS NULL`, [org, iso(plusDays(T, 3))]);
  await page.goto("/app/admin");
  const cal = page.locator("#due-calendar");
  await expect(cal.locator("[role=tabpanel]").getByText(/TPDDL electricity/)).toBeVisible();
  await expect(cal.locator("[role=tabpanel]").getByText(/ASMT-10/)).toBeVisible();
  await shot(page, "08-admin-calendar");
});

test("9. phone width: the calendar fits without sideways scrolling", async ({ browser }) => {
  const page = await signedIn(browser, "junior-phone", mail("junior"), owner.password, { width: 390, height: 844 });
  await page.goto("/app/workspace");
  await expect(page.getByRole("heading", { name: "Due Date Calendar" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await shot(page, "09-phone");
});
