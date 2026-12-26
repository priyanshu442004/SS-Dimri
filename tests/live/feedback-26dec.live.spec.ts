import { existsSync, mkdirSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient, seedTeam, workedDay } from "../e2e/rules-db";

// Live check of the round of 26 Dec 2026 (ERP Developer Tasks 1–28) in a throw-away @e2e.invalid firm
// (`npm run test:e2e:cleanup` removes it). Jia (junior) → Mira (mid) → Sonu (senior) → owner; Anu is administrator.
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Dec26 Firm ${run}`, email: `dec26-${run}@e2e.invalid`, password: "Dec26-Pass-12345" };
const mail = (k: string) => `dec26-${k}-${run}@e2e.invalid`;
const SHOTS = "test-results/visual/dec26";
const ALPHA = `Alpha Vision ${run}`, BETA = `Beta Waiting ${run}`, GAMMA = `Gamma Clash ${run}`;
const iso = (n = 0) => new Date(Date.now() + 5.5 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
const month = iso().slice(0, 7);
const lastMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 0)).toISOString().slice(0, 7);
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const WHO = ["jia", "mira", "sonu", "anu"] as const;

test.describe.configure({ mode: "default", timeout: 110_000 });
test.use({ actionTimeout: 20_000 });
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows as R[];
let org = "";
const client: Record<string, string> = {};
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
const row = (p: Page, name: string) => p.getByRole("row", { name: new RegExp(name) }).filter({ visible: true });
const toast = (p: Page, text: RegExp | string) => expect(p.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
const card = (p: Page, title: string | RegExp) => p.locator("section").filter({ has: p.getByRole("heading", { name: title }) }).last();
const pick = async (p: Page, label: string | RegExp, name: string) => {
  await p.getByRole("combobox", { name: label }).first().fill(name.slice(0, 12));
  await p.getByRole("option", { name: new RegExp(name) }).first().click();
};
const xlsx = async (p: Page, url: string) => {
  const x = await p.request.get(url);
  expect(x.status(), url).toBe(200);
  return Object.entries(unzipSync(new Uint8Array(await x.body()))).filter(([n]) => n.endsWith(".xml")).map(([, b]) => strFromU8(b)).join("");
};

/** One compliance task with its filing, as the ERP makes it. Returns the task id; a title already there is kept. */
async function addTask(v: { title: string; code: string; client: string; due: string; status: string; maker?: string; checker?: string; stage?: number; unallocated?: boolean }): Promise<string> {
  const had = await q<{ id: string }>(`SELECT id FROM tasks WHERE organization_id = $1 AND title = $2`, [org, v.title]);
  if (had[0]) return had[0].id;
  const [t] = await q<{ id: string }>(`INSERT INTO tasks (id, organization_id, client_id, title, status, due_at, maker_employee_id, checker_employee_id, workflow_code, stage_no, created_at, updated_at)
    SELECT gen_random_uuid(), $1, $2, $3, $4::"TaskStatus", ($5::date + time '18:30') AT TIME ZONE 'Asia/Kolkata', $6, $7, i.workflow_code, $8, now(), now() FROM compliance_items i WHERE i.organization_id IS NULL AND i.code = $9 RETURNING id`,
  [org, v.client, v.title, v.status, v.due, v.maker ?? null, v.checker ?? null, v.stage ?? 0, v.code]);
  if (v.maker) await pool.query(`INSERT INTO task_assignments (id, task_id, employee_id) VALUES (gen_random_uuid(), $1, $2)`, [t.id, v.maker]);
  await pool.query(`INSERT INTO compliance_entries (id, organization_id, client_id, compliance_item_id, task_id, department, compliance_type, due_date, period_label, auto_created, unallocated, responsible_employee_id, created_at, updated_at)
    SELECT gen_random_uuid(), $1, $2, i.id, $3, i.department, i.name, $4::date, $5, true, $6, $7, now(), now() FROM compliance_items i WHERE i.organization_id IS NULL AND i.code = $8`,
  [org, v.client, t.id, v.due, `Test ${v.title.slice(0, 20)}`, !!v.unallocated, v.maker ?? null, v.code]);
  return t.id;
}
const status = async (id: string) => (await q<{ s: string }>(`SELECT status::text AS s FROM tasks WHERE id = $1`, [id]))[0].s;
const T = (s: string) => `${s} ${run}`;

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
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
      { key: "jia", name: "Jia Junior", email: mail("jia"), role: "STAFF", reportsTo: "mira", salary: 30000 },
      { key: "mira", name: "Mira Mid", email: mail("mira"), role: "SENIOR", reportsTo: "sonu", salary: 45000 },
      { key: "sonu", name: "Sonu Senior", email: mail("sonu"), role: "SENIOR", salary: 60000 },
      { key: "anu", name: "Anu Admin", email: mail("anu"), role: "ADMIN", salary: 70000 },
    ]);
    const a = await seedClient(org, ALPHA);
    await seedClient(org, BETA);
    const g = await seedClient(org, GAMMA);
    await pool.query(`INSERT INTO team_allocations (id, organization_id, client_id, employee_id, start_date, status, frequency, resource_type, reports_to_employee_id, created_at, updated_at)
      VALUES (gen_random_uuid(), $1, $2, $3, '2026-04-01', 'ACTIVE', 'DAILY', 'Dedicated', $4, now(), now())`, [org, a, ids.jia, ids.mira]);
    const has = (c: string, codes: string[]) => pool.query(`INSERT INTO client_compliances (id, client_id, compliance_item_id, created_at) SELECT gen_random_uuid(), $1, i.id, now() FROM compliance_items i WHERE i.organization_id IS NULL AND i.code = ANY($2)`, [c, codes]);
    await has(a, ["GSTR1", "GSTR3B", "GSTR9"]);
    await has(g, ["CMP08", "GSTR3B"]);
    await pool.query(`UPDATE clients SET departments = ARRAY['GST'] WHERE organization_id = $1`, [org]);
    await workedDay(org, ids.jia, iso(), "00:01", null, { eod: false });
  }
  for (const e of await q<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE organization_id = $1`, [org])) emp[/dec26-(\w+)-/.exec(e.email)?.[1] ?? "owner"] = e.id;
  for (const [k, name] of [["alpha", ALPHA], ["beta", BETA], ["gamma", GAMMA]]) client[k] = (await q<{ id: string }>(`SELECT id FROM clients WHERE organization_id = $1 AND lower(trade_name) = lower($2)`, [org, name]))[0].id;
  pages.owner = await signedIn(browser, "owner", owner.email);
  for (const k of WHO) pages[k] = await signedIn(browser, k, mail(k));
});

test("1, 16, 17, 22 – approve only with the ARN; bulk approve, send back, N.A.; own work goes to someone else", async () => {
  const mk = (s: string, over: Partial<Parameters<typeof addTask>[0]> = {}) => addTask({ title: T(s), code: "GSTR3B", client: client.alpha, due: `${month}-20`, status: "PENDING_REVIEW", maker: emp.jia, stage: 1, ...over });
  const one = await mk("Review one"), two = await mk("Review two"), three = await mk("Review three"), back = await mk("Review back"), na = await mk("Review na"), own = await mk("Anu own work", { maker: emp.anu });
  const p = pages.anu;
  await p.goto("/app/tasks?scope=review&state=all");
  await expect(row(p, T("Review one"))).toBeVisible();
  await expect(p.getByText(T("Anu own work"))).toHaveCount(0); // never in the own review list
  await shot(p, "01-review-list");
  await row(p, T("Review one")).getByRole("button", { name: /^Approve/ }).click();
  await toast(p, /Enter the ARN/);
  expect(await status(one)).toBe("PENDING_REVIEW");
  await row(p, T("Review one")).getByLabel(/^ARN.* of /).fill("pending");
  await row(p, T("Review one")).getByRole("button", { name: /^Approve/ }).click();
  await toast(p, /is not a valid ARN/);
  await row(p, T("Review one")).getByLabel(/^ARN.* of /).fill("AA0712260011111");
  await row(p, T("Review one")).getByRole("button", { name: /^Approve/ }).click();
  await expect.poll(() => status(one)).toBe("COMPLETED");
  expect(await q(`SELECT 1 FROM compliance_entries WHERE task_id = $1 AND filing_reference = 'AA0712260011111' AND filed_on IS NOT NULL AND action_taken`, [one])).toHaveLength(1);
  // Two ticked, one with its number: only that one is approved, and the bar says why the other was not.
  for (const s of ["Review two", "Review three"]) await row(p, T(s)).getByLabel(`Tick ${T(s)}`).check();
  await row(p, T("Review two")).getByLabel(/^ARN.* of /).fill("AA0712260022222");
  await p.getByRole("button", { name: "Approve ticked" }).click();
  await expect.poll(() => status(two)).toBe("COMPLETED");
  await expect(p.getByRole("alert").filter({ hasText: T("Review three") })).toBeVisible();
  expect(await status(three)).toBe("PENDING_REVIEW");
  await shot(p, "01-bulk-partly");
  await row(p, T("Review back")).getByLabel(`Tick ${T("Review back")}`).check();
  await p.getByRole("button", { name: "Send back ticked" }).click();
  await p.getByLabel("What needs to change in the ticked tasks").fill("Match with 2B");
  await p.getByRole("button", { name: "Send back", exact: true }).first().click();
  await expect.poll(() => status(back)).toBe("CHANGES_REQUESTED");
  await row(p, T("Review na")).getByLabel(`Tick ${T("Review na")}`).check();
  await p.getByRole("button", { name: "Not applicable (N.A.)" }).click();
  await p.getByLabel("Reason, not applicable").fill("Registration cancelled");
  await p.getByRole("button", { name: "Mark N.A." }).click();
  await expect.poll(() => status(na)).toBe("CANCELLED");
  expect((await q<{ r: string }>(`SELECT cancel_reason AS r FROM tasks WHERE id = $1`, [na]))[0].r).toBe("NOT_APPLICABLE");
  await p.goto(`/app/tasks/${na}`);
  await toast(p, /Not applicable/);
  await shot(p, "11-cancel-reason");
  // The owner approves Anu's own work.
  await pages.owner.goto("/app/tasks?scope=review&state=all");
  await row(pages.owner, T("Anu own work")).getByLabel(/^ARN.* of /).fill("AA0712260033333");
  await row(pages.owner, T("Anu own work")).getByRole("button", { name: /^Approve/ }).click();
  await expect.poll(() => status(own)).toBe("COMPLETED");
});

test("1 – the junior cannot tick 'filed' without the number; an old filing shows 'number pending'", async () => {
  const id = await addTask({ title: T("Step task"), code: "GSTR3B", client: client.alpha, due: `${month}-20`, status: "ASSIGNED", maker: emp.jia, checker: emp.mira });
  const j = pages.jia;
  await j.goto(`/app/tasks/${id}`);
  const steps = await j.getByLabel("Step reached").locator("option").allInnerTexts();
  const filed = steps.findIndex((s) => /filed|filing/i.test(s) && /ARN|3B|return/i.test(s));
  await j.getByLabel("Step reached").selectOption({ index: steps.length - 1 });
  await expect(j.getByPlaceholder("As on the portal's acknowledgement")).toBeVisible();
  await shot(j, `01-step-needs-number-${filed}`);
  await j.getByPlaceholder("As on the portal's acknowledgement").fill("AA0712260044444");
  await j.getByRole("button", { name: "Update step" }).click();
  await expect.poll(async () => (await q(`SELECT 1 FROM compliance_entries WHERE task_id = $1 AND filing_reference = 'AA0712260044444'`, [id])).length).toBe(1);
  const old = await addTask({ title: T("Old filing"), code: "GSTR1", client: client.alpha, due: `${month}-11`, status: "COMPLETED", maker: emp.jia, stage: 9 });
  await pool.query(`UPDATE compliance_entries SET action_taken = true, action_taken_on = now() WHERE task_id = $1`, [old]);
  const p = pages.owner;
  await p.goto(`/app/trackers?tab=gst&reg=gst&month=${month}`);
  await expect(p.getByText("Filed – number pending").first()).toBeVisible();
  await shot(p, "01-number-pending-register");
  await p.goto(`/app/trackers?tab=gst&reg=steps&month=${month}`);
  await shot(p, "01-number-pending-steps");
});

test("months – Trackers and Compliance open on this month only; older open work is said and one click away", async () => {
  const old = T("Older month task");
  const id = await addTask({ title: old, code: "GSTR3B", client: client.alpha, due: `${lastMonth}-20`, status: "ASSIGNED", maker: emp.jia, checker: emp.mira });
  for (const who of ["owner", "mira", "jia"]) {
    const p = pages[who];
    await p.goto("/app/trackers");
    await expect(p.getByText(`due in ${monthName(month)}`).first(), who).toBeVisible();
    await expect(p.locator(`a[href="/app/tasks/${id}"]`), who).toHaveCount(0);
    await expect(p.getByText(/from earlier months/).first(), who).toBeVisible();
    await shot(p, `month-trackers-${who}`);
    await p.getByRole("link", { name: "All months" }).first().click();
    await expect(p.locator(`a[href="/app/tasks/${id}"]`).first(), who).toBeVisible();
  }
  const p = pages.owner;
  await p.goto("/app/compliances?dept=GST");
  await expect(p.getByText(`due in ${monthName(month)}`)).toBeVisible();
  await expect(p.getByText(/from earlier months still open/)).toBeVisible();
  await shot(p, "month-compliance");
  await p.getByRole("link", { name: "All months" }).click();
  await expect(p.getByText("all months", { exact: true })).toBeVisible();
});

test("2, 11, 15 – unticking a compliance closes its task; clashes are said while ticking; a cancelled task is not made again", async () => {
  const p = pages.owner;
  const id = await addTask({ title: T("Gamma 3B"), code: "GSTR3B", client: client.gamma, due: `${month}-20`, status: "ASSIGNED", maker: emp.jia });
  await p.goto(`/app/clients/${client.gamma}?tab=details`);
  const warn = p.getByRole("alert").filter({ hasText: "Please check the compliances ticked" });
  await expect(warn).toContainText("composition dealer");
  await shot(p, "15-clash");
  if ((await status(id)) !== "CANCELLED") {
    await p.locator("label", { hasText: "GSTR-3B" }).getByRole("checkbox").and(p.locator(":checked")).first().uncheck();
    await expect(warn).toHaveCount(0);
    await p.getByRole("button", { name: "Save details" }).click();
    await toast(p, /open task of the removed compliances was closed/);
    await expect.poll(() => status(id)).toBe("CANCELLED");
  }
  expect((await q<{ r: string }>(`SELECT cancel_reason AS r FROM tasks WHERE id = $1`, [id]))[0].r).toBe("REMOVED");
  await p.goto(`/app/clients/${client.gamma}?tab=details`);
  await p.getByRole("button", { name: "Save details" }).click();
  await toast(p, /^Saved/);
  expect(await q(`SELECT 1 FROM compliance_entries e JOIN tasks t ON t.id = e.task_id WHERE e.client_id = $1 AND t.status <> 'CANCELLED' AND e.compliance_item_id = (SELECT id FROM compliance_items WHERE organization_id IS NULL AND code = 'GSTR3B')`, [client.gamma])).toHaveLength(0);
});

test("3, 17 – tasks of a client without a team belong to nobody, and go to the team once it is allocated", async () => {
  const a = await addTask({ title: T("Beta 3B"), code: "GSTR3B", client: client.beta, due: `${month}-20`, status: "PENDING", unallocated: true });
  await addTask({ title: T("Beta R1"), code: "GSTR1", client: client.beta, due: `${month}-11`, status: "PENDING", unallocated: true });
  const p = pages.anu;
  if ((await status(a)) === "PENDING") {
    await pages.jia.goto("/app/tasks?state=all");
    await expect(pages.jia.getByText(T("Beta 3B"))).toHaveCount(0);
    await p.goto("/app/tasks?scope=unallocated");
    await expect(row(p, BETA)).toContainText("2 tasks");
    await expect(row(p, BETA)).toContainText("Not allocated");
    await shot(p, "03-not-allocated");
    await p.goto("/app/allocations/bulk");
    await pick(p, /Team member to allocate/, "Jia Junior");
    await p.getByLabel("Search clients").fill(BETA);
    await p.locator("label", { hasText: BETA }).getByRole("checkbox").check();
    await p.getByLabel("Allow overlap with their other allocations").check(); // Jia is on Alpha all day
    await shot(p, "27-bulk-allocate");
    await p.getByRole("button", { name: /^Allocate to 1 client/ }).click();
    await toast(p, /Allocation: all 1 done/);
    await expect.poll(() => status(a), { timeout: 40_000 }).toBe("ASSIGNED");
  }
  expect((await q<{ m: string }>(`SELECT maker_employee_id AS m FROM tasks WHERE id = $1`, [a]))[0].m).toBe(emp.jia);
  await pages.jia.goto("/app/tasks?state=all");
  await expect(pages.jia.getByText(T("Beta 3B")).filter({ visible: true }).first()).toBeVisible();
});

test("2, 5, 15, 23 – Set-up checks: every list, its Excel, closing and joining; only administrators open it", async () => {
  const p = pages.anu;
  const gone = await addTask({ title: T("Removed TAR"), code: "TAR", client: client.alpha, due: `${month}-30`, status: "ASSIGNED", maker: emp.jia });
  const typed = ["Alpha vision ", "ALPHA VISION. ", "Alpha-Vision "].map((s) => s + run);
  if (!(await q(`SELECT 1 FROM timesheet_entries WHERE organization_id = $1`, [org])).length)
    for (const n of [...typed, `Unknown Trader ${run}`]) await pool.query(`INSERT INTO timesheet_entries (id, organization_id, employee_id, work_date, client_name_text, work_details, approx_minutes, status, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3::date, $4, 'Books', 60, 'SUBMITTED', now(), now())`, [org, emp.jia, iso(-1), n]);
  await p.goto("/app/data-checks");
  await expect(row(p, ALPHA)).toBeVisible();
  await expect(row(p, ALPHA)).toContainText("Jia Junior");
  await shot(p, "05-no-location");
  expect(await xlsx(p, "/app/data-checks/export?list=places")).toContain(ALPHA);
  await p.goto(`/app/clients/${client.alpha}`);
  await expect(p.getByText(/No location is set for this client/)).toBeVisible();
  await shot(p, "05-client-warning");
  await p.goto("/app/data-checks?tab=combos");
  await shot(p, "15-clash-list");
  expect((await p.request.get("/app/data-checks/export?list=combos")).status()).toBe(200);
  if ((await status(gone)) !== "CANCELLED") {
    await p.goto("/app/data-checks?tab=removed");
    await expect(row(p, T("Removed TAR"))).toBeVisible();
    expect(await xlsx(p, "/app/data-checks/export?list=removed")).toContain("Removed TAR");
    await row(p, T("Removed TAR")).getByRole("checkbox").check();
    await p.getByPlaceholder("e.g. Agreed on 28 Dec").fill("Agreed");
    await p.getByRole("button", { name: "Close ticked" }).click();
    await shot(p, "02-close-together");
    await p.getByRole("button", { name: /^Yes, close 1/ }).click();
    await expect.poll(() => status(gone)).toBe("CANCELLED");
  }
  await p.goto("/app/data-checks?tab=names");
  await shot(p, "23-typed-names");
  const join = p.getByRole("button", { name: "Join all 1 recognised" });
  if (await join.isVisible().catch(() => false)) await join.click();
  await expect.poll(async () => (await q(`SELECT 1 FROM timesheet_entries WHERE organization_id = $1 AND client_id = $2 AND lower(client_name_text) = lower($3)`, [org, client.alpha, ALPHA])).length).toBe(3);
  await expect(p.getByText(`Unknown Trader ${run}`, { exact: true })).toBeVisible();
  await pages.sonu.goto("/app/data-checks");
  await expect(pages.sonu.getByRole("heading", { name: "Set-up checks" })).toHaveCount(0);
});

test("6, 26 – a card bill keeps only the last four digits; its payment is verified on the list", async () => {
  const p = pages.anu;
  if (!(await q(`SELECT 1 FROM utility_bills WHERE organization_id = $1`, [org])).length) {
    await p.goto("/app/trackers?tab=utility&sub=add");
    await p.getByLabel(/^Utility \/ bill name/).fill("Test Card No. 4111111111111111");
    await p.getByLabel("Account / consumer no.").fill("4111 1111 1111 1111");
    await p.getByLabel(/^Last due date/).fill(iso(1));
    for (const [l, n] of [[/^Maker/, "Jia Junior"], [/^Checker/, "Anu Admin"]] as const) {
      const box = p.getByLabel(l).first();
      if ((await box.evaluate((e) => e.tagName)) === "SELECT") await box.selectOption({ label: (await box.locator("option").allInnerTexts()).find((t) => t.includes(n))! });
      else await pick(p, l, n);
    }
    await shot(p, "06-bill-form");
    await p.getByRole("button", { name: "Add bill" }).click();
    await expect.poll(async () => (await q(`SELECT 1 FROM utility_bills WHERE organization_id = $1`, [org])).length).toBe(1);
  }
  const [b] = await q<{ id: string; name: string; account_number: string }>(`SELECT id, name, account_number FROM utility_bills WHERE organization_id = $1`, [org]);
  expect([b.name, b.account_number]).toEqual(["Test Card No. •••• 1111", "•••• 1111"]);
  if (!(await q(`SELECT 1 FROM utility_bill_payments WHERE organization_id = $1`, [org])).length)
    await pool.query(`INSERT INTO utility_bill_payments (id, organization_id, bill_id, due_date, paid_on, amount, reference, paid_by_id, created_at) SELECT gen_random_uuid(), $1, $2, $3::date, $3::date, 1500, 'UTR123456', u.id, now() FROM users u WHERE u.email = $4`, [org, b.id, iso(), mail("jia")]);
  await p.goto("/app/trackers?tab=utility");
  await expect(p.getByText("•••• 1111").first()).toBeVisible();
  await expect(p.getByText("4111111111111111")).toHaveCount(0);
  await shot(p, "26-verify-on-list");
  const v = p.getByRole("button", { name: "Verify" }).first();
  if (await v.isVisible().catch(() => false)) await v.click();
  await expect.poll(async () => (await q(`SELECT 1 FROM utility_bill_payments WHERE organization_id = $1 AND verified_at IS NOT NULL`, [org])).length).toBe(1);
});

test("7, 14 – GSTR-4 is due on 30 June; the rule shows how many days before is the internal date", async () => {
  const p = pages.owner;
  await p.goto("/app/compliances?tab=calendar&dept=GST");
  await expect(row(p, "GSTR-4").first()).toContainText("30 June");
  await p.goto("/app/compliances?tab=rules&dept=GST");
  await shot(p, "14-rules");
  await expect(p.getByText(/internal/i).first()).toBeVisible();
});

test("13 – a late task shows the statutory date and has a target ahead", async () => {
  const j = pages.jia;
  await addTask({ title: T("Late one"), code: "GSTR3B", client: client.alpha, due: iso(-6), status: "ASSIGNED", maker: emp.jia });
  await j.goto("/app/tasks?state=all");
  await expect(row(j, T("Late one")).first()).toContainText(/[Ss]tatutory/);
  await shot(j, "13-statutory-date");
});

test("20, 19 – the EOD reason comes from the list; 'data awaited' reaches the Client Pending Report by itself", async () => {
  const j = pages.jia;
  const task = T("Typed plan line");
  let [plan] = await q<{ id: string; e: Date | null }>(`SELECT id, eod_submitted_at AS e FROM daily_plans WHERE employee_id = $1 AND plan_date = $2::date`, [emp.jia, iso()]);
  if (!plan) [plan] = await q(`INSERT INTO daily_plans (id, organization_id, employee_id, plan_date, plan_submitted_at, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3::date, now(), now(), now()) RETURNING id, eod_submitted_at AS e`, [org, emp.jia, iso()]);
  if (!(await q(`SELECT 1 FROM daily_plan_items WHERE plan_id = $1 AND task = $2`, [plan.id, task])).length)
    await pool.query(`INSERT INTO daily_plan_items (id, plan_id, client_id, client_name, task, origin, sort_order, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'PLANNED', 1, now(), now())`, [plan.id, client.alpha, ALPHA, task]);
  if (!plan.e) {
    await j.goto("/app/timesheet?tab=plan");
    const c = card(j, "EOD report (your timesheet)");
    // Everything else done, this line pending.
    for (const g of await c.getByRole("radiogroup").all()) if (await g.isVisible()) await g.getByText("Pending", { exact: true }).click();
    for (const g of await c.locator("fieldset").all()) if (await g.isVisible()) await g.getByText("Pending", { exact: true }).click();
    const reasons = c.getByRole("combobox", { name: /^Reason/ });
    expect((await reasons.first().locator("option").allInnerTexts()).slice(1, 3)).toEqual(["Data awaited from client", "Payment awaited from client"]);
    await shot(j, "20-reason-list");
    for (const r of await reasons.all()) if (await r.isVisible()) await r.selectOption("Data awaited from client");
    await c.getByRole("button", { name: "File EOD report" }).click();
    await expect.poll(async () => (await q(`SELECT 1 FROM daily_plans WHERE id = $1 AND eod_submitted_at IS NOT NULL`, [plan.id])).length, { timeout: 40_000 }).toBe(1);
  }
  await pages.owner.goto("/app/timesheet?tab=report");
  await expect(pages.owner.getByText(task).first()).toBeVisible();
  await shot(pages.owner, "19-client-pending");
});

test("18 – a plan can be approved after its EOD, on the list and in the exception report", async () => {
  const day = iso(-2);
  if (!(await q(`SELECT 1 FROM daily_plans WHERE employee_id = $1 AND plan_date = $2::date`, [emp.jia, day])).length) await workedDay(org, emp.jia, day, "09:30", "18:30");
  const s = pages.mira;
  await s.goto(`/app/exceptions?tab=plans&from=${iso(-3)}&to=${iso()}`);
  const r = row(s, "Jia Junior").filter({ hasText: new RegExp(day.slice(8)) }).first();
  await shot(s, "18-plan-approval");
  if (await r.isVisible().catch(() => false)) await r.getByRole("button", { name: "Approve" }).click();
  await expect.poll(async () => (await q(`SELECT 1 FROM daily_plans WHERE employee_id = $1 AND plan_date = $2::date AND approved_at IS NOT NULL`, [emp.jia, day])).length).toBe(1);
});

test("21 – the dashboard shows the same figures as the lists behind it", async () => {
  await addTask({ title: T("Count me"), code: "GSTR3B", client: client.alpha, due: `${month}-20`, status: "PENDING_REVIEW", maker: emp.jia });
  for (const who of ["mira", "sonu"]) {
    const s = pages[who];
    await s.goto("/app/senior");
    const n = async (label: string) => Number((await s.locator("a", { hasText: label }).first().innerText()).match(/\d+/)![0]);
    const tasks = await n("Awaiting my review"), sheet = await n("Timesheet entries to review");
    await shot(s, `21-dashboard-${who}`);
    await s.goto("/app/tasks?scope=review&state=all");
    await expect(s.getByRole("button", { name: /^Approve(?! ticked)/ }).filter({ visible: true }), `${who} tasks`).toHaveCount(tasks);
    await s.goto("/app/timesheet?tab=pending");
    await expect(s.getByRole("heading", { name: `Waiting for review (${sheet})` }), `${who} timesheet`).toBeVisible();
  }
});

test("23 – the timesheet and the plan offer clients from the list only", async () => {
  const j = pages.jia;
  await j.goto(`/app/timesheet?tab=daily&date=${iso()}`);
  await expect(j.getByLabel(/not in (the )?list/i)).toHaveCount(0);
  await expect(j.getByRole("combobox", { name: /^Client/ }).first()).toBeVisible();
  await shot(j, "23-daily-log");
});

test("8, 9, 12 – a leave request is seen only by the chosen senior; the advance names its salary month", async () => {
  const j = pages.jia;
  await j.goto("/app/attendance?tab=leave");
  if (!(await q(`SELECT 1 FROM leave_requests WHERE organization_id = $1`, [org])).length) {
    await expect(j.getByLabel("Send request to").first()).toHaveValue(emp.mira);
    await j.getByLabel(/^From( \*)?$/).first().fill(iso(9));
    await j.getByLabel("Reason").first().fill("Family function 26");
    await shot(j, "09-junior-leave");
    await j.getByRole("button", { name: "Request leave" }).click();
    await expect(j.getByText(/With Mira Mid/).first()).toBeVisible();
  }
  for (const url of ["/app/notifications?tab=requests", "/app/attendance?tab=leave"]) {
    await pages.mira.goto(url);
    await expect(pages.mira.getByText("Family function 26").first(), url).toBeVisible();
    await pages.sonu.goto(url);
    await expect(pages.sonu.getByText("Family function 26"), url).toHaveCount(0);
    await expect(pages.sonu.getByText(/With other seniors/), url).toHaveCount(0);
  }
  await shot(pages.mira, "09-mid-sees");
  await shot(pages.sonu, "09-senior-does-not");
  await j.goto("/app/payroll");
  if (!(await q(`SELECT 1 FROM advance_requests WHERE organization_id = $1`, [org])).length) {
    await j.getByLabel("Advance needed (₹)").fill("6000");
    await j.getByLabel("Deduct from my salary every month (₹)").fill("2000");
    const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 7);
    await j.getByLabel("Deduct in salary of (first month)").fill(next);
    await j.getByLabel("Reason").last().fill("Medical 26");
    await shot(j, "12-advance-form");
    await j.getByRole("button", { name: "Request advance" }).click();
    await expect.poll(async () => (await q(`SELECT 1 FROM advance_requests WHERE organization_id = $1 AND start_month = $2`, [org, next])).length).toBe(1);
  }
  await pages.anu.goto("/app/notifications?tab=requests");
  await expect(pages.anu.getByText("Medical 26").first()).toBeVisible();
  await expect(pages.anu.getByLabel("Deduct in salary of (first month)").first()).not.toHaveValue("");
  await shot(pages.anu, "12-advance-decision");
  await pages.mira.goto("/app/notifications?tab=requests");
  await expect(pages.mira.getByText("Medical 26")).toHaveCount(0);
});

test("4 – an administrator opens Settings and Client & team access", async () => {
  for (const url of ["/app/settings", "/app/settings?tab=locations", "/app/access"]) {
    const r = await pages.anu.goto(url);
    expect(r!.status(), url).toBe(200);
    expect(pages.anu.url(), url).toContain(url.split("?")[0]);
    await shot(pages.anu, `04${url.replace(/\W+/g, "-")}`);
  }
});

test("phones and speed – the changed pages fit and open quickly", async () => {
  const urls: [string, string][] = [["owner", "/app/trackers"], ["owner", "/app/compliances?dept=GST"], ["owner", "/app/allocations/bulk"], ["anu", "/app/tasks?scope=review&state=all"], ["anu", "/app/tasks?scope=unallocated"], ["anu", "/app/data-checks"], ["anu", "/app/data-checks?tab=removed"], ["anu", "/app/data-checks?tab=names"], ["jia", "/app/timesheet?tab=plan"], ["jia", "/app/payroll"], ["mira", "/app/exceptions?tab=plans"], ["mira", "/app/timesheet?tab=pending"]];
  for (const [who, url] of urls) {
    const p = pages[who];
    await p.setViewportSize({ width: 390, height: 850 });
    await p.goto(url);
    await noOverflow(p, `${who} ${url}`);
    await shot(p, `phone-${who}${url.replace(/\W+/g, "-")}`);
    await p.setViewportSize({ width: 1440, height: 900 });
  }
});

test("98 – Add services: the additional nature of service stands on top and is added to the client", async () => {
  const p = pages.owner, name = `Trademark Work ${run}`;
  await p.goto(`/app/clients/${client.beta}?tab=services`);
  const box = p.getByLabel("Additional nature of service (not in the list below)");
  await box.scrollIntoViewIfNeeded();
  await shot(p, "98-services");
  if (!(await q(`SELECT 1 FROM services WHERE organization_id = $1 AND lower(name) = lower($2)`, [org, name])).length) {
    await box.fill(name);
    await p.getByRole("button", { name: "Add services" }).last().click();
    await expect(p.getByText(new RegExp(name, "i")).first()).toBeVisible();
  }
  expect((await q(`SELECT 1 FROM client_services cs JOIN services s ON s.id = cs.service_id WHERE cs.client_id = $1 AND lower(s.name) = lower($2)`, [client.beta, name])).length).toBe(1);
});
