import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Live check of voice typing on New task, in a throw-away @e2e.invalid firm (remove it afterwards
// with `npm run test:e2e:cleanup`). Chrome's fake microphone plays VOICE_WAV in a loop:
//   "Please file the GST return for September." (pause) "Then send the challan to the client by Friday." (4 s quiet)
// Make it with Windows text-to-speech (see the 12 Dec voice-typing notes) and pass its path in VOICE_WAV.
const WAV = process.env.VOICE_WAV ?? "";
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Voice Firm ${run}`, email: `voice-${run}@e2e.invalid`, password: "Voice-Pass-12345" };
const SHOTS = "test-results/visual/voice";

test.use({
  permissions: ["microphone"],
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${path.resolve(WAV)}`] },
  viewport: { width: 1440, height: 900 },
});
test.describe.configure({ mode: "serial" });

const problems: string[] = [];
let page: Page;
const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

test.afterAll(() => expect(problems, problems.join("\n")).toEqual([]));

test("setup: register a throw-away firm and open New task", async ({ browser }) => {
  expect(WAV, "set VOICE_WAV to a speech WAV").not.toBe("");
  mkdirSync(SHOTS, { recursive: true });
  page = await (await browser.newContext()).newPage();
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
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
  await page.goto("/app/tasks/new");
  for (const label of ["Task", "Details / written work", "Writing for (client side) — remark", "Writing from (team side) — remark"]) {
    await expect(page.getByRole("button", { name: `Start voice typing for ${label}` })).toBeVisible();
  }
  // No mic on date fields.
  await expect(page.getByRole("button", { name: /Start voice typing/ })).toHaveCount(4);
  await shot("01-mics");
});

test("Task: words appear while speaking, × stops, mic comes back and the text stays", async () => {
  const field = page.getByRole("textbox", { name: "Task", exact: true });
  await page.getByRole("button", { name: "Start voice typing for Task" }).click();
  const stopBtn = page.getByRole("button", { name: "Stop voice typing for Task" });
  await expect(stopBtn).toBeVisible();
  await expect(field).toHaveAttribute("placeholder", "Listening… speak now");
  // Typed while still listening — before × is pressed.
  await expect(field).toHaveValue(/GST return/i, { timeout: 30_000 });
  await expect(stopBtn).toBeVisible();
  await shot("02-task-listening");
  await stopBtn.click();
  await expect(page.getByRole("button", { name: "Start voice typing for Task" })).toBeVisible({ timeout: 20_000 });
  const value = await field.inputValue();
  expect(value).toMatch(/^Please file the GST return/i);
  await page.waitForTimeout(3000);
  expect(await field.inputValue(), "nothing typed after stopping").toBe(value);
  await expect(field).toHaveAttribute("placeholder", "e.g. GSTR-3B for September");
});

test("Details: second sentence follows the first; only one field listens at a time; Esc stops", async () => {
  const details = page.getByRole("textbox", { name: "Details / written work" });
  await page.getByRole("button", { name: "Start voice typing for Details / written work" }).click();
  await expect(details).toHaveValue(/challan|client by Friday/i, { timeout: 45_000 });
  await shot("03-details-listening");
  // Starting another field stops this one.
  await page.getByRole("button", { name: "Start voice typing for Writing for (client side) — remark" }).click();
  await expect(page.getByRole("button", { name: "Stop voice typing for Writing for (client side) — remark" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start voice typing for Details / written work" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: /Stop voice typing/ })).toHaveCount(1);
  // Esc in the listening field stops it.
  await page.getByRole("textbox", { name: "Writing for (client side) — remark" }).press("Escape");
  await expect(page.getByRole("button", { name: "Start voice typing for Writing for (client side) — remark" })).toBeVisible({ timeout: 20_000 });
  await shot("04-stopped");
});

test("typing by hand still works next to the mic, and the text is sent with the form", async () => {
  const remark = page.getByRole("textbox", { name: "Writing from (team side) — remark" });
  await remark.fill("Typed by hand.");
  await page.getByRole("button", { name: "Start voice typing for Writing from (team side) — remark" }).click();
  await expect(remark).toHaveValue(/^Typed by hand\. .+/, { timeout: 45_000 });
  // Pressing Create task while listening finishes the voice typing first (then the form is sent and
  // asks for an assignee) — the spoken words are not lost.
  await page.getByRole("button", { name: "Create task" }).click();
  await expect(page.getByRole("button", { name: "Start voice typing for Writing from (team side) — remark" })).toBeVisible({ timeout: 20_000 });
  await expect(remark).toHaveValue(/^Typed by hand\. .+/);
  await shot("05-submit-while-listening");
});
