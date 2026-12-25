import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedTeam } from "../e2e/rules-db";

// Live check (25 Dec 2026, second round): attendance-only people, holiday calendar upload, fixed yearly holidays; in a
// throw-away @e2e.invalid firm (`npm run test:e2e:cleanup` removes it). LIVE_SWEEP = a command that runs the 15-minute job.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Holiday Firm ${run}`, email: `hol-${run}@e2e.invalid`, password: "Hol25-Pass-12345" };
const mail = (k: string) => `hol-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec25b";
const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const yesterday = new Date(Date.now() + 5.5 * 3600_000 - 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: "default", timeout: 110_000 });
test.use({ actionTimeout: 20_000 });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows as R[];
let org = "";
const emp: Record<string, string> = {};
const pages: Record<string, Page> = {};
const problems: string[] = [];

async function signedIn(browser: Browser, who: string, email: string) {
  const state = `test-results/auth/${run}-${who}.json`; // sign-ins are limited to 5 a minute
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(existsSync(state) ? { storageState: state } : {}) });
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  if (existsSync(state)) {
    await page.goto("/app");
    if (!page.url().includes("/login")) return page;
  }
  await page.goto("/login");
  await page.getByLabel("Login ID or email").fill(email);
  await page.locator("#password").fill(owner.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 40_000 });
  await context.storageState({ path: state });
  return page;
}
const sweep = () => execSync(process.env.LIVE_SWEEP!, { timeout: 100_000 });
const dates = async (from: string) => (await q<{ d: string; name: string }>(`SELECT holiday_date::text AS d, name FROM holidays WHERE organization_id = $1 AND holiday_date >= $2::date ORDER BY 1`, [org, from]));
const notes = async (who: string) => (await q<{ type: string; text: string }>(`SELECT n.type, n.title || ' ' || coalesce(n.body, '') AS text FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = $1`, [who]));

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test.beforeAll(async ({ browser }) => {
  test.setTimeout(200_000);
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
    await seedTeam(owner.email, [
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", reportsTo: "mohan", salary: 30000 },
      { key: "ram", name: "Ram Driver", email: mail("ram"), role: "STAFF", reportsTo: "mohan", salary: 20000, restricted: true },
      { key: "mohan", name: "Mohan Lead", email: mail("mohan"), role: "SENIOR", salary: 50000 },
    ]);
  }
  for (const e of await q<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE organization_id = $1`, [org])) emp[/hol-(\w+)-/.exec(e.email)?.[1] ?? "owner"] = e.id;
  pages.owner = await signedIn(browser, "owner", owner.email);
  pages.ram = await signedIn(browser, "ram", mail("ram"));
  pages.sita = await signedIn(browser, "sita", mail("sita"));
});

test("a new firm has the national holidays for the coming years; calendar upload keeps them", async () => {
  expect((await dates("2027-01-01")).map((h) => h.d)).toEqual(expect.arrayContaining(["2027-01-26", "2027-10-02", "2028-08-15", "2029-01-26"]));
  const p = pages.owner;
  await p.goto("/app/attendance?tab=holidays");
  await expect(p.getByText("Every Sunday", { exact: true })).toBeVisible();
  // Excel: the firm's own list of 2026-27.
  await p.getByLabel("Holiday list (Excel or CSV)").setInputFiles({ name: "List.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: readFileSync("tests/fixtures/List_of_Holiday_2026-27.xlsx") });
  await p.getByLabel("New list applies from").fill("2027-01-01");
  await p.getByRole("button", { name: "Upload holiday list" }).click();
  await expect(p.getByText(/Holiday calendar updated for 2026, 2027: 10 holidays/)).toBeVisible();
  expect((await dates("2027-01-01")).map((h) => h.name)).toEqual(expect.arrayContaining(["Holi", "Dussehra", "Republic Day"]));
  // CSV without 26 January (stays) and with 2 October marked Working (office open in 2027 only).
  await p.getByLabel("Holiday list (Excel or CSV)").setInputFiles({ name: "cal.csv", mimeType: "text/csv", buffer: Buffer.from("Date,Holiday Name,Holiday Type\n22-03-2027,Holi,Full Day\n29-10-2027,Diwali,Full Day\n02-10-2027,Gandhi Jayanti,Working\n") });
  await p.getByLabel("New list applies from").fill("2027-01-01");
  await p.getByRole("button", { name: "Upload holiday list" }).click();
  await expect(p.getByText(/updated for 2027: 2 holidays.*1 marked as working day/)).toBeVisible();
  const after = await dates("2027-01-01");
  expect(after.filter((h) => h.d < "2028-01-01").map((h) => h.d)).toEqual(["2027-01-26", "2027-03-22", "2027-10-29"]);
  expect(after.map((h) => h.d)).toContain("2028-10-02");
  await p.reload();
  await expect(p.getByText(/office works in 2027/)).toBeVisible();
  await p.screenshot({ path: `${SHOTS}/holidays-admin.png`, fullPage: true });
  expect((await p.request.get("/app/settings/holidays-template")).status()).toBe(200);
});

test("staff see the calendar but cannot change it", async () => {
  const p = pages.sita;
  await p.goto("/app/attendance?tab=holidays");
  await expect(p.getByText("Diwali")).toBeVisible();
  await expect(p.getByText("Upload holiday list")).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Remove" })).toHaveCount(0);
  expect((await p.request.get("/app/settings/holidays-template")).status()).toBe(404);
  await p.screenshot({ path: `${SHOTS}/holidays-staff.png`, fullPage: true });
});

test("the driver sees attendance only", async () => {
  const p = pages.ram;
  await p.goto("/app/attendance");
  await expect(p.getByRole("link", { name: "My attendance" })).toBeVisible();
  // Without the breadcrumb's Home and the tabs of the page.
  const menu = await p.locator("nav a[href^='/app']").evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute("href")!))].filter((h) => h !== "/app" && !h.includes("?")));
  expect(menu.sort()).toEqual(["/app/attendance", "/app/payroll", "/app/profile", "/app/rules"]);
  await expect(p.getByRole("link", { name: /^Notifications/ })).toHaveCount(0);
  await expect(p.getByText("Please read the")).toHaveCount(0);
  await p.screenshot({ path: `${SHOTS}/driver.png`, fullPage: true });
  await pages.sita.goto("/app/attendance");
  await expect(pages.sita.getByRole("link", { name: /^Notifications \(/ })).toBeVisible();
});

test("a yearly holiday stops the Absent mark; without it both are marked and only the staff member raises alerts", async () => {
  test.skip(!process.env.LIVE_SWEEP, "LIVE_SWEEP not given");
  test.setTimeout(300_000);
  const p = pages.owner;
  const attendance = () => q<{ employee_id: string; status: string }>(`SELECT employee_id, status FROM attendance_records WHERE organization_id = $1 AND attendance_date = $2::date`, [org, today]);
  await pool.query(`UPDATE attendance_policies SET auto_absent_at = '00:01', office_start = '00:00', reporting_grace_until = '00:00' WHERE organization_id = $1`, [org]);
  await p.goto("/app/settings?tab=holidays");
  await p.getByRole("textbox", { name: "Date", exact: true }).fill(today);
  await p.getByRole("textbox", { name: "Holiday", exact: true }).fill("Founders Day");
  await p.getByLabel(/Every year on this date/).check();
  await p.getByRole("button", { name: "Add", exact: true }).click();
  await expect(p.getByText("Founders Day is now a holiday every year on this date.")).toBeVisible();
  // Yesterday both forgot to mark out.
  for (const k of ["ram", "sita"]) await pool.query(`INSERT INTO attendance_records (id, organization_id, employee_id, attendance_date, time_in, status, work_location, scheduled_start, scheduled_end, created_at, updated_at)
    VALUES (gen_random_uuid(), $1, $2, $3::date, ($3::date + time '09:30') AT TIME ZONE 'Asia/Kolkata', 'PRESENT', 'OFFICE', '09:30', '18:30', now(), now()) ON CONFLICT DO NOTHING`, [org, emp[k], yesterday]);
  sweep();
  expect(await attendance()).toEqual([]);

  await p.reload();
  await p.getByRole("listitem").filter({ hasText: "Founders Day" }).filter({ has: p.getByRole("button", { name: "Remove" }) }).first().getByRole("button", { name: "Remove" }).click();
  await expect.poll(async () => (await dates(today)).filter((h) => h.d === today).length).toBe(0);
  expect((await dates(today)).filter((h) => h.name === "Founders Day").length).toBeGreaterThan(0);
  sweep();
  const marked = await attendance();
  for (const k of ["ram", "sita"]) expect(marked.find((r) => r.employee_id === emp[k])?.status, k).toBe("ABSENT");

  expect(await notes(mail("ram"))).toEqual([]);
  const sita = (await notes(mail("sita"))).map((n) => n.type);
  expect(sita).toEqual(expect.arrayContaining(["attendance.auto_absent", "attendance.missed_mark_out"]));
  const seniors = [...(await notes(mail("mohan"))), ...(await notes(owner.email))];
  expect(seniors.some((n) => n.text.includes("Sita Staff"))).toBe(true);
  expect(seniors.filter((n) => n.text.includes("Ram Driver"))).toEqual([]);
});
