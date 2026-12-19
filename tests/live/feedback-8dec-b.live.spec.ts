import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 8 Dec 2026 second round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`):
//   geofence:     office and client locations set from the UI; a mark-in far from the office is refused; the
//                 person asks "allow once", the admin allows it, exactly one mark goes through (then used up);
//                 client check-in at the client, check-out from elsewhere refused, from the client allowed;
//                 an admin allows a mark in advance;
//   hours:        Team daily log shows available / utilised / unutilised, with the Exception report download;
//   exceptions:   the lead sees Exception reports (location rows "allowed once by admin"); staff do not;
//   rights:       Careers rights (Upload resumes) on the employee page.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec08b Firm ${run}`, email: `dec08b-${run}@e2e.invalid`, password: "Dec08b-Pass-12345" };
const mail = (k: string) => `dec08b-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec08b";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const istPlus = (min: number) => new Date(Date.now() + 5.5 * 3600_000 + min * 60_000).toISOString().slice(11, 16);
const CLIENT = `Rohini Traders ${run}`;
const OFFICE = { latitude: 28.6297, longitude: 77.1386 }; // Naraina
const ROHINI = { latitude: 28.7383, longitude: 77.0822 };
const FAR = { latitude: 28.5355, longitude: 77.391 }; // Noida, ~25 km away

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
let clientId = "";
const pages: Record<string, Page> = {};
const contexts: Record<string, BrowserContext> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string, at = OFFICE) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["geolocation"], geolocation: at });
  contexts[who] = context;
  const page = watch(await context.newPage(), who);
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
const passes = async (emp: string) => (await pool.query<{ kind: string; status: string }>(`SELECT kind, status FROM geofence_passes WHERE employee_id = $1 ORDER BY created_at`, [emp])).rows;

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, a Team Lead with two staff, a client, a working day now", async ({ browser }) => {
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
  // Day: started 5 min ago, absent cut-off in 30 min, ends in 40 min (all before midnight).
  await pool.query(`INSERT INTO attendance_policies (id, organization_id, updated_at) VALUES (gen_random_uuid(), $1, now()) ON CONFLICT (organization_id) DO NOTHING`, [org]);
  await pool.query(
    `UPDATE attendance_policies SET office_start = $2, reporting_grace_until = $3, lunch_start = $4, lunch_end = $5, half_day_if_leaving_before = $6, office_end = $7,
       leaving_grace_until = $8, auto_absent_at = $9, mark_out_reminder_at = $10, morning_plan_by = $11 WHERE organization_id = $1`,
    [org, istPlus(-5), istPlus(10), istPlus(15), istPlus(20), istPlus(25), istPlus(40), istPlus(45), istPlus(30), istPlus(50), istPlus(20)]);
  // Two hours logged by Sita today (the hours card).
  if (!(await pool.query(`SELECT 1 FROM timesheet_entries WHERE employee_id = $1`, [ids.sita])).rowCount) {
    await pool.query(`INSERT INTO timesheet_entries (id, organization_id, employee_id, work_date, client_id, type_of_work, approx_minutes, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3::date, $4, 'GST return', 120, now(), now())`, [org, ids.sita, ist(), clientId]);
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password, FAR);
});

test("1 · Settings → Attendance locations: the owner adds the office; the client page takes the client's site", async () => {
  const page = pages.owner;
  await page.goto("/app/settings?tab=locations");
  await expect(page.getByText(/Outside the range attendance is/)).toContainText("not allowed");
  await page.getByText("+ Add a location").click();
  await page.getByLabel("Name").fill("Naraina office");
  await page.locator("#geo-coordinates").fill(`${OFFICE.latitude}, ${OFFICE.longitude}`);
  await page.getByRole("button", { name: "Add location" }).click();
  await toast(page, /saved|added/i);
  await expect(page.getByRole("list", { name: "Locations" })).toContainText("Naraina office");
  await shot(page, "1-office-location");

  await page.goto(`/app/clients/${clientId}`);
  const card = page.locator("section").filter({ hasText: "Locations for attendance" });
  await card.getByText("+ Add a location").click();
  await card.getByLabel("Name").fill("Rohini site");
  await card.locator("#geo-coordinates").fill(`https://www.google.com/maps/@${ROHINI.latitude},${ROHINI.longitude},17z`);
  await card.getByRole("button", { name: "Add location" }).click();
  await toast(page, /saved|added/i);
  await expect(card.getByRole("list", { name: "Locations" })).toContainText("Rohini site");
  await shot(page, "1-client-location");
});

test("2 · Sita, 25 km away, cannot mark in at the office; she asks the admin to allow it once", async () => {
  const page = pages.sita;
  await page.goto("/app/attendance");
  await page.getByText(/^Office$/).first().click();
  await page.getByRole("button", { name: "Mark in" }).click();
  await toast(page, /km from Naraina office; marking in is allowed only within 200 m/);
  await shot(page, "2-refused");
  expect(await passes(ids.sita)).toEqual([{ kind: "MARK_IN", status: "BLOCKED" }]);
  expect((await pool.query(`SELECT 1 FROM attendance_records WHERE employee_id = $1 AND time_in IS NOT NULL`, [ids.sita])).rowCount).toBe(0);
  await page.reload();
  const card = page.locator("section").filter({ hasText: "Location permission (today)" });
  await expect(card).toContainText("Refused, not asked");
  await card.getByLabel(/Why do you need to mark here/).fill("Sent to the Noida client for an audit today");
  await card.getByRole("button", { name: "Ask admin to allow once" }).click();
  await toast(page, /Sent to the administrator/);
  await expect(card).toContainText("Waiting for admin");
  await shot(page, "2-asked");
});

test("3 · The owner sees the request under Attendance → Location permissions and allows it once", async () => {
  const page = pages.owner;
  await page.goto("/app/attendance");
  const tab = page.getByRole("link", { name: /Location permissions/ });
  await expect(tab).toContainText("1");
  await tab.click();
  const row = page.locator("li[data-pass-row]").filter({ hasText: "Sita" });
  await expect(row).toContainText("Mark in");
  await expect(row).toContainText("Sent to the Noida client");
  await expect(row).toContainText(/km from Naraina office/);
  await shot(page, "3-admin-request");
  await row.getByLabel(/Note to the person/).fill("OK for today");
  await row.getByRole("button", { name: "Allow once" }).click();
  await toast(page, /Allowed once for Sita/);
  await expect(page.getByRole("table")).toContainText("Allowed once (not used yet)");
  expect(await passes(ids.sita)).toEqual([{ kind: "MARK_IN", status: "APPROVED" }]);
});

test("4 · Sita marks in once from far away (allowed by admin); the permission is used up", async () => {
  const page = pages.sita;
  await page.reload();
  await expect(page.getByText(/Allowed once by the administrator \(OK for today\)/)).toBeVisible();
  await page.getByText(/^Office$/).first().click();
  await page.getByRole("button", { name: "Mark in" }).click();
  await toast(page, /Marked in/);
  const rec = (await pool.query(`SELECT time_in_fence, time_in_place_name FROM attendance_records WHERE employee_id = $1`, [ids.sita])).rows[0];
  expect(rec).toEqual({ time_in_fence: "PASS", time_in_place_name: "Naraina office" });
  expect(await passes(ids.sita)).toEqual([{ kind: "MARK_IN", status: "USED" }]);
  await expect(page.getByText(/Allowed once by admin/).first()).toBeVisible(); // month table location cell
  await shot(page, "4-marked-in-pass");
});

test("5 · Client visit: check-in at Rohini; check-out from elsewhere refused; from Rohini allowed", async () => {
  const page = pages.sita;
  // Staff check in at the clients they are allocated to.
  if (!(await pool.query(`SELECT 1 FROM team_allocations WHERE employee_id = $1 AND client_id = $2`, [ids.sita, clientId])).rowCount) await allocate(org, clientId, ids.sita, ist(-1));
  await contexts.sita.setGeolocation(ROHINI);
  await page.goto("/app/attendance");
  const visits = page.locator("section").filter({ hasText: "Client visits today" });
  await visits.getByRole("combobox", { name: "Client" }).fill(CLIENT.slice(0, 12));
  await page.getByRole("option", { name: CLIENT }).click();
  await visits.getByRole("button", { name: "Check in at client" }).click();
  await toast(page, /Checked in at Rohini Traders/);
  await contexts.sita.setGeolocation(OFFICE);
  await visits.getByRole("button", { name: "Check out from client" }).click();
  await toast(page, /km from Rohini site; checking out from Rohini Traders .* is allowed only within 200 m/);
  await shot(page, "5-checkout-refused");
  expect((await pool.query(`SELECT ended_at FROM client_visits WHERE employee_id = $1`, [ids.sita])).rows[0].ended_at).toBeNull();
  await contexts.sita.setGeolocation(ROHINI);
  await visits.getByRole("button", { name: "Check out from client" }).click();
  await toast(page, /Checked out at/);
  const v = (await pool.query(`SELECT start_fence, end_fence FROM client_visits WHERE employee_id = $1`, [ids.sita])).rows[0];
  expect(v).toEqual({ start_fence: "IN", end_fence: "IN" });
  expect((await passes(ids.sita)).map((p) => `${p.kind}:${p.status}`)).toEqual(["MARK_IN:USED", "VISIT_OUT:BLOCKED"]);
});

test("6 · Sita marks out at the office (within range)", async () => {
  const page = pages.sita;
  await contexts.sita.setGeolocation(OFFICE);
  await page.reload();
  await page.locator("form").filter({ hasText: "Where are you marking out from?" }).getByText("Office", { exact: true }).click();
  await page.getByRole("button", { name: "Mark out" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) await dialog.getByRole("button", { name: "Yes, mark out" }).click();
  else await page.getByRole("alertdialog").getByRole("button", { name: "Yes, mark out" }).click({ timeout: 5_000 }).catch(() => undefined);
  await toast(page, /Marked out/);
  expect((await pool.query(`SELECT time_out_fence FROM attendance_records WHERE employee_id = $1`, [ids.sita])).rows[0].time_out_fence).toBe("IN");
  await shot(page, "6-marked-out");
});

test("7 · The owner allows Ravi's mark-in in advance; Ravi marks in from far away once", async ({ browser }) => {
  const page = pages.owner;
  await page.goto("/app/attendance?tab=location");
  const form = page.locator("section").filter({ hasText: "Allow a mark in advance" });
  await form.getByRole("combobox", { name: "Person" }).fill("Ravi");
  await page.getByRole("option", { name: /Ravi Staff/ }).click();
  await form.getByLabel("Which mark").selectOption("MARK_IN");
  await form.getByRole("button", { name: "Allow once today" }).click();
  await toast(page, /Ravi Staff may mark in once today/);
  const ravi = await signedIn(browser, "ravi", mail("ravi"), owner.password, FAR);
  await ravi.goto("/app/attendance");
  await expect(ravi.getByText(/Allowed once by the administrator/)).toBeVisible();
  await ravi.getByText(/^Office$/).first().click();
  await ravi.getByRole("button", { name: "Mark in" }).click();
  await toast(ravi, /Marked in/);
  expect(await passes(ids.ravi)).toEqual([{ kind: "MARK_IN", status: "USED" }]);
});

test("8 · Team daily log: hours available / utilised / unutilised and the Exception report download (Team Lead)", async ({ browser }) => {
  const page = await signedIn(browser, "lead", mail("lead"), owner.password);
  pages.lead = page;
  await page.goto("/app/timesheet?tab=log");
  const card = page.locator("section").filter({ hasText: "Hours: available, utilised & unutilised" });
  await expect(card).toBeVisible();
  for (const h of ["Available", "Utilised", "Unutilised"]) await expect(card.getByRole("columnheader", { name: h, exact: true }).first()).toBeVisible();
  await expect(card.locator("tr").filter({ hasText: "Sita" })).toContainText("2");
  await shot(page, "8-hours");
  // Since 18 Dec 2026 (S.No. 195) the link opens the one Exception report; its Excel downloads there.
  await page.getByRole("main").getByRole("link", { name: "Exception report", exact: true }).click();
  await page.waitForURL(/\/app\/exceptions/);
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), page.getByRole("link", { name: "Full report (Excel)" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.xlsx$/);
});

test("9 · Exception reports: the lead sees the location rows; staff have no such menu", async () => {
  const page = pages.lead;
  await page.goto("/app/exceptions?tab=location");
  await expect(page.getByText(/Mark in \(allowed once by admin\)/).first()).toBeVisible();
  await shot(page, "9-exceptions-location");
  const sita = pages.sita;
  await sita.goto("/app/attendance");
  await expect(sita.getByRole("link", { name: "Exception reports" })).toHaveCount(0);
  await expect(sita.getByRole("link", { name: "Location permissions" })).toHaveCount(0);
});

test("10 · Employee page: Careers rights (Upload resumes) are in the rights section", async () => {
  const page = pages.owner;
  await page.goto(`/app/employees/${ids.sita}`);
  await expect(page.getByText("Upload resumes").first()).toBeVisible();
  await shot(page, "10-rights");
});

test("11 · Easy to find: admins see a notice on Attendance when someone waits; Settings lists clients with no location", async () => {
  const page = pages.owner;
  await pool.query(`UPDATE geofence_passes SET status = 'PENDING', reason = 'Check-out from the road, client closed early', requested_at = now() WHERE employee_id = $1 AND kind = 'VISIT_OUT'`, [ids.sita]);
  await page.goto("/app/attendance");
  await expect(page.getByText(/1 person asks to mark attendance away from the set location/)).toBeVisible();
  await page.getByRole("link", { name: "Decide now" }).click();
  await page.waitForURL(/tab=location/);
  const row = page.locator("li[data-pass-row]").filter({ hasText: "Client check-out" });
  await row.getByRole("button", { name: "Don't allow" }).click();
  await toast(page, /Not allowed\. Sita Staff has been told/);
  await seedClient(org, `No Location Co ${run}`);
  await page.goto("/app/settings?tab=locations");
  const card = page.locator("section").filter({ hasText: "Active clients without a location" });
  await expect(card.getByRole("link", { name: `No Location Co ${run}` })).toBeVisible();
  await expect(card.getByRole("link", { name: CLIENT })).toHaveCount(0);
  await shot(page, "11-settings-missing");
});
