import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { extractText } from "unpdf";
import { disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 2 Dec 2026 round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`): the three teams (Backend / Outsourcing / Multi-client visit) from the
// Team Lead's form to the mark-in / mark-out and the day saved; the employee form and settings; a
// whole month's salary for a multi-client visit team member; the Office rules PDF; and (in the real
// SSDA firm, read only, as demo@gmail.com) the assistant finding a client's ITR files.
// The firm's office hours are set around the time of the run, so it works at any hour before 23:20.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec02 Firm ${run}`, email: `dec02-${run}@e2e.invalid`, password: "Dec02-Pass-12345" };
const mail = (k: string) => `dec02-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec02";

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
const alpha = `Alpha Traders ${run}`;
const pages: Record<string, Page> = {};
const problems: string[] = [];
const T: Record<string, string> = {};
let L = 0; // office day length (minutes) for this run

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string) {
  const ctx = await browser.newContext({ permissions: ["geolocation"], geolocation: { latitude: 28.6304, longitude: 77.1425 } });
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
const nowIst = () => { const d = new Date(Date.now() + 5.5 * 3600_000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const rec = async (k: string) => (await pool.query(`SELECT work_location, time_out_work_location, scheduled_start, scheduled_end FROM attendance_records WHERE employee_id = $1 AND time_in IS NOT NULL ORDER BY attendance_date DESC LIMIT 1`, [ids[k]])).rows[0];

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: firm, a Team Lead and four staff, a client, office hours around now", async ({ browser }) => {
  const now = nowIst();
  L = Math.min(120, 23 * 60 + 50 - now);
  test.skip(L < 30, "Needs at least 30 minutes of the day left before midnight IST");
  if (process.env.LIVE_RUN) {
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
    const emp = await pool.query<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE email = ANY($1)`, [["lead", "a", "b", "c", "d"].map(mail)]);
    for (const k of ["lead", "a", "b", "c", "d"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
    await pool.query(`DELETE FROM notifications WHERE organization_id = $1`, [org]);
    await pool.query(`DELETE FROM attendance_records WHERE organization_id = $1 AND attendance_date >= current_date - 1`, [org]);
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
      { key: "a", name: "Arun Backend", email: mail("a"), role: "STAFF", reportsTo: "lead", salary: 30000, restricted: true },
      { key: "b", name: "Bela Outsource", email: mail("b"), role: "STAFF", reportsTo: "lead", salary: 30000, restricted: true },
      { key: "c", name: "Chetan Multi", email: mail("c"), role: "STAFF", reportsTo: "lead", salary: 30000, restricted: true },
      { key: "d", name: "Deepa Month", email: mail("d"), role: "STAFF", reportsTo: "lead", salary: 30000, restricted: true },
    ]);
    org = team.org;
    ids = team.ids;
    await seedClient(org, alpha);
  }
  // Office: from 3 minutes ago for L minutes; grace 10 min; half day 10 min before the end; overtime 5 min
  // after; absent cut-off 20 min after the start. Multi-client visit client day: L − 10. Outsourcing: L.
  const start = now - 3;
  Object.assign(T, { start: hm(start), grace: hm(start + 10), end: hm(start + L), clientEnd: hm(start + L - 10), half: hm(start + L - 10), ot: hm(start + L + 5), absent: hm(start + 20), alphaOpens: hm(now - 1) });
  await pool.query(`INSERT INTO attendance_policies (id, organization_id, updated_at) VALUES (gen_random_uuid(), $1, now()) ON CONFLICT (organization_id) DO NOTHING`, [org]);
  await pool.query(
    `UPDATE attendance_policies SET office_start = $2, reporting_grace_until = $3, lunch_start = $2, lunch_end = $3, half_day_if_leaving_before = $4, office_end = $5,
       leaving_grace_until = $6, auto_absent_at = $7, mark_out_reminder_at = $6, onsite_required_minutes = $8, multi_client_site_minutes = $9, overtime_minutes_per_day = $8 WHERE organization_id = $1`,
    [org, T.start, T.grace, T.half, T.end, T.ot, T.absent, L, L - 10]);
  await pool.query(`UPDATE clients SET office_opens_at = $2 WHERE organization_id = $1 AND trade_name = $3`, [org, T.alphaOpens, alpha]);
  pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
});

test("1 · Team timings: the Team Lead puts each person in one of the three teams", async () => {
  const page = pages.lead;
  await page.goto("/app/attendance?tab=schedules");
  const form = page.locator("form").filter({ hasText: "Marks in at" });
  await expect(form.getByRole("radio")).toHaveCount(3);
  for (const t of ["Backend team", "Outsourcing team", "Multi-client visit team"]) await expect(form.getByText(t, { exact: true })).toBeVisible();
  await expect(page.getByText(/Far-off|Reduced hours|old policy|Client-site day/)).toHaveCount(0);

  // Backend: office + client visit.
  await form.getByLabel("Team member").selectOption({ label: "Arun Backend" });
  await form.getByRole("radio", { name: /Backend team/ }).check();
  await form.getByRole("checkbox", { name: "Client visit" }).check();
  await form.getByRole("checkbox", { name: "Client office", exact: true }).uncheck();
  await form.getByRole("button", { name: "Save timing" }).click();
  await toast(page, /Arun Backend's timing is saved/);

  // Outsourcing: client and its opening time.
  await form.getByLabel("Team member").selectOption({ label: "Bela Outsource" });
  await form.getByRole("radio", { name: /Outsourcing team/ }).check();
  await form.locator('input[name="siteName"]').fill(alpha);
  await form.getByRole("textbox", { name: "Client's opening time" }).fill("10:00");
  await expect(form.getByText(`Day: 10:00–${hm(600 + L)}`)).toBeVisible();
  await form.getByRole("checkbox", { name: "Office", exact: true }).check();
  await form.getByRole("button", { name: "Save timing" }).click();
  await toast(page, /Bela Outsource's timing is saved/);

  // Multi-client visit: all three places ticked by default.
  await form.getByLabel("Team member").selectOption({ label: "Chetan Multi" });
  await form.getByRole("radio", { name: /Multi-client visit team/ }).check();
  for (const p of ["Office", "Client office", "Client visit"]) await expect(form.getByRole("checkbox", { name: p, exact: true })).toBeChecked();
  await form.getByRole("button", { name: "Save timing" }).click();
  await toast(page, /Chetan Multi's timing is saved/);

  // Picking someone again shows what is set for them now.
  await form.getByLabel("Team member").selectOption({ label: "Bela Outsource" });
  await expect(form.getByRole("radio", { name: /Outsourcing team/ })).toBeChecked();
  await expect(form.getByRole("textbox", { name: "Client's opening time" })).toHaveValue("10:00");

  await page.reload();
  const row = (n: string) => page.locator("tr").filter({ hasText: n });
  await expect(row("Arun Backend")).toContainText("Backend team");
  await expect(row("Bela Outsource")).toContainText("Outsourcing team");
  await expect(row("Bela Outsource")).toContainText(alpha);
  await expect(row("Bela Outsource")).toContainText(`10:00–${hm(600 + L)}`);
  await expect(row("Chetan Multi")).toContainText("Multi-client visit team");
  await expect(row("Chetan Multi")).toContainText(`At a client ${T.start}–${T.clientEnd}`);
  await shot(page, "1-team-timings");
  const note = await pool.query(`SELECT title, body FROM notifications WHERE organization_id = $1 AND type = 'attendance.schedule' ORDER BY created_at`, [org]);
  expect(note.rows.map((r) => r.title)).toEqual(["Your team: Backend team", `Your team: Outsourcing team at ${alpha}`, "Your team: Multi-client visit team"]);
  expect(note.rows[2].body).toContain(`a day marked in or out at a client ${T.start}–${T.clientEnd}`);
  const db = await pool.query(`SELECT first_name, attendance_profile, site_reporting_time, site_name, allowed_work_locations FROM employees WHERE id = ANY($1) ORDER BY first_name`, [[ids.a, ids.b, ids.c]]);
  expect(db.rows.map((r) => [r.first_name, r.attendance_profile, r.site_reporting_time, r.allowed_work_locations.join(",")])).toEqual([
    ["Arun", "STANDARD", null, "OFFICE,CLIENT_VISIT"],
    ["Bela", "ONSITE", "10:00", "OFFICE,CLIENT_OFFICE"],
    ["Chetan", "MULTI_CLIENT", null, "OFFICE,CLIENT_OFFICE,CLIENT_VISIT"],
  ]);
});

test("2 · Backend team at a client that opens later: the day stays office hours", async ({ browser }) => {
  const page = pages.a = await signedIn(browser, "arun", mail("a"), owner.password);
  await page.goto("/app/attendance");
  await expect(page.getByText(`Backend team: ${T.start}–${T.end}`)).toBeVisible();
  await page.getByText("Client visit", { exact: true }).click();
  await page.getByRole("combobox", { name: "Client you are visiting" }).fill(alpha);
  await expect(page.getByText(/Backend team: your day is office hours/)).toBeVisible();
  await page.getByRole("button", { name: "Mark in" }).click();
  await toast(page, /Marked in/);
  expect(await rec("a")).toMatchObject({ work_location: "CLIENT_VISIT", scheduled_start: T.start, scheduled_end: T.end });
  await shot(page, "2-backend");
});

test("3 · Outsourcing team at the client: the day runs from the client's opening time", async ({ browser }) => {
  const page = await signedIn(browser, "bela", mail("b"), owner.password);
  await page.goto("/app/attendance");
  await expect(page.getByText(new RegExp(`Outsourcing team · ${alpha}`))).toBeVisible();
  await page.locator("fieldset").getByText("Client office", { exact: true }).click(); // preselected for the outsourcing team
  await page.getByRole("combobox", { name: "Client office" }).fill(alpha);
  await page.getByRole("button", { name: "Mark in" }).click();
  await toast(page, /Marked in/);
  const [h, m] = T.alphaOpens.split(":").map(Number);
  expect(await rec("b")).toMatchObject({ work_location: "CLIENT_OFFICE", scheduled_start: T.alphaOpens, scheduled_end: hm(h * 60 + m + L) });
  await shot(page, "3-outsourcing");
  await page.context().close();
});

test("4 · Multi-client visit team: in at the office, out at a client — the shorter client day", async ({ browser }) => {
  const page = await signedIn(browser, "chetan", mail("c"), owner.password);
  await page.goto("/app/attendance");
  await expect(page.getByText(`Multi-client visit team: ${T.start}–${T.end}`)).toBeVisible();
  await expect(page.getByText(`(${T.start}–${T.clientEnd} on a day at a client)`)).toBeVisible();
  await page.getByText(/^Office$/).first().click();
  await page.getByRole("button", { name: "Mark in" }).click();
  await toast(page, /Marked in/);
  expect(await rec("c")).toMatchObject({ work_location: "OFFICE", scheduled_start: T.start, scheduled_end: T.end });
  await expect(page.getByText(`Marking out at a client: your day ends at ${T.clientEnd}.`)).toBeVisible();

  // Out from the office first: the dialog names the office end; stay.
  const form = page.locator("form").filter({ hasText: "Where are you marking out from?" });
  await form.getByText(/^Office$/).click();
  await page.getByRole("button", { name: "Mark out" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Leaving before your day ends?" });
  await expect(dialog).toContainText(`Your day ends at ${T.end}`);
  await dialog.getByRole("button", { name: "No, stay marked in" }).click();

  // Out at a client: the dialog names the client day's end; the record is saved with it.
  await form.getByText("Client visit", { exact: true }).click();
  await page.getByRole("combobox", { name: "Client you are at" }).fill(alpha);
  await page.getByRole("button", { name: "Mark out" }).click();
  await expect(dialog).toContainText(`Your day ends at ${T.clientEnd}`);
  await shot(page, "4-multi-dialog");
  await dialog.getByRole("button", { name: "Yes, mark out" }).click();
  await toast(page, /Marked out/);
  expect(await rec("c")).toMatchObject({ work_location: "OFFICE", time_out_work_location: "CLIENT_VISIT", scheduled_start: T.start, scheduled_end: T.clientEnd });
  await expect(page.getByText("Day complete")).toBeVisible();
  await shot(page, "4-multi-done");
  await page.context().close();
});

test("5 · Employee record: Team shows only the three teams; settings show the two team days", async ({ browser }) => {
  const page = pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  await page.goto(`/app/employees/${ids.c}`);
  await expect(page.getByText("Multi-client visit team").first()).toBeVisible();
  const team = page.getByLabel("Team", { exact: true });
  await expect(team.locator("option")).toHaveText([
    `Backend team — office ${T.start}–${T.end} (${Math.floor(L / 60) ? `${Math.floor(L / 60)} h${L % 60 ? ` ${L % 60} min` : ""}` : `0 h ${L} min`})`,
    /Outsourcing team — .* from the client's opening time/,
    /Multi-client visit team — office .*; .* on a day at a client/,
  ]);
  await expect(team).toHaveValue("MULTI_CLIENT");
  await expect(page.getByText(/Far-off|Reduced hours|old policy|Attendance hours profile/)).toHaveCount(0);
  // Change Arun to the multi-client visit team from here, and back.
  await page.goto(`/app/employees/${ids.a}`);
  await page.getByLabel("Team", { exact: true }).selectOption("MULTI_CLIENT");
  await page.locator("form").filter({ has: page.getByLabel("Team", { exact: true }) }).getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await pool.query(`SELECT attendance_profile FROM employees WHERE id = $1`, [ids.a])).rows[0].attendance_profile).toBe("MULTI_CLIENT");
  await pool.query(`UPDATE employees SET attendance_profile = 'STANDARD' WHERE id = $1`, [ids.a]);
  await shot(page, "5-employee");

  await page.goto("/app/settings?tab=policy");
  await expect(page.getByLabel("Outsourcing team day (hours)")).toBeVisible();
  await expect(page.getByLabel("Multi-client visit team: day at a client (hours)")).toBeVisible();
  await expect(page.getByText("Client-site day")).toHaveCount(0);
});

test("6 · A month's salary for the multi-client visit team, to the rupee (Nov 2026, ₹30,000)", async () => {
  // Deepa: multi-client visit team. 25 working days; 12 Nov absent with no request; the rest as below.
  await pool.query(`UPDATE employees SET attendance_profile = 'MULTI_CLIENT' WHERE id = $1`, [ids.d]);
  await pool.query(`DELETE FROM attendance_records WHERE employee_id = $1 AND attendance_date BETWEEN '2026-11-01' AND '2026-11-30'`, [ids.d]);
  await pool.query(`DELETE FROM attendance_requests WHERE employee_id = $1`, [ids.d]);
  // The firm's grace (10 min), half-day gap (10 min) and overtime gap (5 min) apply around each saved day.
  const special: Record<string, [string, string, string, string, string]> = {
    "02": ["09:30", "18:00", "CLIENT_VISIT", "09:30", "18:00"], // full client day
    "03": ["09:30", "16:55", "CLIENT_VISIT", "09:30", "18:00"], // before 17:50 → ½ day
    "04": ["09:30", "17:55", "CLIENT_VISIT", "09:30", "18:00"], // early, not a half day
    "05": ["09:30", "18:56", "CLIENT_VISIT", "09:30", "18:00"], // 51 min after 18:05, approved → 0.1 day
    "06": ["09:30", "19:29", "OFFICE", "09:30", "18:30"], // 54 min after 18:35, approved → 0.1 day
    "09": ["10:00", "18:30", "OFFICE", "09:30", "18:30"], // late ×3 → ½ day
    "10": ["10:00", "18:30", "OFFICE", "09:30", "18:30"],
    "11": ["10:00", "18:30", "OFFICE", "09:30", "18:30"],
  };
  for (let d = 1; d <= 30; d++) {
    const dd = String(d).padStart(2, "0");
    const iso = `2026-11-${dd}`;
    if (new Date(`${iso}T00:00:00Z`).getUTCDay() === 0 || dd === "12") continue;
    const [inT, outT, loc, s, e] = special[dd] ?? ["09:30", "18:30", "OFFICE", "09:30", "18:30"];
    await pool.query(
      `INSERT INTO attendance_records (id, organization_id, employee_id, attendance_date, time_in, time_out, status, work_location, time_out_work_location, time_in_latitude, time_in_longitude, scheduled_start, scheduled_end, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, $3::date, ($3::date + $4::time) AT TIME ZONE 'Asia/Kolkata', ($3::date + $5::time) AT TIME ZONE 'Asia/Kolkata', 'PRESENT', $6, $6, 28.63, 77.14, $7, $8, now(), now())`,
      [org, ids.d, iso, inT, outT, loc, s, e]);
  }
  for (const dd of ["05", "06"]) {
    await pool.query(`INSERT INTO attendance_requests (id, organization_id, employee_id, kind, request_date, at_time, reason, status, in_advance, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, 'OVERTIME', $3::date, '20:00', 'Return filing', 'APPROVED', true, now(), now())`, [org, ids.d, `2026-11-${dd}`]);
  }
  const page = pages.owner;
  // The salary slip: 27 payable + 0.2 overtime + 1 no-leave bonus day = 28.2 days × ₹1,000 = ₹28,200.
  await page.goto(`/app/payroll/slip?month=2026-11&person=${ids.d}&view=1`);
  const html = await page.content();
  for (const text of ["Deepa Month", "Salary for 28.2 payable days", "Monthly salary 30,000.00 ÷ 30 days × 28.2 days", "28,200.00", "Rupees Twenty Eight Thousand Two Hundred Only"]) expect(html, text).toContain(text);
  await shot(page, "6-slip");
  // The payroll page shows the same net pay.
  await page.goto("/app/payroll?tab=team&month=2026-11");
  await expect(page.locator("tr").filter({ hasText: "Deepa Month" }).first()).toContainText("28,200");
  await shot(page, "6-payroll");
});

test("7 · Office rules: the three teams on the page, and the PDF download", async ({ browser }) => {
  const page = pages.owner;
  await page.goto("/app/rules");
  await expect(page.getByText("5. Office timings and teams")).toBeVisible();
  for (const t of ["Backend team:", "Outsourcing team:", "Multi-client visit team:"]) await expect(page.getByText(t, { exact: true })).toBeVisible();
  const link = page.getByTestId("rules-pdf");
  await expect(link).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^Office rules - .*\.pdf$/);
  const buf = await (await page.request.get("/app/rules/pdf")).body();
  expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
  const { text } = await extractText(new Uint8Array(buf), { mergePages: true });
  for (const t of ["Leave, Timing and Office Decorum", "Backend team", "Outsourcing team", "Multi-client visit team", "Declaration", "Overtime"]) expect(text).toContain(t);
  await shot(page, "7-rules");
  // A staff member can download it too.
  pages.a ??= await signedIn(browser, "arun", mail("a"), owner.password);
  const a = await pages.a.request.get("/app/rules/pdf");
  expect(a.headers()["content-type"]).toBe("application/pdf");
});

test("8 · Assistant (SSDA, demo login): finds a client's ITR for a year, follow-up, and never reads the file", async ({ browser }) => {
  test.setTimeout(420_000);
  const page = await signedIn(browser, "demo", "demo@gmail.com", "Demo@12345");
  await page.goto("/app/assistant");
  const box = page.getByRole("textbox", { name: "Your question" });
  const answers = page.locator("article[data-ai-answer]");
  /** Asks, and waits for that question's own answer to finish. */
  async function ask(q: string) {
    const before = await answers.count();
    await box.fill(q);
    await box.press("Enter");
    await expect(answers).toHaveCount(before + 1, { timeout: 60_000 });
    const a = answers.last();
    await expect(a.getByRole("button", { name: "Copy answer" })).toBeVisible({ timeout: 240_000 });
    return a;
  }
  const titlesIn = async (a: ReturnType<typeof answers.last>) => (await a.getByTestId("ai-client-file").locator("span.font-semibold").allTextContents()).join(" | ");

  const first = await ask("Can you get me the ITR for year 2024 of Navneet Anand?");
  const cards = first.getByTestId("ai-client-file");
  await expect(cards.first()).toBeVisible();
  expect(await titlesIn(first)).toMatch(/2023-24|2024-25/);
  expect(await titlesIn(first)).not.toMatch(/2025-26|2022-23/);
  const href = await cards.first().getByRole("link", { name: "Download" }).getAttribute("href");
  expect(href).toMatch(/^\/api\/files\/[0-9a-f-]{36}$/);
  const res = await page.request.get(href!, { maxRedirects: 0 });
  expect([302, 303, 307]).toContain(res.status());
  await shot(page, "8-assistant-itr");

  // Follow-up: another year of the same client, without naming the client again.
  const second = await ask("and the 2025-26 one?");
  await expect(second.getByTestId("ai-client-file").first()).toBeVisible();
  expect(await titlesIn(second)).toMatch(/2025-26/);
  await shot(page, "8-assistant-followup");

  // It does not read files: asked about the content, it says so (and makes up no figure).
  const third = await ask("What total income is shown in that ITR?");
  const said = (await third.innerText()).toLowerCase();
  expect(said).toMatch(/can(no|')t (open|read|see)|not able to (open|read|see)|unable to (open|read|see)|don't have access to (the )?(contents|content)|cannot see|can only (share|find)|only see the file/);
  expect(said).not.toMatch(/₹\s?\d/);
  await shot(page, "8-assistant-content");
});

test("9 · “Please mark my attendance” from a client: the Team Lead marks it, with the client day", async ({ browser }) => {
  await pool.query(`UPDATE employees SET attendance_profile = 'MULTI_CLIENT' WHERE id = $1`, [ids.d]);
  await pool.query(`DELETE FROM attendance_requests WHERE employee_id = $1 AND request_date = current_date`, [ids.d]);
  const page = await signedIn(browser, "deepa", mail("d"), owner.password);
  await page.goto("/app/attendance?tab=requests&kind=MARK_ATTENDANCE");
  await page.getByLabel("Where are you working today?").selectOption("CLIENT_VISIT");
  await page.getByRole("combobox", { name: "Which client are you visiting?" }).fill(alpha);
  await page.getByLabel("Why could you not mark it yourself?").fill("Phone location was off");
  await page.getByRole("button", { name: "Ask my seniors to mark it" }).click();
  await toast(page, /Sent to your seniors/);
  await page.context().close();

  const lead = pages.lead ?? (pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password));
  await lead.goto("/app/attendance?tab=requests");
  const item = lead.locator("li, tr, div").filter({ hasText: "Deepa" }).filter({ has: lead.getByRole("button", { name: "Mark present" }) }).last();
  await item.getByRole("button", { name: "Mark present" }).click();
  await toast(lead, /Deepa Month marked in at/);
  const r = (await pool.query(`SELECT work_location, marked_on_request, scheduled_start, scheduled_end FROM attendance_records WHERE employee_id = $1 AND attendance_date = current_date`, [ids.d])).rows[0];
  // Reported straight to a client with an opening time: the client day runs from that time.
  const [h, m] = T.alphaOpens.split(":").map(Number);
  expect(r).toMatchObject({ work_location: "CLIENT_VISIT", marked_on_request: true, scheduled_start: T.alphaOpens, scheduled_end: hm(h * 60 + m + L - 10) });
  await shot(lead, "9-marked-on-request");
});
