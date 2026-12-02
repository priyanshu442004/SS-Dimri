import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedTeam } from "../e2e/rules-db";

// Live check of the Careers flow reworked on 2 Dec 2026, in a throw-away @e2e.invalid firm (remove it
// afterwards with `npm run test:e2e:cleanup`). Every resume belongs to a position:
//   admin: draft → publish → (team uploads) → review in the position → close → open again; remove a
//          position only while it has no resumes; move a resume to another position; older resumes
//          without a position are listed and can be given one;
//   staff: sees only open positions, uploads only from a position's page, keeps read access to a closed
//          one they uploaded to, never sees a draft; an upload to a position closed meanwhile is refused.
const run = process.env.LIVE_RUN || Date.now().toString(36);
const owner = { name: `E2E Careers Firm ${run}`, email: `cvflow-${run}@e2e.invalid`, password: "CvFlow-Pass-12345" };
const mail = (k: string) => `cvflow-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/careers-flow";

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let org = "";
let gstId = "";
let auditId = "";
const pages: Record<string, Page> = {};
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  page.on("dialog", (d) => void d.accept()); // "Are you sure?" boxes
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
async function notFoundFor(page: Page, path: string) {
  const p = await page.context().newPage();
  await p.goto(path);
  await expect(p.getByText("Page not found").first()).toBeVisible();
  await p.close();
}
const toast = (page: Page, text: RegExp) => expect(page.getByText(text).first()).toBeVisible();
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

async function resumePdf(browser: Browser, name: string, email: string) {
  const p = await (await browser.newContext()).newPage();
  await p.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial;font-size:11pt;margin:30px} h1{font-size:26pt}</style></head><body><h1>${name}</h1><p>${email} · +91 98111 55667</p><p>GST, TDS, audit</p></body></html>`);
  const buf = await p.pdf({ format: "A4" });
  await p.context().close();
  return buf;
}
/** Choose the resume file on a position page and wait until its address is read. */
async function chooseResume(page: Page, browser: Browser, name: string, email: string) {
  await page.locator("#resume").setInputFiles({ name: `${name}.pdf`, mimeType: "application/pdf", buffer: await resumePdf(browser, name, email) });
  await expect(page.getByText(email, { exact: true }).first()).toBeVisible();
}
async function createPosition(page: Page, title: string, publish: boolean) {
  await page.goto("/app/careers/positions/new");
  await page.getByLabel("Position / job title").fill(title);
  await page.getByLabel("Designation").fill("Executive");
  await page.getByLabel("Job description (JD)").fill(`${title}: returns, reconciliations and client coordination.`);
  if (!publish) await page.getByLabel(/Publish now/).uncheck();
  await page.getByRole("button", { name: "Create position" }).click();
  await page.waitForURL(new RegExp(`/positions/[0-9a-f-]{36}\\?saved=${publish ? "published" : "draft"}`));
  return page.url().match(/positions\/([0-9a-f-]{36})/)![1];
}

test.afterAll(async () => { await disconnectRules(); await pool.end(); });

test("setup: firm and one staff member", async ({ browser }) => {
  if (process.env.LIVE_RUN) {
    org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
    await pool.query(`DELETE FROM resume_submissions WHERE organization_id = $1`, [org]);
    await pool.query(`DELETE FROM job_openings WHERE organization_id = $1`, [org]);
    await pool.query(`DELETE FROM notifications WHERE organization_id = $1`, [org]);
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
    org = (await seedTeam(owner.email, [{ key: "a", name: "Asha Staff", email: mail("a"), role: "STAFF", salary: 25000 }])).org;
  }
  pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
  pages.a = await signedIn(browser, "asha", mail("a"), owner.password);
});

test("1 · nothing yet: admin is asked to create a position; staff sees none and no upload form anywhere", async () => {
  await pages.owner.goto("/app/careers");
  await expect(pages.owner.getByRole("link", { name: /^Positions/ })).toHaveAttribute("aria-current", "page");
  await expect(pages.owner.getByText("No positions yet")).toBeVisible();
  await pages.a.goto("/app/careers");
  await expect(pages.a.getByText("No open positions right now")).toBeVisible();
  await pages.a.goto("/app/careers?tab=mine");
  await expect(pages.a.getByText("You have not uploaded a resume yet")).toBeVisible();
  await expect(pages.a.getByRole("button", { name: "Upload & email candidate" })).toHaveCount(0);
  await expect(pages.a.locator("#resume")).toHaveCount(0);
});

test("2 · draft: only the admin sees it, nobody can upload to it; publishing tells the team", async () => {
  const page = pages.owner;
  gstId = await createPosition(page, "GST Executive", false);
  await expect(page.getByText(/Saved as a draft/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish" })).toBeVisible();
  await expect(page.locator("#resume")).toHaveCount(0);
  await page.goto("/app/careers");
  await expect(page.getByRole("region", { name: "Drafts positions" })).toContainText("GST Executive");
  await expect(page.getByText("No position is open right now")).toBeVisible();
  await notFoundFor(pages.a, `/app/careers/positions/${gstId}`);

  await page.goto(`/app/careers/positions/${gstId}`);
  await page.getByRole("button", { name: "Publish" }).click();
  await toast(page, /is published/);
  await expect(page.locator("#resume")).toBeAttached();
  await pages.a.goto("/app/notifications");
  await expect(pages.a.getByText("Open position: GST Executive").first()).toBeVisible();
  await pages.a.goto("/app/careers");
  await expect(pages.a.getByRole("link", { name: /GST Executive/ })).toBeVisible();
  await shot(pages.a, "2-staff-open-positions");
});

test("3 · staff uploads from the position's page; it shows under the position and in My uploads", async ({ browser }) => {
  const page = pages.a;
  await page.goto("/app/careers");
  await page.getByRole("link", { name: /GST Executive/ }).click();
  await page.waitForURL(new RegExp(`/positions/${gstId}`));
  await expect(page.getByText("For the position")).toBeVisible();
  await chooseResume(page, browser, "Ravi Kumar", `ravi-${run}@e2e.invalid`);
  await page.getByRole("button", { name: "Upload & email candidate" }).click();
  await toast(page, /Resume saved/);
  await expect(page.getByRole("cell", { name: /Ravi Kumar/ })).toBeVisible();
  await page.goto("/app/careers?tab=mine");
  await expect(page.locator("li").filter({ hasText: "Ravi Kumar" })).toContainText("GST Executive");
  await shot(page, "3-my-uploads");
});

test("4 · admin reviews in the position: counts, panel, status chips, notification link", async () => {
  const page = pages.owner;
  await page.goto("/app/notifications");
  await page.getByText("New resume: Ravi Kumar for GST Executive").first().click();
  await page.waitForURL(new RegExp(`/positions/${gstId}\\?view=`));
  const panel = page.getByRole("dialog", { name: "Ravi Kumar" });
  await expect(panel.getByText(/For GST Executive/)).toBeVisible();
  await panel.getByLabel("Status").selectOption({ label: "Shortlisted" });
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await toast(page, /Saved\./);
  await page.keyboard.press("Escape");
  await page.waitForURL((u) => !u.search.includes("view="));
  await expect(page.getByRole("link", { name: /Shortlisted\s*1/ })).toBeVisible();
  await page.getByRole("link", { name: /Shortlisted\s*1/ }).click();
  await expect(page.locator("tr").filter({ hasText: "Ravi Kumar" })).toBeVisible();
  await page.getByRole("link", { name: /Not reviewed yet/ }).click();
  await expect(page.getByText("No new candidates")).toBeVisible();
  await page.goto("/app/careers");
  const card = page.getByRole("link", { name: /GST Executive/ });
  await expect(card).toContainText("Resumes1");
  await expect(card).toContainText("To review0");
  await shot(page, "4-admin-positions");
});

test("5 · a position with resumes cannot be removed; closing hides it from the team but keeps their upload readable", async ({ browser }) => {
  const page = pages.owner;
  await page.goto(`/app/careers/positions/${gstId}`);
  await expect(page.getByRole("button", { name: "Remove this position" })).toHaveCount(0);
  await expect(page.getByText(/cannot be removed — close it instead/)).toBeVisible();

  // Asha has the page open with a resume chosen when the admin closes it: the upload is refused.
  await pages.a.goto(`/app/careers/positions/${gstId}`);
  await chooseResume(pages.a, browser, "Neha Verma", `neha-${run}@e2e.invalid`);
  await page.getByRole("button", { name: "Close position" }).click();
  await toast(page, /is closed/);
  await pages.a.getByRole("button", { name: "Upload & email candidate" }).click();
  await toast(pages.a, /was closed and is not taking resumes/);
  expect((await pool.query(`SELECT count(*)::int AS n FROM resume_submissions WHERE organization_id = $1 AND candidate_name = 'Neha Verma'`, [org])).rows[0].n).toBe(0);

  await pages.a.goto("/app/careers");
  await expect(pages.a.getByText("No open positions right now")).toBeVisible();
  await pages.a.goto("/app/careers?tab=mine");
  await pages.a.getByRole("link", { name: "GST Executive" }).click();
  await expect(pages.a.getByText(/This position was closed/)).toBeVisible();
  await expect(pages.a.locator("#resume")).toHaveCount(0);
  await expect(pages.a.getByRole("cell", { name: /Ravi Kumar/ })).toBeVisible();
  await shot(pages.a, "5-staff-closed-position");

  await page.goto("/app/careers");
  await expect(page.getByRole("region", { name: "Closed positions" })).toContainText("GST Executive");
  // A closed position's candidates can still be reviewed.
  await page.goto(`/app/careers/positions/${gstId}`);
  await page.locator("tr").filter({ hasText: "Ravi Kumar" }).getByRole("link", { name: /Open/ }).click();
  await expect(page.getByRole("dialog", { name: "Ravi Kumar" }).getByLabel("Status")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("6 · open again: the team is told, sees it and can upload once more", async ({ browser }) => {
  const page = pages.owner;
  await page.goto(`/app/careers/positions/${gstId}`);
  await page.getByRole("button", { name: "Open again" }).click();
  await toast(page, /is open again/);
  await pages.a.goto("/app/notifications");
  await expect(pages.a.getByText("Open again: GST Executive").first()).toBeVisible();
  await pages.a.goto(`/app/careers/positions/${gstId}`);
  await chooseResume(pages.a, browser, "Neha Verma", `neha-${run}@e2e.invalid`);
  await pages.a.getByRole("button", { name: "Upload & email candidate" }).click();
  await toast(pages.a, /Resume saved/);
  await expect(pages.a.getByRole("cell", { name: /Neha Verma/ })).toBeVisible();
});

test("7 · move a resume to another position; give an older resume without a position one", async () => {
  const page = pages.owner;
  auditId = await createPosition(page, "Audit Assistant", true);
  await page.goto(`/app/careers/positions/${gstId}`);
  await page.locator("tr").filter({ hasText: "Neha Verma" }).getByRole("link", { name: /Open/ }).click();
  const panel = page.getByRole("dialog", { name: "Neha Verma" });
  await panel.getByLabel("This resume is for").selectOption({ label: "Audit Assistant" });
  await panel.getByRole("button", { name: "Move", exact: true }).click();
  await toast(page, /Moved to “Audit Assistant”/);
  await page.goto(`/app/careers/positions/${auditId}`);
  await expect(page.getByRole("cell", { name: /Neha Verma/ })).toBeVisible();

  // An older resume (uploaded before positions were required).
  await pool.query(
    `INSERT INTO resume_submissions (id, organization_id, ref, candidate_name, candidate_email, email_source, referred_by, referrer_name, mail_status, updated_at)
     VALUES (gen_random_uuid(), $1, $2, 'Old Candidate', $3, 'TYPED', 'SELF', 'Owner', 'SENT', now())`, [org, `CV-O${run.slice(-5).toUpperCase()}`, `old-${run}@e2e.invalid`]);
  await page.goto("/app/careers?tab=all");
  await expect(page.getByText(/1 older resume is not under a position/)).toBeVisible();
  await page.getByRole("link", { name: "Show them" }).click();
  await page.locator("tr").filter({ hasText: "Old Candidate" }).getByRole("link", { name: /Old Candidate/ }).click();
  const old = page.getByRole("dialog", { name: "Old Candidate" });
  await old.getByLabel("Which position is this resume for?").selectOption({ label: "GST Executive" });
  await old.getByRole("button", { name: "Save", exact: true }).last().click();
  await toast(page, /Moved to “GST Executive”/);
  await page.goto("/app/careers?tab=all");
  await expect(page.getByText(/older resume/)).toHaveCount(0);
});

test("8 · a position without resumes can be removed", async () => {
  const page = pages.owner;
  const id = await createPosition(page, "Temporary Role", false);
  await page.goto(`/app/careers/positions/${id}`);
  await page.getByRole("button", { name: "Remove this position" }).click();
  await page.waitForURL(/tab=positions/);
  await expect(page.getByText("Temporary Role")).toHaveCount(0);
});

test("no page errors or server errors anywhere", () => {
  expect(problems).toEqual([]);
});
