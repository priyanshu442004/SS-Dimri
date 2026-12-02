import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { strFromU8, unzipSync } from "fflate";
import { disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 1 Dec 2026 round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`): Careers open positions, and the attendance day flow
// (Mark in → Lunch → Mark out, mark-out place, "leaving early?" dialog).
// The firm's office hours are set around the time of the run, so it works at any hour.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec01 Firm ${run}`, email: `dec01-${run}@e2e.invalid`, password: "Dec01-Pass-12345" };
const mail = (k: string) => `dec01-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec01";

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
let positionId = "";
let draftId = "";
const alpha = `Alpha Traders ${run}`;
const beta = `Beta Industries ${run}`;
const pages: Record<string, Page> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept()); // the browser's own "Are you sure?" boxes
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string) {
  const ctx = await browser.newContext({ permissions: ["geolocation"], geolocation: { latitude: 28.6304, longitude: 77.1425 } });
  const page = watch(await ctx.newPage(), who);
  await page.goto("/login");
  await page.getByLabel("Login ID or email").fill(email);
  await page.locator("#password").fill(password);
  // The live site allows 5 sign-ins a minute: wait it out and try again.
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
/** The page shows "Page not found" (streamed pages answer 200 and then show it). */
async function notFoundFor(page: Page, path: string) {
  const p = await page.context().newPage();
  await p.goto(path);
  await expect(p.getByText("Page not found").first()).toBeVisible();
  await p.close();
}
const toast = (page: Page, text: RegExp) => expect(page.getByText(text).first()).toBeVisible();
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

async function resumePdf(browser: Browser, html: string) {
  const p = await (await browser.newContext()).newPage();
  await p.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial;font-size:11pt;margin:30px} h1{font-size:26pt}</style></head><body>${html}</body></html>`);
  const buf = await p.pdf({ format: "A4" });
  await p.context().close();
  return buf;
}

/** "HH:MM" for now (IST) + `delta` minutes. */
function istPlus(delta: number) {
  // Never before 00:00 of today (a run just after midnight).
  const midnight = Math.floor((Date.now() + 5.5 * 3600_000) / 86_400_000) * 86_400_000;
  const d = new Date(Math.max(midnight, Date.now() + 5.5 * 3600_000 + delta * 60_000));
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

test.afterAll(async () => { await disconnectRules(); await pool.end(); });

test("setup: firm, lead + two staff, two clients, office hours around now", async ({ browser }) => {
  const nowMin = (new Date(Date.now() + 5.5 * 3600_000).getUTCHours()) * 60 + new Date(Date.now() + 5.5 * 3600_000).getUTCMinutes();
  test.skip(nowMin < 1 || nowMin > 21 * 60, "Needs the day's hours to fit before midnight IST");
  if (process.env.LIVE_RUN) {
    // Reuse this run's firm (only @e2e.invalid data).
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
    const emp = await pool.query<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE email = ANY($1)`, [["lead", "a", "b"].map(mail)]);
    for (const k of ["lead", "a", "b"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
    // A fresh start for this run's checks.
    await pool.query(`DELETE FROM resume_submissions WHERE organization_id = $1`, [org]);
    await pool.query(`DELETE FROM job_openings WHERE organization_id = $1`, [org]);
    await pool.query(`DELETE FROM notifications WHERE organization_id = $1`, [org]);
    await pool.query(`DELETE FROM client_visits WHERE organization_id = $1`, [org]);
    await pool.query(`DELETE FROM attendance_records WHERE organization_id = $1`, [org]);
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
    { key: "lead", name: "Lata Lead", email: mail("lead"), role: "MANAGER", salary: 40000 },
    { key: "a", name: "Asha Staff", email: mail("a"), role: "STAFF", reportsTo: "lead", salary: 25000 },
    { key: "b", name: "Bina Staff", email: mail("b"), role: "STAFF", reportsTo: "lead", salary: 22000 },
  ]);
  org = team.org;
  ids = team.ids;
  await seedClient(org, alpha);
  await seedClient(org, beta);
  }
  // Day: started 5 min ago, ends in 2 h; half day before +1 h; absent cut-off in 90 min; lunch now.
  await pool.query(`INSERT INTO attendance_policies (id, organization_id, updated_at) VALUES (gen_random_uuid(), $1, now()) ON CONFLICT (organization_id) DO NOTHING`, [org]);
  await pool.query(
    `UPDATE attendance_policies SET office_start = $2, reporting_grace_until = $3, lunch_start = $4, lunch_end = $5, half_day_if_leaving_before = $6, office_end = $7,
       leaving_grace_until = $8, auto_absent_at = $9, mark_out_reminder_at = $10, morning_plan_by = $11 WHERE organization_id = $1`,
    [org, istPlus(-5), istPlus(10), istPlus(0), istPlus(30), istPlus(60), istPlus(120), istPlus(135), istPlus(90), istPlus(150), istPlus(60)]);
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.a = await signedIn(browser, "asha", mail("a"), owner.password);
});

// ---------------------------------------------------------------- Careers: open positions
// Superseded on 2 Dec 2026 by careers-flow.live.spec.ts (resumes are uploaded only from a position).

test.skip("careers 1: admin creates and publishes a position (salary range, JD text and JD file)", async ({ browser }) => {
  const page = pages.owner;
  await page.goto("/app/careers?tab=positions");
  await expect(page.getByText("No open positions yet")).toBeVisible();
  await page.getByRole("link", { name: "New position" }).click();
  await page.waitForURL(/\/app\/careers\/positions\/new/);
  await page.getByLabel("Position / job title").fill("GST Executive");
  await page.getByLabel("Designation").fill("Executive");
  await page.getByText("Salary range", { exact: true }).click();
  await page.getByLabel("From (₹)").fill("25000");
  await page.getByLabel("To (₹)").fill("35k");
  await expect(page.getByText("₹25,000 – ₹35,000 a month")).toBeVisible();
  await page.getByLabel("Job description (JD)").fill("GST returns (GSTR-1, GSTR-3B), reconciliation with books, client coordination.\nExperience: 1–3 years.");
  const jd = await resumePdf(browser, "<h1>JD: GST Executive</h1><p>Returns, reconciliations.</p>");
  await page.locator('input[name="jd"]').setInputFiles({ name: "JD GST Executive.pdf", mimeType: "application/pdf", buffer: jd });
  await expect(page.getByText("JD GST Executive.pdf")).toBeVisible();
  await shot(page, "c1-new-position");
  await page.getByRole("button", { name: "Create position" }).click();
  await page.waitForURL(/\/app\/careers\/positions\/[0-9a-f-]{36}\?saved=published/);
  positionId = page.url().match(/positions\/([0-9a-f-]{36})/)![1];
  await expect(page.getByText(/Position created and published/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "GST Executive" })).toBeVisible();
  await expect(page.getByText("₹25,000 – ₹35,000 a month").first()).toBeVisible();
  await expect(page.getByRole("link", { name: /JD GST Executive\.pdf/ })).toBeVisible();
  await shot(page, "c1-position-admin");

  // A draft with salary not specified: only administrators see it.
  await page.goto("/app/careers/positions/new");
  await page.getByLabel("Position / job title").fill("Article Assistant");
  await page.getByLabel("Designation").fill("Article Trainee");
  await page.getByLabel("Job description (JD)").fill("Audit support and tax filings for clients.");
  await page.getByLabel(/Publish now/).uncheck();
  await page.getByRole("button", { name: "Create position" }).click();
  await page.waitForURL(/saved=draft/);
  draftId = page.url().match(/positions\/([0-9a-f-]{36})/)![1];
  await expect(page.getByText(/Saved as a draft/)).toBeVisible();
  await expect(page.getByText("Not specified").first()).toBeVisible();
  await page.goto("/app/careers?tab=positions");
  await expect(page.getByRole("link", { name: /GST Executive/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Article Assistant/ })).toContainText("Draft (not published)");
});

test.skip("careers 2: the team is notified, sees only published positions, opens the details and the JD", async () => {
  const page = pages.a;
  await page.goto("/app/notifications");
  await expect(page.getByText("Open position: GST Executive").first()).toBeVisible();
  await page.goto("/app/careers");
  // Team members land on Open positions.
  await expect(page.getByRole("link", { name: /Open positions/ })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: /GST Executive/ })).toBeVisible();
  await expect(page.getByText("Article Assistant")).toHaveCount(0);
  await shot(page, "c2-staff-positions");
  await page.getByRole("link", { name: /GST Executive/ }).click();
  await page.waitForURL(new RegExp(`/positions/${positionId}`));
  await expect(page.getByText("Executive", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/reconciliation with books/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Edit" })).toHaveCount(0);
  const jdHref = await page.getByRole("link", { name: /JD GST Executive\.pdf/ }).getAttribute("href");
  const jd = await page.request.get(jdHref!, { maxRedirects: 0 });
  expect([302, 303, 307]).toContain(jd.status()); // redirected to the file
  await notFoundFor(page, `/app/careers/positions/${draftId}`);
  const p = await page.context().newPage();
  await p.goto("/app/careers/positions/new");
  await p.waitForURL(/\/app\/no-access/); // only administrators create positions
  await p.close();
});

test.skip("careers 3: upload against the position — shared by someone else (name, mobile, address, other)", async ({ browser }) => {
  const page = pages.a;
  await page.goto(`/app/careers/positions/${positionId}`);
  await expect(page.getByText("For the position")).toBeVisible();
  const email = `ravi.kumar-${run}@e2e.invalid`;
  await page.locator("#resume").setInputFiles({ name: "Ravi Kumar CV.pdf", mimeType: "application/pdf", buffer: await resumePdf(browser, `<h1>Ravi Kumar</h1><p>${email} · +91 98111 55667</p><p>GST, TDS</p>`) });
  await expect(page.getByText(email, { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("Candidate's name")).toHaveValue("Ravi Kumar");
  await expect(page.getByText(/sees this candidate as referred by you, Asha Staff/)).toBeVisible();
  await page.getByRole("checkbox", { name: /Is this resume shared by someone else/ }).check();
  await page.getByPlaceholder("Who shared the resume").fill("Mohan Gupta");
  await page.getByPlaceholder("10-digit mobile").fill("12345");
  await page.getByRole("button", { name: "Upload & email candidate" }).click();
  await expect(page.getByText("Enter their mobile number (10 digits)").first()).toBeVisible();
  await page.getByPlaceholder("10-digit mobile").fill("98765 43210");
  await page.getByPlaceholder("City / area or full address").fill("Karol Bagh, Delhi");
  await page.getByPlaceholder(/email, relation/).fill("Friend of the candidate; mohan@e2e.invalid");
  await shot(page, "c3-upload-shared");
  await page.getByRole("button", { name: "Upload & email candidate" }).click();
  await toast(page, /Resume saved/);
  await expect(page.getByRole("cell", { name: /Ravi Kumar/ })).toBeVisible();
  await expect(page.getByText(/Shared by someone else · 9876543210/)).toBeVisible();

  // From the Careers page: the position must be chosen; this one is the uploader's own referral.
  await page.goto("/app/careers?tab=mine");
  const email2 = `neha.verma-${run}@e2e.invalid`;
  await page.locator("#resume").setInputFiles({ name: "Neha.pdf", mimeType: "application/pdf", buffer: await resumePdf(browser, `<h1>Neha Verma</h1><p>${email2}</p>`) });
  await expect(page.getByText(email2, { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Upload & email candidate" }).click();
  await expect(page.getByText("Choose the position this candidate is for", { exact: true }).first()).toBeVisible();
  await page.locator("select").filter({ hasText: "Choose the position" }).selectOption({ label: "GST Executive — Executive" });
  await page.getByRole("button", { name: "Upload & email candidate" }).click();
  await toast(page, /Resume saved/);
  const item = page.locator("li").filter({ hasText: "Neha Verma" });
  await expect(item).toContainText("GST Executive");
  await expect(item).toContainText("(self)");
  await shot(page, "c3-my-uploads");
});

test.skip("careers 4: admin sees position + referral in the register, panel, filter and Excel; closes and removes", async () => {
  const page = pages.owner;
  await page.goto("/app/notifications");
  await expect(page.getByText("New resume: Ravi Kumar for GST Executive").first()).toBeVisible();
  await page.goto(`/app/careers?position=${positionId}`);
  const row = page.locator("tr").filter({ hasText: "Ravi Kumar" });
  await expect(row).toContainText("GST Executive");
  await expect(row).toContainText("Mohan Gupta");
  await expect(row).toContainText("9876543210");
  await expect(row).toContainText("Uploaded by Asha Staff");
  await expect(page.locator("tr").filter({ hasText: "Neha Verma" })).toContainText("Team member (self)");
  await shot(page, "c4-register");
  await row.getByRole("link", { name: /Ravi Kumar/ }).click();
  const panel = page.getByRole("dialog", { name: "Ravi Kumar" });
  await expect(panel.getByText("Contact of the person who shared it")).toBeVisible();
  await expect(panel.getByRole("link", { name: "9876543210" })).toBeVisible();
  await expect(panel.getByText("Karol Bagh, Delhi")).toBeVisible();
  await expect(panel.getByText(/Friend of the candidate/)).toBeVisible();
  await expect(panel.getByText(/For GST Executive · Executive/)).toBeVisible();
  await panel.getByText("Show the email that was sent").click();
  await expect(panel.getByText(/for the position of GST Executive\./)).toBeVisible();
  await shot(page, "c4-panel");
  await page.keyboard.press("Escape");

  const xlsx = await page.request.get(`/app/careers/export?position=${positionId}`);
  expect(xlsx.status()).toBe(200);
  const files = unzipSync(new Uint8Array(await xlsx.body()));
  const strings = strFromU8(files["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
  for (const t of ["Position", "Referrer mobile", "Referrer address", "GST Executive", "Mohan Gupta", "9876543210", "Karol Bagh, Delhi"]) expect(strings).toContain(t);

  // The position page shows both resumes; a position with resumes can only be closed.
  await page.goto(`/app/careers/positions/${positionId}`);
  await expect(page.getByText("Resumes for this position (2)")).toBeVisible();
  await page.getByRole("button", { name: "Remove this position" }).click();
  await toast(page, /cannot be removed\. Close it instead/);
  await page.getByRole("button", { name: "Close position" }).click();
  await toast(page, /is closed/);
  // The team no longer sees it.
  await notFoundFor(pages.a, `/app/careers/positions/${positionId}`);
  await pages.a.goto("/app/careers?tab=positions");
  await expect(pages.a.getByText("No open positions right now")).toBeVisible();
  // Edit and reopen.
  await page.goto(`/app/careers/positions/${positionId}/edit`);
  await page.getByLabel("Position / job title").fill("GST Executive (Naraina)");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.waitForURL(/saved=updated/);
  await expect(page.getByRole("heading", { name: "GST Executive (Naraina)" })).toBeVisible();
  await page.getByRole("button", { name: "Open again" }).click();
  await toast(page, /is published/);
  // The draft (no resumes) can be removed.
  await page.goto(`/app/careers/positions/${draftId}`);
  await page.getByRole("button", { name: "Remove this position" }).click();
  await page.waitForURL(/tab=positions/);
  await expect(page.getByText("Article Assistant")).toHaveCount(0);
});

// ---------------------------------------------------------------- Attendance: the day flow

test("attendance 1: before mark-in all three steps show; lunch and mark out are locked", async () => {
  const page = pages.a;
  await page.goto("/app/attendance");
  const flow = page.getByRole("list", { name: "Your day" });
  await expect(flow).toBeVisible();
  await expect(flow.getByText("Mark in", { exact: true }).first()).toBeVisible();
  await expect(flow.getByText(/^Lunch/).first()).toBeVisible();
  await expect(flow.getByText("Opens after you mark in.").first()).toBeVisible();
  await expect(flow.getByText(/Opens after you mark in\. Choose where you are at the end of the day/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start lunch" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Mark out" })).toHaveCount(0);
  await shot(page, "a1-before");
});

test("attendance 2: mark in on a client visit; lunch out and back; then the lunch step greys out", async () => {
  const page = pages.a;
  await page.getByText("Client visit", { exact: true }).click();
  await page.getByRole("combobox", { name: "Client you are visiting" }).fill(alpha);
  await page.getByRole("button", { name: "Mark in" }).click();
  await toast(page, /Marked in/);
  const flow = page.getByRole("list", { name: "Your day" });
  await expect(flow.getByText(`Client visit · ${alpha}`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark in" })).toHaveCount(0);
  await shot(page, "a2-marked-in");
  await page.getByRole("button", { name: "Start lunch" }).click();
  await toast(page, /lunch/i);
  await expect(flow.getByText(/On lunch since/)).toBeVisible();
  await expect(flow.getByText(/marking out also ends your lunch/)).toBeVisible();
  await page.getByRole("button", { name: "Back from lunch" }).click();
  await expect(page.getByRole("button", { name: "Back from lunch" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start lunch" })).toHaveCount(0);
});

test("attendance 3: mark out from the office before the day ends — the dialog asks; No keeps you in, Yes marks out", async () => {
  const page = pages.a;
  await expect(page.getByText("Where are you marking out from?")).toBeVisible();
  await page.locator("form").filter({ hasText: "Where are you marking out from?" }).getByText("Office", { exact: true }).click();
  await page.getByRole("button", { name: "Mark out" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Leaving before your day ends?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Your office time ends at");
  await expect(dialog).toContainText(/early\./);
  await expect(dialog).toContainText(/half day/);
  await expect(dialog).toContainText(/needs your Team Lead's permission/);
  await shot(page, "a3-dialog");
  await dialog.getByRole("button", { name: "No, stay marked in" }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Mark out" })).toBeVisible(); // nothing was marked
  await page.locator("form").filter({ hasText: "Where are you marking out from?" }).getByText("Office", { exact: true }).click();
  await page.getByRole("button", { name: "Mark out" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, mark out" }).click();
  await toast(page, /Marked out/);
  const flow = page.getByRole("list", { name: "Your day" });
  await expect(flow.getByText(`Client visit · ${alpha}`)).toBeVisible(); // mark-in place kept
  await expect(flow.getByText(/· Office · worked/)).toBeVisible();
  await expect(page.getByText("Day complete")).toBeVisible();
  await expect(page.getByRole("button", { name: /Mark (in|out)|Start lunch/ })).toHaveCount(0);
  await shot(page, "a3-day-complete");
  const rec = await pool.query(`SELECT work_location, work_place, time_out_work_location, time_out_work_place, lunch_out_at IS NOT NULL AS lunch FROM attendance_records WHERE employee_id = $1`, [ids.a]);
  expect(rec.rows[0]).toMatchObject({ work_location: "CLIENT_VISIT", work_place: alpha, time_out_work_location: "OFFICE", time_out_work_place: null, lunch: true });
});

test("attendance 4: in at the office, out at another client — saved apart and shown to the Team Lead", async ({ browser }) => {
  const page = await signedIn(browser, "bina", mail("b"), owner.password);
  await page.goto("/app/attendance");
  await page.getByText(/^Office$/).first().click();
  await page.getByRole("button", { name: "Mark in" }).click();
  await toast(page, /Marked in/);
  const form = page.locator("form").filter({ hasText: "Where are you marking out from?" });
  await form.getByText("Client visit", { exact: true }).click();
  await page.getByRole("combobox", { name: "Client you are at" }).fill(beta);
  await page.getByRole("button", { name: "Mark out" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, mark out" }).click();
  await toast(page, /Marked out/);
  await expect(page.getByText(`Client visit · ${beta}`).first()).toBeVisible();
  await expect(page.getByText(`Out: Client visit · ${beta}`)).toBeVisible(); // month table: in and out
  const rec = await pool.query(`SELECT work_location, work_place, time_out_work_location, time_out_work_place FROM attendance_records WHERE employee_id = $1`, [ids.b]);
  expect(rec.rows[0]).toEqual({ work_location: "OFFICE", work_place: null, time_out_work_location: "CLIENT_VISIT", time_out_work_place: beta });

  const lead = await signedIn(browser, "lead", mail("lead"), owner.password);
  await lead.goto("/app/attendance?tab=myteam");
  const binaRow = lead.locator("tr").filter({ hasText: "Bina" });
  await expect(binaRow).toContainText("In: Office");
  await expect(binaRow).toContainText(`Out: Client visit · ${beta}`);
  await expect(lead.locator("tr").filter({ hasText: "Asha" })).toContainText(`In: Client visit · ${alpha}`);
  await shot(lead, "a4-lead-team");
  const xlsx = await pages.owner.request.get(`/app/attendance/export`);
  expect(xlsx.status()).toBe(200);
  const strings = strFromU8(unzipSync(new Uint8Array(await xlsx.body()))["xl/worksheets/sheet1.xml"] ?? new Uint8Array());
  for (const t of ["Mark-out location", "Mark-out client / place", beta, alpha]) expect(strings).toContain(t);
});

test("phone view: the day flow and positions read well on a small screen", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, permissions: ["geolocation"], geolocation: { latitude: 28.63, longitude: 77.14 } });
  const page = watch(await ctx.newPage(), "asha-phone");
  await page.goto("/login");
  await page.getByLabel("Login ID or email").fill(mail("a"));
  await page.locator("#password").fill(owner.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  await page.goto("/app/attendance");
  await expect(page.getByText("Day complete")).toBeVisible();
  await shot(page, "m1-attendance-phone");
  if (positionId) {
    await page.goto(`/app/careers/positions/${positionId}`);
    await expect(page.getByText("Upload candidate resume")).toBeVisible();
    await shot(page, "m2-position-phone");
  }
});

test("no page errors or server errors anywhere", () => {
  expect(problems).toEqual([]);
});
