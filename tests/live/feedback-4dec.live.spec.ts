import { mkdirSync, readFileSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam, workedDay } from "../e2e/rules-db";
import { readFirstSheet } from "../../src/lib/xlsx";

// Live check of the 4 Dec 2026 round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`): a Senior sees only the clients / people of their own line (observations,
// reminders, notices, client visits, clients), Timesheet + Tasks in the top bar, Client visits beside the
// day card, a position's candidates exported to Excel, and the administrators' birthday pop-up.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec04 Firm ${run}`, email: `dec04-${run}@e2e.invalid`, password: "Dec04-Pass-12345" };
const mail = (k: string) => `dec04-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec04";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const mine = `Alpha Mine ${run}`;
const other = `Beta Other ${run}`;
const position = `Accountant ${run}`;

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
let positionId = "";
const pages: Record<string, Page> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept());
  return page;
}
async function signedIn(browser: Browser, who: string, email: string, password: string) {
  const page = watch(await (await browser.newContext({ acceptDownloads: true })).newPage(), who);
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

test("setup: a Senior with one reportee, someone outside the line, two clients with work on each", async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  if (process.env.LIVE_RUN) {
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
    const emp = await pool.query<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE email = ANY($1)`, [["lead", "sita", "om"].map(mail)]);
    for (const k of ["lead", "sita", "om"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
    positionId = (await pool.query(`SELECT id FROM job_openings WHERE organization_id = $1 LIMIT 1`, [org])).rows[0].id;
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
    ]);
    org = team.org;
    ids = team.ids;
    const a = await seedClient(org, mine);
    const b = await seedClient(org, other);
    await allocate(org, a, ids.sita, ist(-30));
    await allocate(org, b, ids.om, ist(-30));
    // Sita's birthday is today (the owner's pop-up).
    await pool.query(`UPDATE employees SET date_of_birth = $2::date WHERE id = $1`, [ids.sita, `1995-${ist().slice(5)}`]);
    for (const [client, who, tag] of [[a, ids.sita, "A"], [b, ids.om, "B"]] as const) {
      await pool.query(`INSERT INTO client_observations (id, organization_id, client_id, observed_on, details, responsible_employee_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3::date, $4, $5, now(), now())`,
        [org, client, ist(), `Observation ${tag} ${run}`, who]);
      await pool.query(`INSERT INTO compliance_entries (id, organization_id, department, compliance_type, client_id, due_date, responsible_employee_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'GST', $2, $3, $4::date, $5, now(), now())`,
        [org, `GSTR-3B ${tag} ${run}`, client, ist(3), who]);
      await pool.query(`INSERT INTO client_notices (id, organization_id, client_id, department, reply_due_date, responsible_employee_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, 'GST', $3::date, $4, now(), now())`,
        [org, client, ist(4), who]);
      await pool.query(`INSERT INTO client_visits (id, organization_id, employee_id, client_id, place_name, visit_date, started_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::date, now() - interval '1 hour')`,
        [org, who, client, tag === "A" ? mine : other, ist()]);
    }
    // The Senior is marked in today: the day card and Client visits sit side by side.
    await workedDay(org, ids.lead, ist(), "09:20", null, { eod: false });
    // An open position with two candidates (Careers export).
    positionId = (await pool.query(`INSERT INTO job_openings (id, organization_id, title, designation, description, status, published_at, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, 'Accountant', 'Books and GST', 'OPEN', now(), now(), now()) RETURNING id`, [org, position])).rows[0].id;
    for (const [n, name] of [[1, "Asha Verma"], [2, "Ravi Gupta"]] as const) {
      await pool.query(
        `INSERT INTO resume_submissions (id, organization_id, ref, candidate_name, candidate_email, email_source, referred_by, referrer_name, position_id, current_ctc, expected_ctc, notice_period, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'TYPED', 'SELF', $3, $5, '3.6 LPA', '4.5 LPA', '30 days', now(), now())`,
        [org, `D4${run.slice(-6)}${n}`, name, `cand${n}-${run}@e2e.invalid`, positionId]);
    }
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
});

test("1 · Birthday pop-up: the owner sees Sita's birthday, sends wishes, and it does not come back today", async () => {
  const page = pages.owner;
  const pop = page.getByTestId("birthday-popup");
  await expect(pop).toBeVisible();
  await expect(pop.getByText("Happy birthday, Sita!")).toBeVisible();
  await expect(pop.getByText("Sita Staff")).toBeVisible();
  await shot(page, "1-birthday");
  await pop.getByRole("button", { name: "Send wishes" }).click();
  await expect(pop.getByText("Wished")).toBeVisible();
  const n = (await pool.query(`SELECT count(*)::int AS n FROM notifications n JOIN organization_memberships m ON m.user_id = n.user_id WHERE m.employee_id = $1 AND n.type = 'birthday.wish'`, [ids.sita])).rows[0].n;
  expect(n).toBe(1);
  await pop.getByRole("button", { name: "Close" }).last().click();
  await expect(pop).toHaveCount(0);
  await page.reload();
  await page.waitForTimeout(1200);
  await expect(page.getByTestId("birthday-popup")).toHaveCount(0);
});

test("2 · Careers: the owner exports a position's candidates to Excel", async () => {
  const page = pages.owner;
  await page.goto(`/app/careers/positions/${positionId}`);
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export to Excel" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/candidates-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const path = `${SHOTS}/position.xlsx`;
  await file.saveAs(path);
  const rows = readFirstSheet(new Uint8Array(readFileSync(path)));
  const flat = rows.map((r) => r.join(" | ")).join("\n");
  expect(flat).toContain(position);
  expect(flat).toMatch(/2 candidates/);
  expect(rows.some((r) => r.includes("Candidate") && r.includes("Expected CTC"))).toBe(true);
  expect(flat).toContain("Asha Verma");
  expect(flat).toContain("Ravi Gupta");
  expect(flat).toContain("4.5 LPA");
});

test("3 · Owner still sees the whole firm (both clients' observations and visits)", async () => {
  const page = pages.owner;
  await page.goto("/app/observations");
  await expect(page.getByText(`Observation A ${run}`)).toBeVisible();
  await expect(page.getByText(`Observation B ${run}`)).toBeVisible();
  await page.goto("/app/attendance?tab=visits");
  await expect(page.getByText("Om Other").first()).toBeVisible();
  await expect(page.getByText("Sita Staff").first()).toBeVisible();
});

test("4 · Senior: top bar Timesheet + Tasks; no birthday pop-up; Client visits beside the day card", async ({ browser }) => {
  const page = (pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password));
  await page.waitForTimeout(1200);
  await expect(page.getByTestId("birthday-popup")).toHaveCount(0);
  await expect(page.getByTestId("topbar-timesheet")).toBeVisible();
  await expect(page.getByTestId("topbar-tasks")).toBeVisible();
  const bar = await page.getByTestId("topbar-timesheet").boundingBox();
  const lang = await page.getByRole("group", { name: "Language" }).first().boundingBox();
  expect(bar && lang).toBeTruthy();
  expect(bar!.x).toBeGreaterThan(lang!.x); // right of the language switch
  await page.getByTestId("topbar-tasks").click();
  await page.waitForURL(/\/app\/tasks/);
  await page.getByTestId("topbar-timesheet").click();
  await page.waitForURL(/\/app\/timesheet/);

  await page.goto("/app/attendance");
  const visits = page.getByText("Client visits today", { exact: true });
  await expect(visits).toBeVisible();
  const d = await page.getByText(/^Today · /).first().boundingBox();
  const v = await visits.boundingBox();
  expect(d && v).toBeTruthy();
  expect(v!.x).toBeGreaterThan(d!.x + 200); // to the right of the day card
  expect(Math.abs(v!.y - d!.y)).toBeLessThan(120); // on the same row, at the top
  await shot(page, "4-attendance");
});

test("5 · Senior sees only their own line: clients, observations, reminders, notices, visits", async ({ browser }) => {
  const page = (pages.lead ??= await signedIn(browser, "lead", mail("lead"), owner.password));
  await page.goto("/app/clients");
  await expect(page.getByText(mine).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(other)).toHaveCount(0);

  await page.goto("/app/observations");
  await expect(page.getByText(`Observation A ${run}`).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(`Observation B ${run}`)).toHaveCount(0);

  await page.goto("/app/reminders");
  await expect(page.getByText(`GSTR-3B A ${run}`).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(`GSTR-3B B ${run}`)).toHaveCount(0);
  await expect(page.getByText(other)).toHaveCount(0);

  await page.goto("/app/reminders?tab=notices");
  await expect(page.getByText(mine).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(other)).toHaveCount(0);

  await page.goto("/app/attendance?tab=visits");
  await expect(page.getByText("Sita Staff").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Om Other")).toHaveCount(0);
  await expect(page.getByText(other)).toHaveCount(0);

  // The client picker for a visit lists only related clients.
  await page.goto("/app/attendance");
  const html = await page.content();
  expect(html).not.toContain(other);
  await shot(page, "5-lead-scope");
});
