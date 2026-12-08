import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 7 Dec 2026 round in a throw-away @e2e.invalid firm (remove it afterwards with
// `npm run test:e2e:cleanup`):
//   careers: the admin switches "Upload resumes" off for one person and gives "Download data" to another
//            (Staff permissions tab); upload / export allowed or refused accordingly;
//   AI profile: an uploaded resume gets summary, education, skills, experience, LinkedIn… in the table;
//            a row click opens the candidate's page (admin with review, uploader read-only);
//   access: rules by person, role and team hide chosen staff and clients (lists, direct links, owner unaffected);
//   filters: multi-select with Select all / Unselect all on clients, employees, allocations, report; bulk lists.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec07 Firm ${run}`, email: `dec07-${run}@e2e.invalid`, password: "Dec07-Pass-12345" };
const mail = (k: string) => `dec07-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec07";
const ist = (days = 0) => new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const C = { alpha: `Alpha Traders ${run}`, beta: `Beta Exports ${run}`, gamma: `Gamma Steels ${run}` };

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let ids: Record<string, string> = {};
const client: Record<string, string> = {};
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
  const page = watch(await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } })).newPage(), who);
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
const visible = (page: Page, text: string) => page.getByText(text, { exact: true }).filter({ visible: true });
const membershipOf = async (email: string) => (await pool.query(`SELECT m.id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [email])).rows[0].id as string;

async function resumePdf(browser: Browser, name: string, email: string) {
  const p = await (await browser.newContext()).newPage();
  await p.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial;font-size:11pt;margin:30px} h1{font-size:24pt} h2{font-size:13pt;margin-top:14px}</style></head><body>
    <h1>${name}</h1><p>${email} · +91 98111 55667 · Laxmi Nagar, Delhi · linkedin.com/in/${name.toLowerCase().replace(/\s+/g, "-")}-${run}</p>
    <h2>Summary</h2><p>Commerce graduate with 3 years of experience in GST returns, TDS and Tally accounting for small businesses.</p>
    <h2>Experience</h2><p>Accounts Executive, Sharma &amp; Associates, Chartered Accountants — Apr 2023 to Present. Filed GSTR-1 and GSTR-3B for 40 clients, TDS returns.</p>
    <p>Accounts Assistant, Gupta Traders — Jun 2022 to Mar 2023. Bookkeeping in Tally ERP 9, bank reconciliation.</p>
    <h2>Education</h2><p>B.Com (Hons), University of Delhi, 2022, 68%</p><p>Class XII, CBSE, 2019</p>
    <h2>Skills</h2><p>GST returns, TDS, Tally ERP 9, MS Excel, Bank reconciliation</p>
    <h2>Projects</h2><p>GST reconciliation tracker in Excel for 40 clients</p>
    <h2>Certifications</h2><p>NISM Series VIII Equity Derivatives; Tally Prime certification</p>
  </body></html>`);
  const buf = await p.pdf({ format: "A4" });
  await p.context().close();
  return buf;
}

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, a Team Leader with two staff in two teams, three clients, one open position", async ({ browser }) => {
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
  // Whatever is missing (a run cut short is picked up again with the same LIVE_RUN).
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
  for (const [k, n] of [["sita", "Backend Team"], ["ravi", "Audit Team"]] as const) {
    const d = (await pool.query(
      `INSERT INTO departments (id, organization_id, name, for_staff, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, true, now(), now())
       ON CONFLICT (organization_id, name) DO UPDATE SET for_staff = true RETURNING id`, [org, n])).rows[0].id;
    await pool.query(`UPDATE employees SET department_id = $1 WHERE id = $2`, [d, ids[k]]);
  }
  const cl = await pool.query<{ id: string; trade_name: string }>(`SELECT id, trade_name FROM clients WHERE organization_id = $1`, [org]);
  for (const [k, n] of Object.entries(C)) {
    client[k] = cl.rows.find((r) => r.trade_name === n)?.id ?? "";
    if (!client[k]) {
      client[k] = await seedClient(org, n);
      await allocate(org, client[k], k === "gamma" ? ids.ravi : ids.sita, ist(-10));
    }
  }
  positionId = (await pool.query(`SELECT id FROM job_openings WHERE organization_id = $1 ORDER BY created_at LIMIT 1`, [org])).rows[0]?.id ?? "";
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  if (!positionId) {
    const page = pages.owner;
    await page.goto("/app/careers/positions/new");
    await page.getByLabel("Position / job title").fill("GST Executive");
    await page.getByLabel("Designation").fill("Executive");
    await page.getByLabel("Job description (JD)").fill("GST returns, reconciliations and client coordination.");
    await page.getByRole("button", { name: "Create position" }).click();
    await page.waitForURL(/\/positions\/[0-9a-f-]{36}\?saved=published/);
    positionId = page.url().match(/positions\/([0-9a-f-]{36})/)![1];
  }
  pages.sita = await signedIn(browser, "sita", mail("sita"), owner.password);
  pages.ravi = await signedIn(browser, "ravi", mail("ravi"), owner.password);
  pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
});

test("1 · Careers → Staff permissions: switch off Sita's upload, give Ravi download (Select all / Unselect all work)", async () => {
  const page = pages.owner;
  await page.goto("/app/careers?tab=access");
  await expect(page.getByRole("link", { name: "Staff permissions" })).toBeVisible();
  // Owners / administrators are locked on.
  await expect(page.locator("tr").filter({ hasText: /^.*Owner/ }).first().getByText("Always").first()).toBeVisible();
  const upload = (n: string) => page.getByRole("checkbox", { name: `Upload resumes: ${n}` });
  const download = (n: string) => page.getByRole("checkbox", { name: `Download data: ${n}` });
  await expect(upload("Sita Staff")).toBeChecked();
  await expect(download("Ravi Staff")).not.toBeChecked();
  const uploadHead = page.locator("th").filter({ hasText: "Upload resumes" });
  await uploadHead.getByRole("button", { name: "Unselect all", exact: true }).click();
  await expect(upload("Ravi Staff")).not.toBeChecked();
  await uploadHead.getByRole("button", { name: "Select all", exact: true }).click();
  await expect(upload("Ravi Staff")).toBeChecked();
  await upload("Sita Staff").uncheck();
  await download("Ravi Staff").check();
  await shot(page, "1-staff-permissions");
  await page.getByRole("button", { name: "Save permissions" }).click();
  await toast(page, /permissions changed for 2 people/);
  const m = await pool.query(`SELECT e.email, m.revoked_capabilities AS r, m.granted_capabilities AS g FROM organization_memberships m JOIN employees e ON e.id = m.employee_id WHERE e.email = ANY($1)`, [[mail("sita"), mail("ravi")]]);
  const by = Object.fromEntries(m.rows.map((r) => [r.email, r]));
  expect(by[mail("sita")].r).toContain("careers.upload");
  expect(by[mail("ravi")].g).toContain("careers.export");
  expect(by[mail("ravi")].r).not.toContain("careers.upload");
});

test("2 · Sita cannot upload or download; Ravi uploads and downloads only his own", async ({ browser }) => {
  const sita = pages.sita;
  await sita.goto(`/app/careers/positions/${positionId}`);
  await expect(sita.getByText(/Uploading resumes is switched off for you/)).toBeVisible();
  await expect(sita.locator("#resume")).toHaveCount(0);
  expect((await sita.request.get(`/app/careers/positions/${positionId}/export`)).status()).toBe(404);
  expect((await sita.request.get(`/app/careers/export?tab=mine`)).status()).toBe(404);

  const ravi = pages.ravi;
  await ravi.goto(`/app/careers/positions/${positionId}`);
  await ravi.locator("#resume").setInputFiles({ name: "Neha Gupta.pdf", mimeType: "application/pdf", buffer: await resumePdf(browser, "Neha Gupta", `neha-${run}@e2e.invalid`) });
  await expect(ravi.getByText(`neha-${run}@e2e.invalid`, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await ravi.getByRole("button", { name: "Upload & email candidate" }).click();
  await toast(ravi, /Resume saved/);
  await ravi.goto("/app/careers?tab=mine");
  await expect(ravi.getByRole("link", { name: "Export to Excel" })).toBeVisible();
  const res = await ravi.request.get(`/app/careers/export?tab=mine`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("spreadsheet");
  expect((await ravi.request.get(`/app/careers/positions/${positionId}/export`)).status()).toBe(200);
  // Sita's tab has no export button.
  await sita.goto("/app/careers?tab=mine");
  await expect(sita.getByRole("link", { name: "Export to Excel" })).toHaveCount(0);
});

test("3 · AI reads the resume: profile columns first, Referred / Uploaded by last; a row opens the candidate's page", async () => {
  await expect.poll(async () => (await pool.query(`SELECT profile_status FROM resume_submissions WHERE organization_id = $1 AND candidate_email = $2`, [org, `neha-${run}@e2e.invalid`])).rows[0]?.profile_status, { timeout: 150_000, intervals: [3000] }).toBe("DONE");
  const p = (await pool.query(`SELECT profile FROM resume_submissions WHERE organization_id = $1 AND candidate_email = $2`, [org, `neha-${run}@e2e.invalid`])).rows[0].profile;
  expect(p.summary).toBeTruthy();
  expect(p.education.length).toBeGreaterThan(0);
  expect(p.skills.join(" ")).toMatch(/GST/i);
  expect(p.experience.length).toBeGreaterThan(0);
  expect(p.linkedin).toContain("linkedin.com/in/neha-gupta");

  const page = pages.owner;
  await page.goto(`/app/careers/positions/${positionId}`);
  const heads = (await page.locator("table thead th").filter({ visible: true }).allInnerTexts()).map((t) => t.trim());
  expect(heads.slice(0, 9)).toEqual(["Candidate", "Profile", "Education", "Key skills", "Experience", "Projects", "Certificates", "Location", "LinkedIn"]);
  expect(heads.slice(-2)).toEqual(["Referred by", "Uploaded by"]);
  const row = page.locator("tbody tr").filter({ hasText: "Neha Gupta" }).filter({ visible: true });
  await expect(row).toContainText(/B\.?Com/i);
  await expect(row.getByRole("link", { name: "Profile" })).toHaveAttribute("href", /linkedin\.com\/in\/neha-gupta/);
  await shot(page, "3-candidates-table");
  await row.locator("td").nth(3).click(); // anywhere on the row
  await page.waitForURL(/\/app\/careers\/candidates\/[0-9a-f-]{36}$/);
  for (const h of ["Key skills", "Education", "Certificates", "Projects", "Review", "Application"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Experience/ })).toBeVisible();
  await expect(page.getByText(/Sharma & Associates/).first()).toBeVisible();
  await shot(page, "3-candidate-page");

  // The uploader opens his own candidate, without the administrator's sections.
  await pages.ravi.goto(`/app/careers/positions/${positionId}`);
  await pages.ravi.locator("tbody tr").filter({ hasText: "Neha Gupta" }).filter({ visible: true }).locator("td").nth(2).click();
  await pages.ravi.waitForURL(/\/app\/careers\/candidates\//);
  await expect(pages.ravi.getByRole("heading", { name: "Key skills" })).toBeVisible();
  await expect(pages.ravi.getByRole("heading", { name: "Review", exact: true })).toHaveCount(0);
  // Sita cannot open someone else's candidate.
  await pages.sita.goto(pages.ravi.url());
  await expect(pages.sita.getByText("Page not found").first()).toBeVisible();
  await expect(pages.sita.getByText("Neha Gupta")).toHaveCount(0);
});

/** Select Manually with everything ticked (8 Dec 2026 flow), ready to untick. */
async function manualAll(page: Page) {
  for (const w of ["clientMode", "staffMode"]) {
    const p = page.getByTestId(`picker-${w}`);
    await p.getByRole("radio", { name: /Select Manually/ }).check();
    await p.getByRole("button", { name: "Select All", exact: true }).click();
  }
}

test("4 · Client & team access: rule for one person (Team Leader) hides Ravi and Beta", async () => {
  const page = pages.owner;
  const lead = await membershipOf(mail("lead"));
  await page.goto(`/app/access?kind=MEMBER&key=${lead}`);
  await expect(page.getByRole("heading", { name: "Kiran Lead" })).toBeVisible();
  await manualAll(page);
  await page.getByRole("checkbox", { name: "Ravi Staff", exact: true }).uncheck();
  await page.getByRole("checkbox", { name: C.beta, exact: true }).uncheck();
  await shot(page, "4-access-person");
  await page.getByRole("button", { name: "Save access" }).click();
  await toast(page, /Clients: selected manually \(1 not selected\); Staff: selected manually \(1 not selected\)/);

  const l = pages.lead;
  await l.goto("/app/employees");
  await expect(visible(l, "Sita Staff").first()).toBeVisible();
  await expect(visible(l, "Ravi Staff")).toHaveCount(0);
  await l.goto("/app/clients");
  await expect(l.getByRole("link", { name: C.alpha }).filter({ visible: true })).toBeVisible();
  await expect(l.getByRole("link", { name: C.beta }).filter({ visible: true })).toHaveCount(0);
  await l.goto(`/app/clients/${client.beta}`);
  await expect(l.getByText(/not found/i).first()).toBeVisible();
  await l.goto(`/app/employees/${ids.ravi}`);
  await expect(l.getByText(/not found/i).first()).toBeVisible();
  // The owner is never limited.
  await page.goto("/app/clients");
  for (const n of Object.values(C)) await expect(page.getByRole("link", { name: n }).filter({ visible: true })).toBeVisible();
});

test("5 · rules by role and by team add up; the person never loses themselves", async () => {
  const page = pages.owner;
  await page.goto(`/app/access?kind=ROLE&key=STAFF`);
  await manualAll(page);
  await page.getByRole("checkbox", { name: C.beta, exact: true }).uncheck();
  await page.getByRole("checkbox", { name: "Ravi Staff", exact: true }).uncheck(); // Ravi is Staff: still sees himself
  await page.getByRole("button", { name: "Save access" }).click();
  await toast(page, /Clients: selected manually \(1 not selected\); Staff: selected manually \(1 not selected\)/);
  const audit = (await pool.query(`SELECT id FROM departments WHERE organization_id = $1 AND name = 'Audit Team'`, [org])).rows[0].id;
  await page.goto(`/app/access?kind=DEPARTMENT&key=${audit}`);
  // Clients: Select Manually, Unselect All, then Select All back except Gamma; staff stay Select All.
  const clients = page.getByTestId("picker-clientMode");
  await clients.getByRole("radio", { name: /Select Manually/ }).check();
  await clients.getByRole("button", { name: "Unselect All", exact: true }).click();
  await expect(clients.getByText(/^0 of \d+ selected$/)).toBeVisible();
  await clients.getByRole("button", { name: "Select All", exact: true }).click();
  await clients.getByRole("checkbox", { name: C.gamma, exact: true }).uncheck();
  await page.getByRole("button", { name: "Save access" }).click();
  await toast(page, /Clients: selected manually \(1 not selected\); Staff: all/);
  await page.goto("/app/access");
  await expect(page.getByRole("region").or(page.locator("section")).filter({ hasText: "Rules in force" }).first()).toContainText("Audit Team");

  await pages.sita.goto("/app/clients");
  await expect(pages.sita.getByRole("link", { name: C.alpha }).filter({ visible: true })).toBeVisible();
  await expect(pages.sita.getByRole("link", { name: C.beta }).filter({ visible: true })).toHaveCount(0);
  await pages.ravi.goto("/app/clients");
  await expect(pages.ravi.getByRole("link", { name: C.gamma }).filter({ visible: true })).toHaveCount(0);
  await pages.ravi.goto("/app/profile");
  await expect(pages.ravi.getByText(/Ravi Staff/).first()).toBeVisible();
  await shot(pages.sita, "5-sita-clients");

  // Clean the rules so the filter checks below see the whole firm.
  await pool.query(`DELETE FROM access_restrictions WHERE organization_id = $1`, [org]);
});

test("6 · multi-select filters with Select all / Unselect all: clients, employees, allocations, report, bulk", async () => {
  const page = pages.owner;
  await page.goto("/app/clients");
  await page.getByRole("button", { name: /^Team member:/ }).click();
  await page.getByRole("button", { name: "Unselect all", exact: true }).click();
  await page.getByRole("checkbox", { name: /^Sita Staff/ }).check();
  await page.getByRole("checkbox", { name: /^Ravi Staff/ }).check();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.waitForURL(/team=.*team=/);
  for (const n of Object.values(C)) await expect(page.getByRole("link", { name: n }).filter({ visible: true })).toBeVisible();
  await page.getByRole("button", { name: /^Team member:/ }).click();
  await page.getByRole("checkbox", { name: /^Ravi Staff/ }).uncheck();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("link", { name: C.gamma }).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: C.alpha }).filter({ visible: true })).toBeVisible();
  await shot(page, "6-clients-multi");
  // Excel export keeps both values.
  expect((await page.request.get(`/app/clients/export?team=${ids.sita}&team=${ids.ravi}`)).status()).toBe(200);

  await page.goto("/app/employees");
  await page.getByRole("button", { name: /^Department:/ }).click();
  await page.getByRole("checkbox", { name: "Backend Team" }).check();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(visible(page, "Sita Staff").first()).toBeVisible();
  await expect(visible(page, "Ravi Staff")).toHaveCount(0);

  await page.goto("/app/allocations");
  await page.getByRole("button", { name: /^Team member:/ }).click();
  await page.getByRole("checkbox", { name: /^Ravi Staff/ }).check();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: /^Status:/ }).click();
  await page.getByRole("button", { name: "Select all", exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.waitForURL(/person=/);
  expect(page.url()).toContain("status=all");
  await expect(page.getByText(C.gamma).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(C.alpha).filter({ visible: true })).toHaveCount(0);
  expect((await page.request.get(`/app/allocations/export${new URL(page.url()).search}`)).status()).toBe(200);

  await page.goto("/app/allocations/report?tab=team");
  await page.getByRole("button", { name: /^Team member:/ }).click();
  await page.getByRole("checkbox", { name: "Sita Staff" }).check();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByText(C.alpha).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(C.gamma).filter({ visible: true })).toHaveCount(0);
  await page.goto("/app/allocations/report");
  await page.getByRole("button", { name: /^Client status:/ }).click();
  await page.getByRole("button", { name: "Unselect all", exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.waitForURL(/status=all/);
  await expect(page.getByText("Any status").first()).toBeVisible();

  await page.goto("/app/allocations/bulk");
  await expect(page.getByRole("button", { name: /^Select all/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Unselect all/ }).first()).toBeVisible();
  await shot(page, "6-bulk");
});

test("7 · the sidebar shows the new page to the owner only", async () => {
  await pages.owner.goto("/app");
  await expect(pages.owner.getByRole("link", { name: "Client & Team Access" }).first()).toBeAttached();
  await pages.lead.goto("/app/access");
  await expect(pages.lead).toHaveURL(/\/app\/no-access/);
});
