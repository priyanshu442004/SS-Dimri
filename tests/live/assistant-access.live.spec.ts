import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedTeam } from "../e2e/rules-db";

// Live check (7 Dec 2026): the AI assistant is open only to firm owners, administrators and
// demo@gmail.com. Throw-away @e2e.invalid firm; remove it afterwards with `npm run test:e2e:cleanup`.
// The demo login is only read (sidebar + page open), nothing is asked.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Aiacc Firm ${run}`, email: `aiacc-${run}@e2e.invalid`, password: "Aiacc-Pass-12345" };
const mail = (k: string) => `aiacc-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/aiacc";

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const problems: string[] = [];

function watch(page: Page, who: string) {
  page.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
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
const sidebarLink = (page: Page) => page.locator('a[href="/app/assistant"]');

/** Sidebar link, dashboard button, page and chat API all open. */
async function expectAllowed(page: Page, who: string) {
  await page.goto("/app");
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await expect(sidebarLink(page).first(), `${who} sidebar/dashboard link`).toBeVisible();
  await page.goto("/app/assistant");
  await expect(page).toHaveURL(/\/app\/assistant/);
  await expect(page.getByRole("textbox").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/${who}-assistant.png`, fullPage: true });
  // The chat API lets them in (an empty question is refused as invalid, not as forbidden).
  const r = await page.request.post("/api/assistant/chat", { data: { text: "" } });
  expect(r.status(), `${who} chat API`).toBe(400);
}

/** No link anywhere, the page is refused and the chat / files APIs answer 403. */
async function expectDenied(page: Page, who: string) {
  await page.goto("/app");
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await expect(sidebarLink(page), `${who} sees no assistant link`).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/${who}-dashboard.png`, fullPage: true });
  await page.goto("/app/assistant");
  await expect(page, `${who} sent to the no-access page`).toHaveURL(/\/app\/no-access/);
  await expect(page.getByPlaceholder(/Ask Aanya/)).toHaveCount(0);
  const chat = await page.request.post("/api/assistant/chat", { data: { text: "How many clients?" } });
  expect(chat.status(), `${who} chat API`).toBe(403);
  const file = await page.request.get("/api/assistant/files/00000000-0000-0000-0000-000000000000");
  expect(file.status(), `${who} files API`).toBe(403);
}

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: firm with an administrator, manager, senior and staff", async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  if (!process.env.LIVE_RUN) {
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
    const { org } = await seedTeam(owner.email, [
      { key: "admin", name: "Asha Admin", email: mail("admin"), role: "ADMIN", salary: 50000 },
      { key: "mgr", name: "Manoj Manager", email: mail("mgr"), role: "MANAGER", salary: 45000 },
      { key: "lead", name: "Kiran Senior", email: mail("lead"), role: "SENIOR", salary: 40000 },
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", reportsTo: "lead", salary: 30000 },
    ]);
    // Even a per-person right must not open it for a manager.
    await pool.query(
      `UPDATE organization_memberships m SET granted_capabilities = ARRAY['assistant.use','assistant.chat'] FROM users u
        WHERE u.id = m.user_id AND m.organization_id = $1 AND u.email = $2`, [org, mail("mgr")]);
  }
});

test("owner and administrator can use the AI assistant", async ({ browser }) => {
  await expectAllowed(await signedIn(browser, "owner", owner.email, owner.password), "owner");
  await expectAllowed(await signedIn(browser, "admin", mail("admin"), owner.password), "admin");
});

test("manager (even with granted rights), senior and staff cannot", async ({ browser }) => {
  for (const k of ["mgr", "lead", "sita"]) await expectDenied(await signedIn(browser, k, mail(k), owner.password), k);
});

test("demo@gmail.com still has it", async ({ browser }) => {
  await expectAllowed(await signedIn(browser, "demo", "demo@gmail.com", process.env.DEMO_PASSWORD ?? "Demo@12345"), "demo");
});
