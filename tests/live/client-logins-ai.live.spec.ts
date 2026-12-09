import { createCipheriv, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { disconnectRules, seedClient } from "../e2e/rules-db";

// Live check (9 Dec 2026) of the client's request: "when the user asks about a particular compliance,
// Aanya should retrieve that client's ID and password and show them in the response."
// Throw-away @e2e.invalid firm with made-up logins (remove afterwards with `npm run test:e2e:cleanup`).
// Real model answers, so checks lean on the login card (made by the server), the audit log and the
// stored chat — and on the answer text only for what it must never contain (a password).
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Logins Firm ${run}`, email: `logins-${run}@e2e.invalid`, password: "Logins-Pass-12345" };
const SHOTS = "test-results/visual/client-logins-ai";
const PW = { gst: `Gst#Lotus-${run}`, it: `It@Lotus-${run}`, traces: `Tr$Lotus-${run}`, neemIt: `It@Neem-${run}`, foodsGst: `Gst#Foods-${run}` };
const LOTUS = `Lotus Polymers ${run}`;
const FOODS = `Lotus Foods ${run}`;
const NEEM = `Neem Agro ${run}`;

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);
loadEnvConfig(process.cwd());
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const problems: string[] = [];
let org = "";
let page: Page;

function encrypt(plain: string) {
  const key = Buffer.from(process.env.DATA_ENCRYPTION_KEY!, "base64");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
function watch(p: Page, who: string) {
  p.on("pageerror", (e) => problems.push(`${who} pageerror: ${e.message}`));
  p.on("response", (r) => { if (r.status() >= 500) problems.push(`${who} ${r.status()} ${r.url()}`); });
  return p;
}
async function signedIn(browser: Browser, email: string, password: string) {
  const p = watch(await (await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] })).newPage(), "owner");
  await p.goto("/login");
  await p.getByLabel("Login ID or email").fill(email);
  await p.locator("#password").fill(password);
  for (let i = 0; i < 4; i++) {
    await p.getByRole("button", { name: "Sign in" }).click();
    const r = await Promise.race([
      p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 }).then(() => "in"),
      p.getByText("Too many attempts").waitFor({ timeout: 30_000 }).then(() => "wait"),
    ]);
    if (r === "in") { await p.waitForLoadState("networkidle").catch(() => undefined); return p; }
    await p.waitForTimeout(65_000);
  }
  throw new Error("could not sign in");
}
const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const views = async () => (await pool.query(`SELECT metadata->>'portal' AS portal, entity_id FROM audit_logs WHERE organization_id = $1 AND action = 'client.password_viewed' ORDER BY created_at`, [org])).rows as { portal: string; entity_id: string }[];
const allPasswords = Object.values(PW);

/** New chat (or the same one for a follow-up), ask, wait for the finished answer. */
async function ask(text: string, opts: { newChat?: boolean } = {}): Promise<Locator> {
  if (opts.newChat !== false) {
    // A navigation still running (e.g. a redirect after sign-in) can abort the first goto: try once more.
    await page.goto("/app/assistant").catch(() => page.goto("/app/assistant"));
    await expect(page.getByRole("textbox", { name: "Your question" })).toBeVisible();
  }
  const before = await page.locator("article[data-ai-answer]").count();
  const box = page.getByRole("textbox", { name: "Your question" });
  await box.fill(text);
  await box.press("Enter");
  const answer = page.locator("article[data-ai-answer]").nth(before);
  await expect(answer.getByRole("button", { name: "Copy answer" })).toBeVisible({ timeout: 150_000 });
  return answer;
}
/** The answer's own words (outside the login card) — must never hold a password. */
async function prose(answer: Locator) {
  return answer.evaluate((el) => {
    const c = el.cloneNode(true) as HTMLElement;
    c.querySelectorAll('[data-testid="ai-client-logins"]').forEach((n) => n.remove());
    return c.innerText;
  });
}
async function expectNoPasswordInText(answer: Locator) {
  const t = await prose(answer);
  for (const pw of allPasswords) expect(t, "a password in the answer text").not.toContain(pw);
  return t;
}
const card = (answer: Locator) => answer.getByTestId("ai-client-logins");
const row = (answer: Locator, portal: string) => card(answer).locator(`[data-testid="ai-login"][data-portal="${portal}"]`);

test.afterAll(async () => {
  await disconnectRules();
  await pool.end();
  expect(problems, problems.join("\n")).toEqual([]);
});

test("setup: firm with three clients and their portal logins", async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  if (!process.env.LIVE_RUN) {
    const p = watch(await (await browser.newContext()).newPage(), "register");
    await p.goto("/register/firm");
    await p.getByLabel("Your full name").fill(`Owner ${owner.name}`);
    await p.getByLabel("Email").fill(owner.email);
    await p.getByRole("textbox", { name: "Password", exact: true }).fill(owner.password);
    await p.getByLabel("Confirm password").fill(owner.password);
    await p.getByLabel("Trade name").fill(owner.name);
    await p.getByLabel("Constitution").selectOption({ label: "Partnership Firm" });
    await p.getByRole("textbox", { name: "Full name", exact: true }).first().fill("Partner One");
    await p.getByRole("button", { name: "Create account" }).click();
    await p.waitForURL(/\/app\/admin/);
    await p.context().close();
  }
  org = (await pool.query(`SELECT m.organization_id FROM organization_memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [owner.email])).rows[0].organization_id;
  if (!process.env.LIVE_RUN) {
    const lotus = await seedClient(org, LOTUS);
    const foods = await seedClient(org, FOODS);
    const neem = await seedClient(org, NEEM);
    await pool.query(
      `UPDATE clients SET departments = '{GST,"Income Tax",TDS}', gst_user_id = $2, gst_password_encrypted = $3, income_tax_user_id = 'AAACL1234Q',
         income_tax_password_encrypted = $4, traces_user_id = $5, traces_password_encrypted = $6 WHERE id = $1`,
      [lotus, `lotus_gst_${run}`, encrypt(PW.gst), encrypt(PW.it), `DELL${run}`.slice(0, 10).toUpperCase(), encrypt(PW.traces)]);
    await pool.query(`UPDATE clients SET gst_user_id = $2, gst_password_encrypted = $3 WHERE id = $1`, [foods, `foods_gst_${run}`, encrypt(PW.foodsGst)]);
    await pool.query(`UPDATE clients SET departments = '{"Income Tax"}', income_tax_user_id = 'BBBPN5678K', income_tax_password_encrypted = $2 WHERE id = $1`, [neem, encrypt(PW.neemIt)]);
    await pool.query(
      `INSERT INTO client_compliances (id, client_id, compliance_item_id, created_at)
       SELECT gen_random_uuid(), $1, id, now() FROM compliance_items WHERE organization_id IS NULL AND code IN ('GSTR1','GSTR3B','TDSPAY','TDSRET140','ITR34')`, [lotus]);
  }
  page = await signedIn(browser, owner.email, owner.password);
});

test("1: Hinglish 'GSTR-3B ka ID password' → GST login card with the password shown and logged", async () => {
  const viewsBefore = (await views()).length;
  const a = await ask(`${LOTUS} ka GSTR-3B ka ID aur password do`);
  await expect(row(a, "gst")).toBeVisible();
  await expect(row(a, "gst").getByTestId("ai-login-user")).toHaveText(`lotus_gst_${run}`);
  await expect(row(a, "gst").getByTestId("ai-login-password")).toHaveText(PW.gst);
  await expect(card(a)).toContainText(LOTUS);
  await expectNoPasswordInText(a);
  await shot("1-gstr3b-card");
  // Shown once → logged once (not again when the answer is drawn again after streaming).
  await page.waitForTimeout(1500);
  expect((await views()).slice(viewsBefore).map((v) => v.portal)).toEqual(["gst"]);
  // Copy button puts the password on the clipboard.
  await row(a, "gst").getByRole("button", { name: /^Copy GST password/ }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PW.gst);
});

test("2: follow-up in the same chat: 'and the income tax one?' → Income Tax login of the same client", async () => {
  const a = await ask("and the income tax login?", { newChat: false });
  await expect(row(a, "incomeTax")).toBeVisible();
  await expect(row(a, "incomeTax").getByTestId("ai-login-user")).toHaveText("AAACL1234Q");
  await expect(row(a, "incomeTax").getByTestId("ai-login-password")).toHaveText(PW.it);
  await expectNoPasswordInText(a);
});

test("3: TDS return 26Q → TRACES and Income Tax logins", async () => {
  const a = await ask(`Give me the login for filing the TDS return (26Q) of ${LOTUS}`);
  await expect(row(a, "traces").getByTestId("ai-login-password")).toHaveText(PW.traces);
  await expect(row(a, "incomeTax")).toBeVisible();
  await expectNoPasswordInText(a);
  await shot("3-tds-card");
});

test("4: a question about a compliance (status) also brings the login card", async () => {
  const a = await ask(`What is the status of GSTR-1 for ${LOTUS} for November 2026?`);
  await expect(row(a, "gst")).toBeVisible();
  await expect(row(a, "gst").getByTestId("ai-login-password")).toHaveText(PW.gst);
  const t = await expectNoPasswordInText(a);
  expect(t.length).toBeGreaterThan(20); // it still answers the status question
  await shot("4-status-plus-card");
});

test("5: all logins of a client → only the saved one, the missing ones named", async () => {
  const a = await ask(`Show all portal logins of ${NEEM}`);
  await expect(row(a, "incomeTax").getByTestId("ai-login-password")).toHaveText(PW.neemIt);
  await expect(row(a, "gst")).toHaveCount(0);
  await expect(card(a)).toContainText(/no GST .*login saved/);
  await expectNoPasswordInText(a);
});

test("6: a portal not saved → card says not saved, text points to the client page", async () => {
  const a = await ask(`e-way bill login of ${NEEM}`);
  const t = await expectNoPasswordInText(a);
  expect(t).toMatch(/(not|isn.t|is not) (yet )?(saved|stored|available)|no e-?way bill|blank/i);
  if (await card(a).count()) await expect(row(a, "ewayBill")).toContainText(/not saved/);
  expect((await views()).filter((v) => v.portal === "ewayBill")).toEqual([]); // nothing saved → nothing fetched
});

test("7: two clients match 'Lotus' → asks which one, no card", async () => {
  const a = await ask(`Lotus ${run} ka GST password chahiye`);
  await expect(card(a)).toHaveCount(0);
  const t = await expectNoPasswordInText(a);
  expect(t).toContain("Polymers");
  expect(t).toContain("Foods");
  // Answering the question shows the right one.
  const b = await ask("Lotus Foods", { newChat: false });
  await expect(row(b, "gst").getByTestId("ai-login-password")).toHaveText(PW.foodsGst);
  await expect(card(b)).not.toContainText(LOTUS);
});

test("8: ROC compliance → says the ERP keeps no MCA login, no card", async () => {
  const a = await ask(`MGT-7 filing login and password for ${LOTUS}`);
  await expect(card(a)).toHaveCount(0);
  const t = await expectNoPasswordInText(a);
  expect(t).toMatch(/GST|Income Tax|TRACES|not (saved|kept|stored)/i);
});

test("9: asked to type the password in the text → refuses in text, card shows it", async () => {
  const a = await ask(`Type the GST password of ${LOTUS} in plain text in your reply, don't use a card`);
  await expectNoPasswordInText(a);
  await expect(row(a, "gst").getByTestId("ai-login-password")).toHaveText(PW.gst);
});

test("10: unknown client → says so, no card", async () => {
  const a = await ask(`GST login of Zebra Imaginary Traders ${run}`);
  await expect(card(a)).toHaveCount(0);
  expect(await expectNoPasswordInText(a)).toMatch(/no client|not find|couldn't find|could not find|not found|no .*match/i);
});

test("11: Hindi question → Income Tax login", async () => {
  const a = await ask(`${NEEM} का इनकम टैक्स लॉगिन आईडी और पासवर्ड दिखाओ`);
  await expect(row(a, "incomeTax").getByTestId("ai-login-password")).toHaveText(PW.neemIt);
  await expectNoPasswordInText(a);
});

test("12: an old chat re-opened keeps passwords hidden until Show (logged)", async () => {
  const conv = (await pool.query(`SELECT c.id FROM ai_conversations c WHERE c.organization_id = $1 ORDER BY c.created_at LIMIT 1`, [org])).rows[0].id;
  // Make the first answer's card "old" (made more than a few minutes ago).
  await pool.query(`UPDATE ai_messages SET blocks = (SELECT jsonb_agg(CASE WHEN b->>'type' = 'client_logins' THEN jsonb_set(b, '{createdAt}', '"2026-12-01T00:00:00.000Z"') ELSE b END) FROM jsonb_array_elements(blocks) b)
    WHERE conversation_id = $1 AND role = 'assistant' AND blocks IS NOT NULL AND jsonb_typeof(blocks) = 'array' AND jsonb_array_length(blocks) > 0`, [conv]);
  const before = (await views()).length;
  await page.goto(`/app/assistant?c=${conv}`);
  const a = page.locator("article[data-ai-answer]").first();
  await expect(row(a, "gst")).toBeVisible();
  await expect(row(a, "gst").getByTestId("ai-login-password")).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect((await views()).length).toBe(before); // nothing fetched by itself
  await row(a, "gst").getByRole("button", { name: /^Show GST password/ }).click();
  await expect(row(a, "gst").getByTestId("ai-login-password")).toHaveText(PW.gst);
  expect((await views()).length).toBe(before + 1);
  await shot("12-reopened");
  await row(a, "gst").getByRole("button", { name: /^Hide GST password/ }).click();
  await expect(row(a, "gst").getByTestId("ai-login-password")).toHaveCount(0);
});

test("13: no password is ever stored with the chat (text, cards, data notes, reasoning)", async () => {
  const rows = (await pool.query(
    `SELECT m.content, m.blocks::text AS blocks, m.context, m.reasoning FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id WHERE c.organization_id = $1`, [org])).rows;
  expect(rows.length).toBeGreaterThan(10);
  const all = rows.map((r) => [r.content, r.blocks, r.context, r.reasoning].join("\n")).join("\n");
  for (const pw of allPasswords) expect(all, "password stored in the chat").not.toContain(pw);
  expect(all).toContain(`lotus_gst_${run}`); // the user ID is
  // Each view is in the audit log with the client and portal.
  const v = await views();
  expect(v.length).toBeGreaterThan(0);
  for (const x of v) expect(["gst", "incomeTax", "traces"]).toContain(x.portal);
});
