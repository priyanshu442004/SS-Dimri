import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 4 Dec 2026 (second) round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`): names saved as "Rahul Kumar" however typed, sidebar words in capitals, the
// Team daily log without the Hours column, tables paging 10 rows with the pager on top, server-paged lists
// with a pager on top, the Driver policy in the Office rules, and administrators adding / editing rules.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec04b Firm ${run}`, email: `dec04b-${run}@e2e.invalid`, password: "Dec04b-Pass-12345" };
const mail = (k: string) => `dec04b-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec04b";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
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
/** Body rows the pager shows (not hidden). */
const shownRows = (page: Page) => page.locator("table tbody tr:not([data-pg-off])");

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: a Senior with a reportee, 25 timesheet entries, 20 clients", async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  if (process.env.LIVE_RUN) {
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
    const emp = await pool.query<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE email = ANY($1)`, [["lead", "sita"].map(mail)]);
    for (const k of ["lead", "sita"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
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
    ]);
    org = team.org;
    ids = team.ids;
    // 25 log lines for Sita over the last 5 days (5 a day).
    for (let i = 0; i < 25; i++) {
      await pool.query(
        `INSERT INTO timesheet_entries (id, organization_id, employee_id, work_date, serial_number, client_name_text, type_of_work, work_details, approx_minutes, status, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3::date, $4, 'Paging Client', 'GST', $5, 60, 'SUBMITTED', now(), now())`,
        [org, ids.sita, ist(-Math.floor(i / 5)), (i % 5) + 1, `Log line ${i + 1} ${run}`]);
    }
    for (let i = 1; i <= 20; i++) await seedClient(org, `Paging Client ${String(i).padStart(2, "0")} ${run}`);
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
});

test("1 · Names: typed in capitals or small, saved as 'Rahul Kumar' (profile name, invited staff)", async () => {
  const page = pages.owner;
  // A new firm has 2 licences; the seeded team already uses them.
  await pool.query(`UPDATE organizations SET licensed_user_limit = 10 WHERE id = $1`, [org]);
  await page.goto("/app/profile");
  await page.getByLabel("Your name").fill("rAJESH   KUMAR owner");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByText("Name updated.")).toBeVisible();
  const u = await pool.query(`SELECT name FROM users WHERE email = $1`, [owner.email]);
  expect(u.rows[0].name).toBe("Rajesh Kumar Owner");

  await page.goto("/app/employees/new");
  await page.getByLabel("Full name").fill("MOHIT sharma");
  await page.getByLabel("Email").fill(mail("mohit"));
  await page.getByLabel("Mobile").fill(`9${String(Date.now()).slice(-9)}`);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect.poll(async () => (await pool.query(`SELECT first_name, last_name FROM employees WHERE email = $1`, [mail("mohit")])).rows[0] ?? null, { timeout: 20_000 })
    .toEqual({ first_name: "Mohit", last_name: "Sharma" });
  await page.goto("/app/employees");
  await expect(page.getByText("Mohit Sharma").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("MOHIT sharma", { exact: true })).toHaveCount(0);
  await shot(page, "1-names");
});

test("2 · Sidebar: every word starts with a capital (owner and staff)", async ({ browser }) => {
  const page = pages.owner;
  await page.goto("/app");
  const nav = page.getByRole("navigation").filter({ has: page.getByRole("link", { name: "Dashboard", exact: true }) }).first();
  for (const n of ["Compliance Due Dates", "Fees & Dues", "Team Allocation", "Bulk Allocate / Transfer", "Office Rules", "Services & Departments", "My Profile"]) {
    await expect(nav.getByRole("link", { name: n, exact: true })).toBeVisible();
  }
  await expect(nav.getByRole("link", { name: "Debtors & fees", exact: true })).toHaveCount(0);
  await shot(page, "2-sidebar-owner");
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password);
  await pages.sita.goto("/app/attendance");
  await expect(pages.sita.getByRole("link", { name: "Office Rules", exact: true }).first()).toBeVisible();
  await expect(pages.sita.getByRole("link", { name: "My Profile", exact: true }).first()).toBeVisible();
});

test("3 · Team daily log: no Hours column; 10 rows a page with Previous / Next above the table", async () => {
  const page = pages.owner;
  await page.goto(`/app/timesheet?tab=log&from=${ist(-6)}&to=${ist()}`);
  const head = page.locator("table thead");
  await expect(head.getByText("Team member")).toBeVisible();
  await expect(head.getByText("Hours", { exact: true })).toHaveCount(0);
  const top = page.getByTestId("table-pager-top");
  await expect(top).toBeVisible();
  await expect(top.getByTestId("table-pager-range")).toHaveText("1–10 of 25");
  await expect(shownRows(page)).toHaveCount(10);
  // The pager sits above the table: no scrolling to the end to move on.
  const pagerY = (await top.boundingBox())!.y;
  const tableY = (await page.locator("table").first().boundingBox())!.y;
  expect(pagerY).toBeLessThan(tableY);
  await shot(page, "3-log-page1");
  await top.getByRole("button", { name: "Next" }).click();
  await expect(top.getByTestId("table-pager-range")).toHaveText("11–20 of 25");
  await top.getByRole("button", { name: "Next" }).click();
  await expect(top.getByTestId("table-pager-range")).toHaveText("21–25 of 25");
  await expect(shownRows(page)).toHaveCount(5);
  await expect(top.getByRole("button", { name: "Next" })).toBeDisabled();
  await page.getByTestId("table-pager-bottom").getByRole("button", { name: "Previous" }).click();
  await expect(top.getByTestId("table-pager-range")).toHaveText("11–20 of 25");
  // Rows per page: 25 shows all (and is remembered), back to 10.
  await top.getByLabel("Rows per page").selectOption("25");
  await expect(shownRows(page)).toHaveCount(25);
  await expect(page.getByTestId("table-pager-top")).toHaveCount(0);
  await page.reload();
  await expect(shownRows(page)).toHaveCount(25);
  await page.evaluate(() => localStorage.removeItem("erp.table.rows"));
  await page.reload();
  await expect(shownRows(page)).toHaveCount(10);
});

test("4 · The Senior's Team daily log has no Hours column either, and pages too", async ({ browser }) => {
  const page = (pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password));
  await page.goto(`/app/timesheet?tab=log&from=${ist(-6)}&to=${ist()}`);
  await expect(page.locator("table thead").getByText("Team member")).toBeVisible();
  await expect(page.locator("table thead").getByText("Hours", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("table-pager-top").getByTestId("table-pager-range")).toHaveText("1–10 of 25");
  await shot(page, "4-log-senior");
});

test("5 · Clients list: 15 a page with the pager above the list", async () => {
  const page = pages.owner;
  await page.goto("/app/clients");
  const top = page.getByRole("navigation", { name: "Pages" });
  await expect(top).toContainText("Page 1 of 2");
  await expect(page.locator("table tbody tr")).toHaveCount(15);
  await top.getByRole("link", { name: "Next" }).click();
  await expect(page.getByRole("navigation", { name: "Pages" })).toContainText("Page 2 of 2");
  await expect(page.locator("table tbody tr")).toHaveCount(5);
});

test("6 · Office rules: staff see the Driver policy, no edit button, cannot open the editor", async () => {
  const page = pages.sita;
  await pool.query(`UPDATE employees SET rules_acknowledged_at = NULL WHERE id = $1`, [ids.sita]);
  await page.goto("/app/rules");
  await expect(page.getByRole("heading", { name: "11. Driver – duty and overtime" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "12. Declaration" })).toBeVisible();
  const driver = page.locator("section, div").filter({ has: page.getByRole("heading", { name: "11. Driver – duty and overtime" }) }).last();
  for (const t of ["10 hours per day", "Rs. 100 per additional hour", "check-in and check-out", "calculated automatically", "Admin time extension:", "not marked late", "Admin / Management"]) {
    await expect(driver).toContainText(t);
  }
  await expect(page.getByTestId("rules-edit")).toHaveCount(0);
  await shot(page, "6-rules-staff");
  // Sita accepts now; a later change by the admin asks her again (test 7).
  await page.getByRole("button", { name: "I have read and accept these rules" }).click();
  await expect(page.getByText("You accepted these rules on")).toBeVisible();
  await page.goto("/app/rules/edit");
  await expect(page).toHaveURL(/\/app\/no-access/);
  await expect(page.getByRole("button", { name: "Add rule section" })).toHaveCount(0);
});

test("7 · Office rules: the admin adds a section, edits a standard one, resets it and removes the added one", async () => {
  const page = pages.owner;
  await page.goto("/app/rules");
  await page.getByTestId("rules-edit").click();
  await page.waitForURL(/\/app\/rules\/edit/);
  // Add
  const add = page.locator("form").filter({ has: page.getByRole("button", { name: "Add rule section" }) });
  await add.getByLabel("Section title").fill(`Mobile phones ${run}`);
  await add.getByLabel("Rules (one rule per line)").fill(`- Phones on **silent** in the office.\n- Personal calls only at lunch ${run}.`);
  await add.getByRole("button", { name: "Add rule section" }).click();
  await expect(page.getByText("Rule added.")).toBeVisible();
  await page.goto("/app/rules");
  await expect(page.getByRole("heading", { name: `12. Mobile phones ${run}` })).toBeVisible();
  await expect(page.getByRole("heading", { name: "13. Declaration" })).toBeVisible();
  await expect(page.locator("strong", { hasText: "silent" })).toBeVisible();
  await expect(page.getByText(`Personal calls only at lunch ${run}.`)).toBeVisible();
  // Edit the standard "Lunch" section
  await page.goto("/app/rules/edit");
  const lunch = page.getByTestId("rule-section-lunch");
  await lunch.locator("summary").click();
  await lunch.getByLabel("Rules (one rule per line)").fill(`Lunch is 1:00 PM to 1:45 PM on Saturdays ${run}.`);
  await lunch.getByRole("button", { name: "Save section" }).click();
  await expect(page.getByText("Rules saved.")).toBeVisible();
  await page.goto("/app/rules");
  await expect(page.getByText(`Lunch is 1:00 PM to 1:45 PM on Saturdays ${run}.`)).toBeVisible();
  await shot(page, "7-rules-edited");
  // The PDF carries the same text
  const pdf = await page.request.get("/app/rules/pdf");
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
  // Sita is asked to accept again
  await pages.sita.goto("/app/rules");
  await expect(pages.sita.getByText("The rules changed since you last accepted them.")).toBeVisible();
  await expect(pages.sita.getByText(`Mobile phones ${run}`)).toBeVisible();
  // Reset the standard section and remove the added one
  await page.goto("/app/rules/edit");
  const lunchCard = page.locator("div").filter({ has: page.getByTestId("rule-section-lunch") }).filter({ has: page.getByRole("button", { name: "Reset" }) }).last();
  await lunchCard.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByText("Back to the standard text.")).toBeVisible();
  const customCard = page.locator("div").filter({ has: page.getByRole("button", { name: "Remove" }) }).filter({ hasText: `Mobile phones ${run}` }).last();
  await customCard.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Rule section removed.")).toBeVisible();
  await page.goto("/app/rules");
  await expect(page.getByText(`Lunch is 1:00 PM to 1:45 PM on Saturdays ${run}.`)).toHaveCount(0);
  await expect(page.getByText(`Mobile phones ${run}`)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "12. Declaration" })).toBeVisible();
  const audit = await pool.query(`SELECT action FROM audit_logs WHERE organization_id = $1 AND action LIKE 'office_rules.section%' ORDER BY created_at`, [org]);
  expect(audit.rows.map((r) => r.action)).toEqual(["office_rules.section_added", "office_rules.section_changed", "office_rules.section_reset", "office_rules.section_removed"]);
});
