import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam, workedDay } from "../e2e/rules-db";

// Live check of the client feedback of 21 Dec 2026 in a throw-away @e2e.invalid firm (remove it with
// `npm run test:e2e:cleanup`): bills inside Trackers, Dashboard first in Timesheet, no late timesheet penalty,
// Move to / Reached travel time, P1 P2 P3, escalating a task, the post-lunch review, for every kind of user.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec21 Firm ${run}`, email: `dec21-${run}@e2e.invalid`, password: "Dec21b-Pass-12345" };
const mail = (k: string) => `dec21-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec21";
const HERE = { latitude: 28.6297, longitude: 77.1386 };
const ist = () => new Date(Date.now() + 5.5 * 3600_000).toISOString();
const today = () => ist().slice(0, 10);
const ALPHA = `Alpha Mills ${run}`;
const BETA = `Beta Foods ${run}`;
const T = (n: number) => `Order task ${n} ${run}`;

test.describe.configure({ mode: "serial" });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let org = "";
const ids: Record<string, string> = {};
const pages: Record<string, Page> = {};
const contexts: Record<string, BrowserContext> = {};
const problems: string[] = [];
const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[]) => (await pool.query(sql, args)).rows as R[];

async function signedIn(browser: Browser, who: string, email: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["geolocation"], geolocation: HERE });
  contexts[who] = context;
  const p = await context.newPage();
  p.on("pageerror", (e) => problems.push(`${who} ${p.url()} pageerror: ${e.message}`));
  p.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  p.on("dialog", (d) => void d.accept());
  await p.goto("/login");
  await p.getByLabel("Login ID or email").fill(email);
  await p.locator("#password").fill(owner.password);
  // The site allows 5 sign-ins a minute: wait and press again.
  for (let i = 0; i < 4 && new URL(p.url()).pathname.startsWith("/login"); i++) {
    if (i) await p.waitForTimeout(62_000);
    await p.getByRole("button", { name: "Sign in" }).click();
    await Promise.race([p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 }), p.getByText("Too many attempts").waitFor({ timeout: 30_000 })]);
  }
  await p.waitForLoadState("networkidle").catch(() => undefined);
  pages[who] = p;
  return p;
}
const shot = async (p: Page, name: string) => (await p.waitForLoadState("networkidle").catch(() => undefined), await p.waitForTimeout(400)) ?? p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const toast = (p: Page, text: RegExp | string) => expect(p.getByText(text).first()).toBeVisible({ timeout: 20_000 });
const card = (p: Page, title: string) => p.locator("section").filter({ has: p.getByRole("heading", { name: title }) }).last();
const choose = async (p: Page, scope: ReturnType<Page["locator"]>, label: string | RegExp, name: string) => {
  await scope.getByRole("combobox", { name: label }).fill(name.slice(0, 10));
  await p.getByRole("option", { name }).first().click();
};
const orderOf = async (who: string) => (await q<{ title: string }>(`SELECT t.title FROM task_assignments a JOIN tasks t ON t.id = a.task_id WHERE a.employee_id = $1 AND a.removed_at IS NULL AND t.status <> 'CANCELLED' AND a.sequence IS NOT NULL ORDER BY a.sequence`, [ids[who]])).map((r) => r.title);
const taskId = async (title: string) => (await q<{ id: string }>(`SELECT id FROM tasks WHERE organization_id = $1 AND title = $2`, [org, title]))[0].id;

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: owner, a Team Lead, three staff at work, two clients, lunch already over", async ({ browser }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const found = async () => (await q<{ organization_id: string }>(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email]))[0]?.organization_id;
  org = (await found()) ?? "";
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
    org = (await found())!;
    await pool.query(`UPDATE organizations SET licensed_user_limit = 10 WHERE id = $1`, [org]);
    const { ids: made } = await seedTeam(owner.email, [
      { key: "lena", name: "Lena Lead", email: mail("lena"), role: "SENIOR", salary: 50000 },
      { key: "sita", name: "Sita Staff", email: mail("sita"), role: "STAFF", salary: 30000, reportsTo: "lena" },
      { key: "ravi", name: "Ravi Staff", email: mail("ravi"), role: "STAFF", salary: 30000, reportsTo: "lena" },
      { key: "omi", name: "Omi Other", email: mail("omi"), role: "STAFF", salary: 30000 },
    ]);
    const now = ist().slice(11, 16);
    for (const k of ["lena", "sita", "ravi", "omi"]) await workedDay(org, made[k], today(), now > "00:30" ? "00:10" : "00:00", null, { eod: false });
    for (const name of [ALPHA, BETA]) {
      await seedClient(org, name);
      const c = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND trade_name = $2`, [org, name]))[0].id;
      for (const k of ["sita", "ravi", "lena"]) await allocate(org, c, made[k], "2026-12-01");
    }
  }
  for (const k of ["lena", "sita", "ravi", "omi"]) ids[k] = (await q<{ id: string }>(`SELECT id FROM employees WHERE email = $1`, [mail(k)]))[0].id;
  await signedIn(browser, "owner", owner.email);
  await pages.owner.goto("/app/settings"); // the firm's policy row is made when it is first read
  // Lunch ended two minutes ago, whatever the hour of this run.
  const lunchEnd = new Date(Date.now() + 5.5 * 3600_000 - 2 * 60_000).toISOString().slice(11, 16);
  const table = (await q<{ t: string }>(`SELECT table_name AS t FROM information_schema.columns WHERE column_name = 'lunch_end' LIMIT 1`, []))[0].t;
  await pool.query(`INSERT INTO ${table} (id, organization_id, created_at, updated_at) VALUES (gen_random_uuid(), $1, now(), now()) ON CONFLICT DO NOTHING`, [org]).catch(() => undefined);
  await pool.query(`UPDATE ${table} SET lunch_start = '00:00', lunch_end = $2, auto_absent_at = '23:59' WHERE organization_id = $1`, [org, lunchEnd]);
  await signedIn(browser, "lena", mail("lena"));
  await signedIn(browser, "sita", mail("sita"));
});

test("1 – Utility bills: gone from the sidebar, all three parts inside Trackers, old addresses still work", async () => {
  const p = pages.owner;
  await p.goto("/app/trackers");
  await expect(p.locator("aside, nav").getByRole("link", { name: "Utility bills" }).locator("visible=true")).toHaveCount(1); // the tab only
  const tabs = await p.locator("nav a[href*='/app/trackers?tab=']").allInnerTexts();
  expect(tabs.join(" ")).toMatch(/Utility bills/);
  await p.goto("/app/trackers?tab=utility");
  const nav = p.getByRole("navigation", { name: "Utility bills" });
  for (const [name, sub] of [["Payment log", "payments"], ["Add / import bills", "add"]] as const) {
    await nav.getByRole("link", { name }).click();
    await expect(p).toHaveURL(new RegExp(`sub=${sub}`));
  }
  await shot(p, "1-bills-add");
  await p.goto("/app/utility-bills?tab=payments");
  await expect(p).toHaveURL(/\/app\/trackers\?tab=utility&sub=payments/);
});

test("2 and 3 – Timesheet opens on Dashboard; no late timesheet penalty anywhere", async () => {
  const p = pages.owner;
  await p.goto("/app/timesheet");
  const first = p.locator("a[href*='/app/timesheet?tab=']").filter({ visible: true }).first();
  await expect(first).toHaveText(/Dashboard/);
  await expect(first).toHaveAttribute("aria-current", "page");
  for (const url of ["/app/timesheet", "/app/timesheet?tab=log", "/app/penalties", "/app/settings?tab=preferences", "/new/dashboard", "/new/dashboard2"]) {
    await p.goto(url);
    await expect(p.getByText(/late (timesheet|review)/i)).toHaveCount(0);
  }
  await p.goto("/app/penalties");
  await shot(p, "3-penalties");
});

test("4 – Move to, Reached, check in: the way between two clients is travel time", async () => {
  const p = pages.sita;
  for (const t of ["client_visits", "visit_travels"]) await pool.query(`DELETE FROM ${t} WHERE employee_id = $1`, [ids.sita]);
  await p.goto("/app/attendance");
  const c = card(p, "Client visits & travel today");
  await choose(p, c, "Client", ALPHA);
  await c.getByRole("button", { name: "Move to", exact: true }).click();
  await toast(p, new RegExp(`On the way to ${ALPHA}`));
  await shot(p, "4a-moving");
  await c.getByRole("button", { name: `Reached ${ALPHA}` }).click();
  await c.getByRole("button", { name: `Check in at ${ALPHA}` }).click();
  await expect(c.getByText("You are here")).toBeVisible({ timeout: 20_000 });
  await choose(p, c, "Next client", BETA);
  await c.getByRole("button", { name: "Check out & move to" }).click();
  await expect(c.getByRole("button", { name: `Reached ${BETA}` })).toBeVisible({ timeout: 20_000 });
  expect((await q(`SELECT 1 FROM client_visits WHERE employee_id = $1 AND ended_at IS NULL`, [ids.sita])).length).toBe(0);
  // The drive took 25 minutes: move its start (and the visit before it) back.
  const mins = Math.min(25, Math.floor((Date.now() + 5.5 * 3600_000) % 86_400_000 / 60_000) - 12);
  await pool.query(`UPDATE client_visits SET started_at = started_at - $2 * interval '1 minute', ended_at = ended_at - $2 * interval '1 minute' WHERE employee_id = $1`, [ids.sita, mins]);
  await pool.query(`UPDATE visit_travels SET started_at = started_at - $2 * interval '1 minute', ended_at = ended_at - $2 * interval '1 minute' WHERE employee_id = $1`, [ids.sita, mins]);
  await c.getByRole("button", { name: `Reached ${BETA}` }).click();
  await c.getByRole("button", { name: `Check in at ${BETA}` }).click();
  await expect(c.getByText("You are here")).toBeVisible({ timeout: 20_000 });
  await expect(c.getByText(/Travel 0h [12]\dm/)).toBeVisible();
  await shot(p, "4b-travelled");
  await c.getByRole("button", { name: "Check out & back to office" }).click();
  await c.getByRole("button", { name: "Reached Office" }).click();
  await expect(c.getByRole("button", { name: "Move to", exact: true })).toBeVisible({ timeout: 20_000 });
  // The office sees it: visits, team list, hours.
  await pages.owner.goto("/app/attendance?tab=visits");
  await expect(pages.owner.getByText(BETA).first()).toBeVisible();
  await shot(pages.owner, "4c-office-visits");
  await pages.owner.goto("/app/attendance?tab=team");
  await pages.owner.goto("/app/timesheet?tab=log");
  await expect(pages.owner.getByText(/travel/i).first()).toBeVisible();
  await shot(pages.owner, "4d-hours");
});

test("5 – the lead gives three tasks in one go: P1, P2, P3; the order can be changed and moves up", async () => {
  const p = pages.lena;
  await p.goto(`/app/tasks/new?person=${ids.sita}`);
  await p.getByLabel("Task", { exact: true }).fill(T(1));
  await p.getByRole("button", { name: "Add another task for the same people" }).click();
  await p.getByLabel("Task 2", { exact: true }).fill(T(2));
  await p.getByRole("button", { name: "Add another task for the same people" }).click();
  await p.getByLabel("Task 3", { exact: true }).fill(T(3));
  await shot(p, "5a-new-tasks");
  await p.getByRole("button", { name: "Create task" }).click();
  await p.waitForURL((u) => !u.pathname.endsWith("/new"), { timeout: 30_000 });
  expect(await orderOf("sita")).toEqual([T(1), T(2), T(3)]);
  const s = pages.sita;
  await s.goto("/app/tasks");
  await expect(s.getByRole("row", { name: new RegExp(T(1)) }).or(s.locator("li", { hasText: T(1) })).first()).toContainText("P1");
  await shot(s, "5b-my-tasks");
  await p.goto(`/app/tasks?scope=order&person=${ids.sita}`);
  await p.getByRole("button", { name: `Do ${T(3)} first` }).click();
  await expect.poll(() => orderOf("sita")).toEqual([T(3), T(1), T(2)]);
  await p.reload();
  await shot(p, "5c-order");
  await s.goto("/app/timesheet?tab=plan");
  await expect(s.getByText(T(3)).first()).toBeVisible();
  await expect(s.getByText("P1", { exact: true }).first()).toBeVisible();
  await shot(s, "5d-todo");
  // Someone outside the lead's line is not offered.
  await p.goto(`/app/tasks?scope=order&person=${ids.omi}`);
  await expect(p.getByText("This person is not in your team.")).toBeVisible();
});

async function escalate(title: string, reason: string) {
  const s = pages.sita;
  await s.goto(`/app/tasks/${await taskId(title)}?escalate=1#escalate`);
  await s.getByRole("textbox", { name: "Why can't you do this task?" }).fill(reason);
  await s.getByRole("button", { name: /^Send to Lena/ }).click();
}
const status = async (title: string) => (await q<{ status: string }>(`SELECT e.status FROM task_escalations e JOIN tasks t ON t.id = e.task_id WHERE t.title = $1 AND t.organization_id = $2 ORDER BY e.created_at DESC LIMIT 1`, [title, org]))[0]?.status;
const block = (title: string) => pages.lena.locator("li, article, div").filter({ has: pages.lena.getByRole("link", { name: title }) }).filter({ has: pages.lena.getByText("What should happen?") }).last();

test("6 – escalating: a reason is needed, the giver is told and decides; everyone hears the result", async () => {
  test.setTimeout(240_000);
  const s = pages.sita, p = pages.lena;
  await escalate(T(3), "no");
  await s.waitForTimeout(1500);
  expect(await status(T(3))).toBeUndefined();
  await escalate(T(3), "I am at Beta Foods till evening");
  await expect.poll(() => status(T(3))).toBe("PENDING");
  await s.reload();
  await shot(s, "6a-escalated");
  await p.goto("/app/notifications");
  await expect(p.getByText(`Sita Staff can't do: ${T(3)}`).first()).toBeVisible();
  await p.goto("/app/notifications?tab=requests");
  await expect(p.getByText("I am at Beta Foods till evening").first()).toBeVisible();
  await shot(p, "6b-lead-inbox");
  let b = block(T(3));
  await b.getByText("Give to someone else").click();
  await choose(p, b, /Give it to/, "Ravi Staff");
  await b.getByRole("button", { name: "Give the task" }).click();
  await expect.poll(() => status(T(3)), { timeout: 20_000 }).toBe("REASSIGNED");
  expect(await orderOf("ravi")).toEqual([T(3)]);
  expect(await orderOf("sita")).toEqual([T(1), T(2)]);
  await s.goto("/app/notifications");
  await expect(s.getByText(`Taken off you: ${T(3)}`).first()).toBeVisible();
  // Refused, with the reason.
  await escalate(T(1), "Too much work today");
  await expect.poll(() => status(T(1))).toBe("PENDING");
  await p.goto("/app/notifications?tab=requests");
  b = block(T(1));
  await b.getByText("Keep it with Sita").click();
  await b.getByRole("textbox", { name: "Why it stays with Sita" }).fill("Please do this first");
  await b.getByRole("button", { name: "Keep it with them" }).click();
  await expect.poll(() => status(T(1)), { timeout: 20_000 }).toBe("KEPT");
  // More time.
  await escalate(T(2), "Papers come tomorrow");
  await expect.poll(() => status(T(2))).toBe("PENDING");
  await p.goto(`/app/tasks/${await taskId(T(2))}`);
  await p.getByText("Give more time").click();
  const due = new Date(Date.now() + 5.5 * 3600_000 + 2 * 86_400_000).toISOString().slice(0, 16);
  await p.getByRole("textbox", { name: "New due date" }).or(p.locator("input[name=dueAt]")).first().fill(due);
  await p.getByRole("button", { name: "Save the new date" }).click();
  await expect.poll(() => status(T(2)), { timeout: 20_000 }).toBe("MORE_TIME");
  await p.reload();
  await shot(p, "6c-decided");
  await s.goto("/app/notifications");
  await expect(s.getByText(new RegExp(`More time, till .*${T(2)}`)).first()).toBeVisible();
});

test("7 – the owner can call a task off after an escalation", async () => {
  await escalate(T(1), "The client has closed the branch");
  await expect.poll(() => status(T(1))).toBe("PENDING");
  const p = pages.owner;
  await p.goto(`/app/tasks/${await taskId(T(1))}`);
  await p.getByText("Call off the task").first().click();
  await p.getByRole("button", { name: "Call off the task" }).click();
  const yes = p.getByRole("alertdialog").getByRole("button").last();
  if (await yes.isVisible({ timeout: 3000 }).catch(() => false)) await yes.click();
  await expect.poll(() => status(T(1)), { timeout: 20_000 }).toBe("CALLED_OFF");
  expect((await q<{ status: string }>(`SELECT status FROM tasks WHERE id = $1`, [await taskId(T(1))]))[0].status).toBe("CANCELLED");
  expect(await orderOf("sita")).toEqual([T(2)]);
});

test("8 – post-lunch review: the lead checks each person; remarks reach them; staff have no such tab", async () => {
  const p = pages.lena, s = pages.sita;
  await p.goto("/app/timesheet?tab=midday");
  await expect(p.getByText("Still to review").first()).toBeVisible();
  await expect(p.getByRole("heading", { name: "Omi Other" })).toHaveCount(0);
  await expect(card(p, "Ravi Staff").getByText(T(3))).toBeVisible(); // given today, own list never opened
  await shot(p, "8a-review");
  const c = card(p, "Sita Staff");
  await c.getByRole("button", { name: "Needs attention…" }).click();
  await c.getByRole("textbox", { name: "What needs Sita's attention?" }).fill("Finish the Beta papers first");
  await c.getByRole("button", { name: "Send to Sita" }).click();
  await expect.poll(async () => (await q<{ outcome: string }>(`SELECT outcome FROM midday_reviews WHERE employee_id = $1`, [ids.sita]))[0]?.outcome, { timeout: 20_000 }).toBe("ATTENTION");
  await p.reload();
  await card(p, "Ravi Staff").getByRole("button", { name: "On track", exact: true }).click();
  await expect.poll(async () => (await q<{ outcome: string }>(`SELECT outcome FROM midday_reviews WHERE employee_id = $1`, [ids.ravi]))[0]?.outcome, { timeout: 20_000 }).toBe("ON_TRACK");
  await p.reload();
  await shot(p, "8b-reviewed");
  await s.goto("/app/timesheet?tab=plan");
  await expect(s.getByText("Finish the Beta papers first").first()).toBeVisible();
  await expect(s.getByRole("link", { name: "Post-lunch review" })).toHaveCount(0);
  await s.goto("/app/timesheet?tab=midday");
  await expect(s.getByText("Still to review")).toHaveCount(0);
  await pages.owner.goto("/app/timesheet?tab=midday&scope=all");
  await expect(pages.owner.getByRole("heading", { name: "Omi Other" })).toBeVisible();
  await pages.owner.getByRole("button", { name: /^Mark all \d+ on track/ }).or(card(pages.owner, "Omi Other").getByRole("button", { name: "On track", exact: true })).first().click();
  const yes = pages.owner.getByRole("alertdialog").getByRole("button").last();
  if (await yes.isVisible({ timeout: 3000 }).catch(() => false)) await yes.click();
  await expect.poll(async () => (await q(`SELECT 1 FROM midday_reviews WHERE employee_id = $1`, [ids.omi])).length, { timeout: 20_000 }).toBe(1);
});

test("9 – every page still opens for owner, lead and staff, also on a phone", async () => {
  test.setTimeout(420_000);
  const urls = ["/app", "/app/tasks", "/app/tasks?view=board", "/app/tasks?scope=order", "/app/timesheet", "/app/timesheet?tab=plan", "/app/timesheet?tab=team-plans", "/app/timesheet?tab=midday", "/app/attendance", "/app/trackers", "/app/trackers?tab=utility", "/app/penalties", "/app/exceptions", "/app/notifications?tab=requests", "/app/payroll"];
  const bad: string[] = [];
  await Promise.all(["owner", "lena", "sita"].map(async (who) => {
    const p = pages[who];
    await p.setViewportSize({ width: 390, height: 844 });
    for (const url of urls) {
      const r = await p.goto(url, { waitUntil: "load" });
      await p.waitForLoadState("networkidle").catch(() => undefined);
      await expect(p.locator("h1").filter({ visible: true }).first()).toBeVisible();
      if (r && r.status() >= 400) bad.push(`${who} ${url} ${r.status()}`);
      if (await p.getByText(/Something went wrong|Application error/i).count()) bad.push(`${who} ${url} error page`);
      const wide = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (wide > 2) bad.push(`${who} ${url} is ${wide}px too wide on a phone`);
      if (who !== "sita" || !/midday|order/.test(url)) if (/midday|scope=order|tab=plan$|\/attendance$|tab=utility$/.test(url)) await shot(p, `9-${who}-${url.replace(/\W+/g, "_")}`);
    }
  }));
  expect(bad, bad.join("\n")).toEqual([]);
});

test("10 – the scheduled call tells the Team Lead when lunch ends (runs every 15 minutes)", async () => {
  test.setTimeout(19 * 60_000);
  const note = async () => (await q<{ title: string }>(`SELECT n.title FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.organization_id = $1 AND n.type = 'midday.review' AND u.email = $2`, [org, mail("lena")]))[0]?.title;
  await expect.poll(note, { timeout: 18 * 60_000, intervals: [10_000] }).toMatch(/Post-lunch review: 2 people to check/);
});
