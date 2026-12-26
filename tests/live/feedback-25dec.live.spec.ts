import { execSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the round of 25 Dec 2026 (tracker S.No. 212–234) in a throw-away @e2e.invalid firm
// (`npm run test:e2e:cleanup` removes it). LIVE_SWEEP = a command that runs the 15-minute job now.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec25 Firm ${run}`, email: `dec25-${run}@e2e.invalid`, password: "Dec25-Pass-12345" };
const mail = (k: string) => `dec25-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec25";
const CLIENT = `Vision Mart ${run}`, LOOSE = `Loose Client ${run}`;
const SECRET = "Gst#Secret-778";
const now = new Date(Date.now() + 5.5 * 3600_000);
const iso = (n = 0) => new Date(now.getTime() + n * 86_400_000).toISOString().slice(0, 10);
const month = iso().slice(0, 7);
/** The next working day (not Sunday), at least `n` days ahead. */
const workday = (n: number) => { let k = n; while (new Date(`${iso(k)}T00:00:00Z`).getUTCDay() === 0) k++; return iso(k); };

test.describe.configure({ mode: "default", timeout: 110_000 });
test.use({ actionTimeout: 20_000 });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows as R[];
let org = "", clientId = "", looseId = "";
const emp: Record<string, string> = {};
const pages: Record<string, Page> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string) {
  const state = `test-results/auth/${run}-${who}.json`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(existsSync(state) ? { storageState: state } : {}) });
  const page = watch(await context.newPage(), who);
  if (existsSync(state)) {
    await page.goto("/app");
    if (!page.url().includes("/login")) return page;
  }
  await page.goto("/login");
  await page.getByLabel("Login ID or email").fill(email);
  await page.locator("#password").fill(owner.password);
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
const noOverflow = async (p: Page, what: string) => expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), what).toBeLessThanOrEqual(2);
const row = (p: Page, name = CLIENT) => p.getByRole("row", { name: new RegExp(name) });

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

// A firm with Sita (staff) → Mohan → Bala, and Tara leading the client. A hook, so that every check can run on its own.
test.beforeAll(async ({ browser }) => {
  test.setTimeout(280_000);
  mkdirSync(SHOTS, { recursive: true });
  const found = async () => (await q<{ id: string }>(`SELECT m.organization_id AS id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email]))[0]?.id ?? "";
  org = await found();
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
    org = await found();
    await pool.query(`UPDATE organizations SET licensed_user_limit = 10 WHERE id = $1`, [org]);
    const { ids } = await seedTeam(owner.email, [
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", reportsTo: "mohan", salary: 30000 },
      { key: "mohan", name: "Mohan Mid", email: mail("mohan"), role: "SENIOR", reportsTo: "bala", salary: 50000 },
      { key: "bala", name: "Bala Boss", email: mail("bala"), role: "SENIOR", salary: 70000 },
      { key: "tara", name: "Tara Lead", email: mail("tara"), role: "SENIOR", reportsTo: "bala", salary: 60000 },
    ]);
    const c = await seedClient(org, CLIENT), loose = await seedClient(org, LOOSE);
    await pool.query(`INSERT INTO team_allocations (id, organization_id, client_id, employee_id, start_date, status, frequency, resource_type, reports_to_employee_id, team_leader_employee_id, created_at, updated_at)
      VALUES (gen_random_uuid(), $1, $2, $3, '2026-04-01', 'ACTIVE', 'DAILY', 'Dedicated', $4, $4, now(), now())`, [org, c, ids.sita, ids.tara]);
    await pool.query(`UPDATE employees SET attendance_profile = 'ONSITE', site_name = $2 WHERE id = $1`, [ids.sita, CLIENT]);
    await pool.query(`INSERT INTO client_compliances (id, client_id, compliance_item_id, created_at) SELECT gen_random_uuid(), $1, i.id, now() FROM compliance_items i WHERE i.organization_id IS NULL AND i.code = ANY($2)`,
      [c, ["GSTR1", "GSTR3B", "LUT", "IEC", "ADVTAX", "TAR", "EINV", "ITRAUD", "TDSRET140", "AOC4", "DIRKYC"]]);
    await pool.query(`INSERT INTO client_compliances (id, client_id, compliance_item_id, created_at) SELECT gen_random_uuid(), $1, i.id, now() FROM compliance_items i WHERE i.organization_id IS NULL AND i.code = 'GSTR1'`, [loose]);
  }
  for (const e of await q<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE organization_id = $1`, [org])) emp[/dec25-(\w+)-/.exec(e.email)?.[1] ?? "owner"] = e.id;
  clientId = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, CLIENT]))[0].id;
  looseId = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, LOOSE]))[0].id;
  expect((await q(`SELECT 1 FROM client_compliances WHERE client_id = $1`, [clientId])).length).toBeGreaterThan(6);
  pages.owner = await signedIn(browser, "owner", owner.email);
  for (const k of ["sita", "tara", "mohan", "bala"]) pages[k] = await signedIn(browser, k, mail(k));
});

test("client profile: portal logins, weekly timing, holiday list, e-invoice and witnesses (214, 215, 224, 229, 234)", async () => {
  const p = pages.owner;
  await p.goto(`/app/clients/${clientId}?tab=logins`);
  await p.getByRole("button", { name: "Update GST login" }).click();
  await p.getByLabel("Login ID", { exact: true }).fill("vision_gst");
  await p.getByRole("textbox", { name: /^(New p|P)assword$/ }).fill(SECRET);
  await p.getByLabel("Login status").selectOption({ label: "OK" });
  await shot(p, "client-login-form");
  await p.getByRole("button", { name: "Save GST login" }).click();
  await expect(p.getByText("vision_gst")).toBeVisible();
  await expect(p.getByText("Checked", { exact: false }).first()).toBeVisible();
  const [saved] = await q<{ gst_password_encrypted: string }>(`SELECT gst_password_encrypted FROM clients WHERE id = $1`, [clientId]);
  expect(saved.gst_password_encrypted).not.toContain(SECRET);

  // Weekly timing: Monday closes at 14:00, Sunday off.
  await p.getByLabel("Monday closes").fill("14:00");
  await p.getByRole("button", { name: "Save weekly timing" }).click();
  await expect(p.locator("p,li,div").filter({ hasText: /^In force since/ }).last()).toContainText("Mon 09:30–14:00");
  await expect(p.getByText(/Tue–Sat 09:30–18:30, Sun weekly off/).first()).toBeVisible();
  // A planned change keeps the present table in force.
  await p.getByLabel("Monday closes").fill("15:00");
  await p.getByLabel("Effective from").fill(iso(40));
  await p.getByRole("button", { name: "Save weekly timing" }).click();
  await expect(p.getByText("Planned", { exact: true })).toBeVisible();
  await expect(p.locator("p,li,div").filter({ hasText: /^In force since/ }).last()).toContainText("Mon 09:30–14:00");

  await p.getByLabel(/^Holiday( \*)?$/).fill("Founder's day");
  await p.getByLabel(/^From( \*)?$/).first().fill(workday(10));
  await p.getByRole("button", { name: "Add to the list" }).click();
  await expect(p.getByRole("listitem").filter({ hasText: "Founder's day" })).toBeVisible();

  await p.getByLabel("E-invoice applicable").selectOption({ label: "Yes" });
  await p.getByLabel("Applicable from").fill("2026-04-01");
  await p.getByLabel("Witness 1: name and occupation").fill("Asha Rani, Accountant");
  await p.getByLabel("Witness 2: name and occupation").fill("Ravi Kumar, Manager");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await q<{ n: number }>(`SELECT jsonb_array_length(lut_witnesses) AS n FROM clients WHERE id = $1`, [clientId]))[0].n).toBe(2);
  await p.reload();
  await shot(p, "client-logins-tab");
  await p.setViewportSize({ width: 390, height: 850 });
  await p.reload();
  await noOverflow(p, "client logins on a phone");
  await shot(p, "client-logins-phone");
  await p.setViewportSize({ width: 1440, height: 900 });
});

test("GST register: Filed needs the ARN, Hold the reason; the row page opens; the export has no password (212, 214)", async () => {
  const p = pages.owner;
  await p.goto(`/app/trackers?tab=gst&reg=gst&month=${month}`);
  await expect(row(p).first()).toBeVisible();
  await expect(row(p).first()).toContainText("Sita Staff");
  await expect(row(p, LOOSE).first()).toContainText("Not allocated");
  await shot(p, "gst-register");
  const status = p.getByRole("combobox", { name: `Status of ${CLIENT}` }).first();
  if (!(await status.isVisible())) {
    await row(p).first().getByRole("button", { name: /Create task/ }).click();
    await expect(status).toBeVisible();
  }
  await status.selectOption({ label: "Hold" });
  await p.getByLabel(`Reason, ${CLIENT}`).fill("Data not received");
  await shot(p, "gst-hold");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await q(`SELECT 1 FROM compliance_entries WHERE client_id = $1 AND track_status = 'HOLD' AND hold_reason = 'Data not received'`, [clientId])).length).toBe(1);
  await expect(row(p).first()).toContainText("Data not received");
  await status.selectOption({ label: "Filed" });
  await p.getByLabel(new RegExp(`ARN.* of ${CLIENT}`)).fill("AA0712260011111");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await q(`SELECT 1 FROM compliance_entries WHERE client_id = $1 AND filing_reference = 'AA0712260011111' AND filed_on IS NOT NULL`, [clientId])).length).toBe(1);
  // Marked Filed by mistake: back to Hold, then Filed again.
  await expect(row(p).first()).toContainText("AA0712260011111");
  await status.selectOption({ label: "Hold" });
  await p.getByLabel(`Reason, ${CLIENT}`).fill("Filed by mistake");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row(p).first()).toContainText("Filed by mistake");
  await expect(row(p).first()).not.toContainText("AA0712260011111");
  await status.selectOption({ label: "Filed" });
  await p.getByLabel(new RegExp(`ARN.* of ${CLIENT}`)).fill("AA0712260011111");
  await p.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row(p).first()).toContainText("AA0712260011111");
  const x = await p.request.get(`/app/trackers/export?tab=gst&reg=gst&month=${month}`);
  expect(x.status()).toBe(200);
  const text = Object.entries(unzipSync(new Uint8Array(await x.body()))).filter(([n]) => n.endsWith(".xml")).map(([, b]) => strFromU8(b)).join("");
  expect(text).toContain(CLIENT);
  expect(text).toContain("AA0712260011111");
  for (const hidden of [SECRET, "vision_gst"]) expect(text.includes(hidden), "a login in the Excel").toBe(false);
  await p.getByRole("link", { name: new RegExp(CLIENT) }).first().click();
  await expect(p.getByLabel("ARN", { exact: true })).toHaveValue("AA0712260011111");
  await shot(p, "gst-row-page");
});

test("passwords: the allocated person shows them, the view is logged; others cannot (214)", async () => {
  const s = pages.sita;
  await s.goto(`/app/trackers?tab=gst&reg=gst&month=${month}`);
  await expect(s.getByText(SECRET)).toHaveCount(0);
  await s.getByRole("button", { name: `Show GST password of ${CLIENT}` }).first().click();
  await expect(s.getByText(SECRET).first()).toBeVisible();
  await shot(s, "password-shown");
  await expect.poll(async () => (await q(`SELECT 1 FROM audit_logs a JOIN users u ON u.id = a.actor_user_id WHERE a.organization_id = $1 AND u.email = $2 AND a.action ILIKE '%password%'`, [org, mail("sita")])).length).toBeGreaterThan(0);
  await pages.mohan.goto(`/app/clients/${clientId}?tab=logins`);
  await expect(pages.mohan.getByRole("button", { name: `Show GST password of ${CLIENT}` })).toHaveCount(0);
  await s.goto(`/app/clients/${clientId}?tab=logins`);
  await expect(s.getByRole("button", { name: "Save weekly timing" })).toHaveCount(0);
  await shot(s, "client-logins-staff");
});

test("every register opens on desktop and phone, and exports (212–225)", async () => {
  test.setTimeout(240_000);
  const p = pages.owner;
  const regs: [string, string][] = JSON.parse(process.env.REGS ?? "[]");
  const list: [string, string][] = regs.length ? regs : [["gst", "gst"], ["gst", "einvoice"], ["gst", "refund"], ["gst", "lut"], ["tds", "tdsret"], ["tds", "tdsdemand"], ["itr", "itr"], ["itr", "advtax"], ["itr", "itdemand"], ["itr", "trust"], ["audit", "audit"], ["roc", "roc"], ["iec", "iec"]];
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 850 });
    for (const [tab, reg] of list) {
      await p.goto(`/app/trackers?tab=${tab}&reg=${reg}`);
      if (reg !== "iec") await expect(p.getByRole("navigation", { name: "Tracker" }), `${tab}/${reg}`).toBeVisible();
      await expect(p.getByText("Total", { exact: true }).first()).toBeVisible();
      await noOverflow(p, `${reg} ${width}`);
      await shot(p, `reg-${reg}-${width}`);
      if (width === 1440) expect((await p.request.get(`/app/trackers/export?tab=${tab}&reg=${reg}`)).status(), reg).toBe(200);
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
});

test("client office closed: Sita asks with a proof, only Tara sees it and approves; the register shows Client holiday (229)", async () => {
  const s = pages.sita, t = pages.tara;
  await s.goto("/app/attendance");
  await s.getByRole("button", { name: /Client office closed today/ }).click();
  await expect(s.getByLabel(/^Client( \*)?$/)).toHaveValue(clientId);
  await expect(s.getByLabel("Send request to")).toHaveValue(emp.tara);
  await s.getByLabel(/^Reason( \*)?$/).first().fill("Factory closed for maintenance");
  await s.getByLabel("Proof (optional)").setInputFiles({ name: "notice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF") });
  await shot(s, "closed-form");
  await s.getByRole("button", { name: "Send for approval" }).click();
  await expect(s.getByText(/Your client holiday request for today is waiting/)).toBeVisible();
  await pages.mohan.goto("/app/notifications?tab=requests");
  await expect(pages.mohan.getByRole("button", { name: "Approve client holiday" })).toHaveCount(0);
  await t.goto("/app");
  await expect(t.getByText(/1 request\b.*waiting for your decision/)).toBeVisible();
  await shot(t, "dashboard-banner");
  await t.goto("/app/notifications?tab=requests");
  await expect(t.getByText("Factory closed for maintenance")).toBeVisible();
  const proof = await t.getByRole("link", { name: "View proof" }).getAttribute("href");
  expect((await t.request.get(proof!, { maxRedirects: 0 })).status()).toBeLessThan(400);
  expect((await pages.mohan.request.get(proof!, { maxRedirects: 0 })).status()).toBe(404);
  await shot(t, "closed-decision");
  await t.getByRole("button", { name: "Approve client holiday" }).click();
  await expect.poll(async () => (await q(`SELECT 1 FROM attendance_requests WHERE organization_id = $1 AND kind = 'CLIENT_HOLIDAY' AND status = 'APPROVED'`, [org])).length).toBe(1);
  await s.goto("/app/attendance");
  await expect(s.getByText(/Today is a client holiday/)).toBeVisible();
  await shot(s, "closed-approved");
  await pages.owner.goto("/app/attendance?tab=team&status=CLIENT_HOLIDAY");
  await expect(row(pages.owner, "Sita")).toContainText("Client holiday");
  await shot(pages.owner, "register-client-holiday");
  expect((await pages.owner.request.get(`/app/attendance/export?from=${iso()}&to=${iso()}`)).status()).toBe(200);
});

test("Tara gives other work instead of the holiday (229)", async () => {
  const s = pages.sita, t = pages.tara, day = workday(3);
  await pool.query(`INSERT INTO attendance_requests (id, organization_id, employee_id, kind, request_date, reason, in_advance, status, client_id, approver_employee_id, approver_since, created_at, updated_at)
    VALUES (gen_random_uuid(), $1, $2, 'CLIENT_HOLIDAY', $3::date, 'Stock taking', true, 'PENDING', $4, $5, now(), now(), now()) ON CONFLICT DO NOTHING`, [org, emp.sita, day, clientId, emp.tara]);
  await t.goto("/app/attendance?tab=requests");
  await t.getByRole("button", { name: "Give other work" }).click();
  await t.getByLabel("Where should they work instead?").fill("Main office");
  await t.getByRole("button", { name: "Give this work" }).click();
  await expect(t.getByText("Stock taking")).toHaveCount(0);
  await s.goto("/app/attendance?tab=requests");
  await expect(s.getByText("Other work given: Main office")).toBeVisible();
});

test("a leave request follows the client to its senior, only they see it, and it moves up when not acted on (231, 233)", async () => {
  const s = pages.sita;
  await s.goto("/app/attendance?tab=leave");
  await expect(s.getByText("Who decides this").first()).toBeVisible();
  await expect(s.getByLabel("Send request to").first()).toHaveValue(emp.mohan);
  await s.getByLabel("Work for client").first().selectOption({ label: CLIENT });
  await expect(s.getByLabel("Send request to").first()).toHaveValue(emp.tara);
  await s.getByLabel(/^From( \*)?$/).first().fill(workday(6));
  await s.getByLabel("Reason").first().fill("Family function");
  await shot(s, "leave-form");
  await s.getByRole("button", { name: "Request leave" }).click();
  await expect(s.getByText("With Tara Lead").first()).toBeVisible();
  await pages.mohan.goto("/app/attendance?tab=leave");
  await expect(pages.mohan.getByText("Family function")).toHaveCount(0);
  await pages.mohan.goto("/app/attendance?tab=requests");
  await expect(pages.mohan.getByText(/With other seniors/)).toHaveCount(0); // not shown at all since 26 Dec 2026
  await pages.tara.goto("/app/attendance?tab=leave");
  await expect(pages.tara.getByText("Family function")).toBeVisible();
  await shot(pages.tara, "leave-to-decide");
  test.skip(!process.env.LIVE_SWEEP, "LIVE_SWEEP not given");
  await pool.query(`UPDATE leave_requests SET approver_since = now() - interval '5 days' WHERE organization_id = $1 AND status = 'PENDING'`, [org]);
  execSync(process.env.LIVE_SWEEP!, { timeout: 90_000 });
  await expect.poll(async () => (await q<{ a: string }>(`SELECT approver_employee_id AS a FROM leave_requests WHERE organization_id = $1 AND status = 'PENDING'`, [org]))[0]?.a, { timeout: 40_000 }).toBe(emp.bala);
  await pages.tara.reload();
  await expect(pages.tara.getByText("Family function")).toHaveCount(0);
  await pages.bala.goto("/app/notifications?tab=requests");
  await expect(pages.bala.getByText("Moved up 1 level")).toBeVisible();
  await shot(pages.bala, "leave-moved-up");
  await pages.bala.getByRole("button", { name: "Approve", exact: true }).first().click();
  await expect.poll(async () => (await q(`SELECT 1 FROM leave_requests WHERE organization_id = $1 AND status = 'APPROVED'`, [org])).length).toBe(1);
});

test("a missing EOD is with the immediate senior and moves one level up (230)", async () => {
  test.skip(!process.env.LIVE_SWEEP, "LIVE_SWEEP not given");
  let k = -1; while (new Date(`${iso(k)}T00:00:00Z`).getUTCDay() === 0) k--;
  const day = iso(k);
  await pool.query(`INSERT INTO attendance_records (id, organization_id, employee_id, attendance_date, time_in, time_out, status, work_location, scheduled_start, scheduled_end, created_at, updated_at)
    VALUES (gen_random_uuid(), $1, $2, $3::date, ($3::date + time '09:30') AT TIME ZONE 'Asia/Kolkata', ($3::date + time '18:30') AT TIME ZONE 'Asia/Kolkata', 'PRESENT', 'OFFICE', '09:30', '18:30', now(), now()) ON CONFLICT DO NOTHING`, [org, emp.sita, day]);
  await pool.query(`INSERT INTO daily_plans (id, organization_id, employee_id, plan_date, plan_submitted_at, eod_flagged_at, eod_level_at, eod_told_employee_id, created_at, updated_at)
    VALUES (gen_random_uuid(), $1, $2, $3::date, now() - interval '3 days', now() - interval '3 days', now() - interval '3 days', $4, now(), now()) ON CONFLICT DO NOTHING`, [org, emp.sita, day, emp.mohan]);
  const told = async () => (await q<{ a: string }>(`SELECT eod_told_employee_id AS a FROM daily_plans WHERE employee_id = $1 AND plan_date = $2::date`, [emp.sita, day]))[0]?.a;
  if ((await told()) === emp.mohan) execSync(process.env.LIVE_SWEEP!, { timeout: 90_000 });
  await expect.poll(told, { timeout: 40_000 }).toBe(emp.bala);
  expect((await q(`SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.organization_id = $1 AND n.type = 'daily_plan.eod_level_up' AND u.email = $2`, [org, mail("bala")])).length).toBe(1);
  await pages.bala.goto("/app");
  await shot(pages.bala, "eod-level-up");
});

test("salary advance: only the administrator sees it, not the seniors (232)", async () => {
  const s = pages.sita;
  await s.goto("/app/payroll");
  if (!(await q(`SELECT 1 FROM advance_requests WHERE organization_id = $1`, [org])).length) {
    await s.getByLabel("Advance needed (₹)").fill("6000");
    await s.getByLabel("Deduct from my salary every month (₹)").fill("2000");
    await s.getByLabel("Reason").last().fill("Medical expenses 25");
    await s.getByRole("button", { name: /advance/i }).last().click();
    await expect.poll(async () => (await q(`SELECT 1 FROM advance_requests WHERE organization_id = $1`, [org])).length).toBe(1);
  }
  for (const k of ["mohan", "bala", "tara"]) {
    await pages[k].goto("/app/notifications?tab=requests");
    await expect(pages[k].getByText("Medical expenses 25")).toHaveCount(0);
  }
  expect((await q(`SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.organization_id = $1 AND n.type ILIKE '%advance%' AND u.email = ANY($2)`, [org, [mail("mohan"), mail("bala"), mail("tara")]])).length).toBe(0);
  await pages.owner.goto("/app/notifications?tab=requests");
  await expect(pages.owner.getByText("Medical expenses 25").first()).toBeVisible();
  await shot(pages.owner, "advance-admin");
});

test("reports, settings, rules, GST year on the client page and phones (212, 227, 229)", async () => {
  const p = pages.owner;
  await p.goto("/app/exceptions?tab=clients");
  await expect(row(p, LOOSE)).toContainText("Not allocated");
  await shot(p, "exception-clients");
  await p.goto(`/app/exceptions?tab=holidays&from=${iso(-2)}&to=${iso(30)}`);
  await expect(p.getByText("Founder's day")).toBeVisible();
  await expect(p.getByText("Factory closed for maintenance")).toBeVisible();
  await shot(p, "exception-holidays");
  for (const tab of ["clients", "holidays", "all"]) expect((await p.request.get(`/app/exceptions/export?tab=${tab}&from=${iso(-2)}&to=${iso(30)}`)).status(), tab).toBe(200);
  await p.goto("/app/settings?tab=policy");
  await expect(p.getByLabel(/Request not decided: move one level up/)).toHaveValue("240");
  await expect(p.getByLabel(/EOD not filed: move one level up/)).toHaveValue("120");
  await p.goto("/app/rules");
  await expect(p.getByText(/every request goes to one senior/)).toBeVisible();
  await p.goto(`/app/clients/${clientId}`);
  await expect(p.getByText(/GST returns of the year/)).toBeVisible();
  await expect(p.getByText("Filed, task still open")).toBeVisible();
  await expect(p.getByRole("link", { name: "Filed" }).first()).toBeVisible();
  await shot(p, "client-overview");
  await pages.owner.goto(`/app/clients/${looseId}`);
  await p.goto(`/app/payroll?tab=team&month=${month}`);
  await expect(p.getByText("Sita Staff").first()).toBeVisible();
  for (const [who, url] of [["sita", "/app/attendance"], ["sita", "/app/attendance?tab=requests"], ["sita", "/app/attendance?tab=leave"], ["tara", "/app/notifications?tab=requests"], ["owner", "/app/exceptions?tab=clients"]] as const) {
    const x = pages[who];
    await x.setViewportSize({ width: 390, height: 850 });
    await x.goto(url);
    await noOverflow(x, `${who} ${url}`);
    await shot(x, `phone-${who}-${url.replace(/\W+/g, "-")}`);
  }
});
