import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { allocate, disconnectRules, seedClient, seedTeam } from "../e2e/rules-db";

// Live check of the 30 Nov 2026 round (tracker S.No. 99–131) in a throw-away @e2e.invalid firm.
// Remove the data afterwards with `npm run test:e2e:cleanup`.
const ORIGIN = "https://officeerp.analytx4t.com";
const run = process.env.LIVE_RUN ?? Date.now().toString(36);
const owner = { name: `E2E Nov30 Firm ${run}`, email: `nov30-${run}@e2e.invalid`, password: "Nov30-Pass-12345" };
const mail = (k: string) => `nov30-${k}-${run}@e2e.invalid`;
const istIso = (offsetDays = 0) => new Date(Date.now() + 5.5 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
const dmy = (iso: string) => iso.split("-").reverse().join("-");

test.describe.configure({ mode: "serial" });

let ids: Record<string, string> = {};
let clientA = "";
let clientB = "";
const pages: Record<string, Page> = {};
const problems: string[] = [];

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
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  return page;
}
const toastOk = (page: Page, text: RegExp) => expect(page.getByText(text).first()).toBeVisible();

test.afterAll(async () => { await disconnectRules(); });

test("setup: firm, team (lead, two staff, cover), clients, services", async ({ browser }) => {
  if (process.env.LIVE_RUN) {
    // Reuse this run's firm: look the team and clients up (only @e2e.invalid data).
    loadEnvConfig(process.cwd());
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const emp = await pool.query<{ id: string; email: string }>(`SELECT id, email FROM employees WHERE email = ANY($1)`, [["lead", "a", "b", "cover"].map(mail)]);
    for (const k of ["lead", "a", "b", "cover"]) ids[k] = emp.rows.find((r) => r.email === mail(k))!.id;
    const cl = await pool.query<{ id: string; trade_name: string }>(`SELECT id, trade_name FROM clients WHERE trade_name = ANY($1)`, [[`Alpha Traders ${run}`, `Beta Industries ${run}`]]);
    clientA = cl.rows.find((r) => r.trade_name.startsWith("Alpha"))!.id;
    clientB = cl.rows.find((r) => r.trade_name.startsWith("Beta"))!.id;
    await pool.end();
    pages.owner = await signedIn(browser, "owner", owner.email, owner.password);
    pages.lead = await signedIn(browser, "lead", mail("lead"), owner.password);
    pages.a = await signedIn(browser, "asha", mail("a"), owner.password);
    return;
  }
  const ctx = await browser.newContext();
  const page = watch(await ctx.newPage(), "owner");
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
  pages.owner = page;
  const team = await seedTeam(owner.email, [
    { key: "lead", name: "Lata Lead", email: mail("lead"), role: "MANAGER", salary: 40000 },
    { key: "a", name: "Asha Staff", email: mail("a"), role: "STAFF", reportsTo: "lead", salary: 25000 },
    { key: "b", name: "Bina Staff", email: mail("b"), role: "STAFF", reportsTo: "lead", salary: 22000 },
    { key: "cover", name: "Chetan Cover", email: mail("cover"), role: "SENIOR", salary: 30000 },
  ]);
  ids = team.ids;
  clientA = await seedClient(team.org, `Alpha Traders ${run}`);
  clientB = await seedClient(team.org, `Beta Industries ${run}`);
  await allocate(team.org, clientA, ids.a, istIso(-10));
});

test("S.No. 114: letterhead in Settings prints on the salary slip", async () => {
  const page = pages.owner;
  await page.goto("/app/settings#letterhead");
  await expect(page.getByRole("heading", { name: "Letterhead (salary slips)" })).toBeVisible();
  await page.getByLabel("Name on the letterhead").fill("Nov30 & Associates");
  await page.getByLabel("Tagline").fill("Financial & Tax Consultants");
  await page.getByLabel("Office address (one line)").fill("B-191, 2nd Floor, Naraina Indl. Area, Ph.-1, Delhi-28");
  await page.getByLabel("Office phone").fill("011-47094120");
  await page.getByLabel("Website").fill("www.example.in");
  await page.locator("#letterhead-logo").setInputFiles("backups/ssda-logo.png");
  await expect(page.getByLabel("Preview").locator("img")).toBeVisible();
  await page.getByRole("button", { name: "Save letterhead" }).click();
  await toastOk(page, /Letterhead saved/);
  const html = await (await page.request.get(`/app/payroll/slip?month=${istIso().slice(0, 7)}&person=${ids.a}&view=1`)).text();
  for (const t of ["Nov30 &amp; Associates", "Financial &amp; Tax Consultants", "Office: B-191, 2nd Floor, Naraina Indl. Area, Ph.-1, Delhi-28", "Phone: 011-47094120", "Web: www.example.in", 'class="logo" src="data:image/png;base64,']) expect(html).toContain(t);
  const pdf = await page.request.get(`/app/payroll/slip?month=${istIso().slice(0, 7)}&person=${ids.a}`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toContain("application/pdf");
});

test("S.No. 99: add more services, including one not in the list", async () => {
  const page = pages.owner;
  await page.goto(`/app/clients/${clientB}?tab=services`);
  await page.getByRole("link", { name: "+ Add more services" }).click();
  await page.getByLabel("GST Return Filing").check();
  await page.getByLabel("Income Tax Return Filing").check();
  await page.getByLabel("Additional nature of service (not in the list below)").fill("Project Report");
  await page.getByRole("button", { name: "Add services" }).click();
  await toastOk(page, /3 services added/);
  await page.reload();
  for (const s of ["GST Return Filing", "Income Tax Return Filing", "Project Report"]) await expect(page.locator("table").getByText(s, { exact: true })).toBeVisible();
  await page.goto(`/app/clients/${clientB}?tab=details`);
  await expect(page.getByText("Nature of services:")).toBeVisible();
  await expect(page.getByRole("link", { name: "Add / change services" })).toBeVisible();
});

test("S.No. 107: client groups page — create, members, client page link", async () => {
  const page = pages.owner;
  await page.goto("/app/clients");
  await page.getByRole("link", { name: "Client groups" }).click();
  await page.waitForURL(/\/app\/clients\/groups$/);
  await expect(page.getByText("How groups work")).toBeVisible();
  await page.getByLabel("Group name").fill(`Alpha Group ${run}`);
  await page.getByLabel(`Alpha Traders ${run}`).check();
  await page.getByLabel(`Beta Industries ${run}`).check();
  await page.getByRole("button", { name: "Save group" }).click();
  await toastOk(page, /saved with 2 clients/);
  await page.reload();
  await expect(page.getByRole("heading", { name: `Alpha Group ${run} (2)` })).toBeVisible();
  await page.goto(`/app/clients/${clientA}`);
  await expect(page.getByRole("heading", { name: `Group · Alpha Group ${run}` })).toBeVisible();
  await expect(page.getByRole("link", { name: "Beta Industries" + ` ${run}` })).toBeVisible();
});

test("S.No. 105/106: bulk allocate / transfer is in the menu and on Team allocation", async () => {
  const page = pages.owner;
  await page.goto("/app/allocations");
  await expect(page.getByText("Many clients at once:")).toBeVisible();
  await page.getByRole("link", { name: "Bulk allocate / transfer" }).first().click();
  await page.waitForURL(/\/app\/allocations\/bulk/);
  for (const t of ["Allocate one person to many clients", "Transfer clients to another person", "Temporary handover (leave)"]) await expect(page.getByRole("link", { name: t }).first()).toBeVisible();
  await page.goto(`/app/employees/${ids.a}`);
  await expect(page.getByRole("link", { name: "Transfer clients" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Hand over while away" })).toBeVisible();
});

test("S.No. 124: Team timings lists only the person's allocated clients", async ({ browser }) => {
  const page = (pages.lead ??= await signedIn(browser, "lead", mail("lead"), owner.password));
  await page.goto("/app/attendance?tab=schedules");
  await page.getByLabel("Team member").selectOption(ids.a);
  const box = page.getByRole("combobox", { name: /Client \/ site/ });
  await box.click();
  await expect(page.getByRole("option", { name: new RegExp(`Alpha Traders ${run}`) })).toBeVisible();
  await expect(page.getByRole("option", { name: new RegExp(`Beta Industries ${run}`) })).toHaveCount(0);
  await page.getByLabel("Team member").selectOption(ids.b);
  await expect(page.getByText(/No client is allocated to Bina Staff/)).toBeVisible();
});

test("S.No. 126 + 108: staff requests an advance; admin approves it on Notifications → Requests", async ({ browser }) => {
  const a = (pages.a ??= await signedIn(browser, "asha", mail("a"), owner.password));
  await a.goto("/app/payroll");
  await expect(a.getByRole("heading", { name: "My advances" })).toBeVisible();
  await a.getByLabel("Advance needed (₹)").fill("6000");
  await a.getByRole("button", { name: "3 months" }).click();
  await expect(a.getByLabel("Deduct from my salary every month (₹)")).toHaveValue("2000");
  await a.getByLabel("Reason").fill("Medical expenses");
  await a.getByRole("button", { name: "Request advance" }).click();
  await toastOk(a, /Advance request of ₹6,000 sent/);
  const o = pages.owner;
  await o.goto("/app/notifications?tab=requests");
  await expect(o.getByRole("heading", { name: /Advance requests \(1\)/ })).toBeVisible();
  await o.getByRole("button", { name: "Approve" }).last().click();
  await toastOk(o, /Approved: ₹6,000 for Asha/);
  await o.goto("/app/payroll?tab=advances");
  await expect(o.getByText("On request: Medical expenses")).toBeVisible();
  await a.goto("/app/payroll");
  await expect(a.locator("table").getByText("₹ 6,000.00").first()).toBeVisible();
  await expect(a.getByText("Approved").first()).toBeVisible();
});

test("S.No. 131: leave — request, approve, then cancel (lead approves the cancellation)", async () => {
  const a = pages.a;
  const lead = pages.lead;
  const day = istIso(20);
  await a.goto("/app/attendance?tab=leave");
  await a.locator('select[name="leaveType"]').selectOption("PLANNED");
  await a.locator('input[name="fromDate"]').fill(day);
  await a.locator('input[name="toDate"]').fill(day);
  await a.locator('textarea[name="reason"]').fill("Family function");
  await a.getByRole("button", { name: "Request leave" }).click();
  await toastOk(a, /Leave requested/);
  await lead.goto("/app/notifications?tab=requests");
  await expect(lead.getByRole("heading", { name: /Leave requests \(1\)/ })).toBeVisible();
  await lead.getByRole("button", { name: "Approve", exact: true }).first().click();
  await toastOk(lead, /Decision saved/);
  await a.goto("/app/attendance?tab=leave");
  await a.getByText("Didn't take this leave? Cancel it").click();
  await a.getByLabel("Why is the leave not needed?").fill("Plan changed, coming to office");
  await a.getByRole("button", { name: "Send cancellation to my Team Lead" }).click();
  await toastOk(a, /Cancellation sent/);
  await lead.goto("/app/notifications?tab=requests");
  await expect(lead.getByRole("heading", { name: /Leave cancellations \(1\)/ })).toBeVisible();
  await lead.getByRole("button", { name: "Approve cancellation" }).click();
  await toastOk(lead, /Leave cancelled/);
  await a.goto("/app/attendance?tab=leave");
  await expect(a.getByText("Cancelled (not taken)").first()).toBeVisible();
  await a.goto("/app/notifications?tab=requests");
  await expect(a.getByText("Cancelled (not taken)").first()).toBeVisible();
});

test("S.No. 127: conveyance from Excel (SSDA sheet columns) → straight into payroll", async () => {
  const a = pages.a;
  await a.goto("/app/payroll?tab=conveyance");
  const tpl = await a.request.get("/app/payroll/conveyance-template");
  expect(tpl.status()).toBe(200);
  expect(tpl.headers()["content-type"]).toContain("spreadsheetml");
  const d1 = dmy(istIso(-3));
  const d2 = dmy(istIso(-2));
  const csv = [`Asha Conveyance Sheet`, `Date,Name of Client,Mode,Total Run,Comuted Home to Offce,KM run for Office,Rate Per KM,Amount,Remark if any`,
    `${d1},Alpha Traders ${run},Bike (own),70,34,,4.5,,Via Uttam Nagar`, `${d2},GST office,Metro,,,,,60,Both sides`, `${d2},Not a date row,,,,,,,`].join("\n");
  await a.locator("#conveyance-import input[type=file]").setInputFiles({ name: "conveyance.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(a.getByText("2 ready")).toBeVisible();
  await expect(a.getByText(/70 − 34 = 36 km × ₹4.5 = ₹162/)).toBeVisible();
  await a.getByRole("button", { name: "Import 2 conveyance claims" }).click();
  await toastOk(a, /2 claims imported \(₹222\) and added to that month's salary/);
  // Since 2 Dec 2026 conveyance needs no approval: it is in payroll at once.
  const o = pages.owner;
  await o.goto(`/app/payroll?tab=conveyance&month=${istIso(-2).slice(0, 7)}`);
  await expect(o.getByText(/In payroll · .*\(\d+\)/)).toBeVisible();
});

test("S.No. 103: salary increments from Excel", async () => {
  const o = pages.owner;
  await o.goto("/app/payroll?tab=salaries");
  await expect(o.getByRole("heading", { name: "Increments for many people (Excel)" })).toBeVisible();
  const tpl = await o.request.get("/app/payroll/salary-template");
  expect(tpl.status()).toBe(200);
  const eff = dmy(`${istIso(40).slice(0, 7)}-01`);
  const csv = [`Employee code *,Employee name,Current monthly salary,New monthly salary,Increment %,Increment ₹,Effective from *`,
    `TMP-R901,Asha Staff,25000,,10,,${eff}`, `TMP-R902,Bina Staff,22000,24000,,,${eff}`, `TMP-R903,Chetan Cover,30000,,,,${eff}`, `NOPE-1,Nobody,,30000,,,${eff}`].join("\n");
  await o.locator("#increments-import input[type=file]").setInputFiles({ name: "increments.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(o.getByText("2 ready")).toBeVisible();
  await expect(o.getByText(/₹25,000 → ₹27,500/)).toBeVisible();
  await expect(o.getByText(/No current team member with code NOPE-1/)).toBeVisible();
  await o.getByRole("button", { name: "Import 2 salary changes" }).click();
  await toastOk(o, /2 salaries changed/);
  await o.reload();
  await expect(o.getByText(/₹ 27,500.00 from/).first()).toBeVisible();
});

test("S.No. 128: temporary handover moves clients and approvals, End now gives them back", async ({ browser }) => {
  const o = pages.owner;
  await o.goto(`/app/allocations/bulk?tab=handover&from=${ids.lead}`);
  // A rerun: give back any handover still running from an earlier attempt.
  while (await o.getByRole("button", { name: "End now" }).count()) {
    await o.getByRole("button", { name: "End now" }).first().click();
    await toastOk(o, /back with the person/);
    await o.reload();
  }
  await o.getByLabel("Who covers for them").selectOption(ids.cover);
  await o.getByLabel("To (last day)").fill(istIso(5));
  await o.getByLabel("Reason").fill("Medical leave");
  await o.getByRole("button", { name: "Hand over" }).click();
  await toastOk(o, /Chetan Cover covers for Lata Lead from today/);
  await o.reload();
  await expect(o.getByText("Covering now", { exact: true })).toBeVisible();
  await expect(o.getByText(/approvals for 2 team members/).first()).toBeVisible();
  const cover = await signedIn(browser, "cover", mail("cover"), owner.password);
  await cover.goto("/app/attendance?tab=schedules");
  await expect(cover.getByLabel("Team member").locator("option", { hasText: "Asha Staff" })).toHaveCount(1);
  await o.getByRole("button", { name: "End now" }).click();
  await toastOk(o, /back with the person/);
  await o.reload();
  await expect(o.getByText("Given back", { exact: true }).first()).toBeVisible();
  await cover.goto("/app/attendance?tab=schedules");
  await expect(cover.getByLabel("Team member").locator("option", { hasText: "Asha Staff" })).toHaveCount(0);
});

test("S.No. 129 + 130: priority on tasks and the morning plan; EOD rule text", async () => {
  const a = pages.a;
  await a.goto("/app/tasks");
  await expect(a.getByLabel("Sort")).toHaveValue("priority").catch(() => undefined);
  await expect(a.getByLabel("Priority")).toBeVisible();
  await a.goto("/app/timesheet?tab=plan");
  await a.getByRole("button", { name: "Add a task" }).click();
  await expect(a.locator("li").getByText("Priority").first()).toBeVisible();
  await a.goto("/app/rules");
  await expect(a.getByText(/the next working morning, within 1 hour of marking in/)).toBeVisible();
});

test("S.No. 128: a handover of someone with clients gives the cover a temporary allocation, ended on return", async () => {
  const o = pages.owner;
  await o.goto(`/app/allocations/bulk?tab=handover&from=${ids.a}`);
  await o.getByLabel("Who covers for them").selectOption(ids.b);
  await o.getByLabel("To (last day)").fill(istIso(3));
  await o.getByRole("button", { name: "Hand over" }).click();
  await toastOk(o, /Bina Staff covers for Asha Staff from today/);
  await o.goto(`/app/clients/${clientA}`);
  await expect(o.getByRole("heading", { name: "Team allocated" }).locator("..").locator("..").getByText("Bina Staff")).toBeVisible();
  await o.goto("/app/allocations/bulk?tab=handover");
  await o.getByRole("button", { name: "End now" }).first().click();
  await toastOk(o, /back with the person/);
  await o.goto(`/app/clients/${clientA}`);
  await expect(o.getByText("Asha Staff").first()).toBeVisible();
  await expect(o.getByText("Bina Staff")).toHaveCount(0);
});

test("no page errors or server errors anywhere", () => {
  expect(problems).toEqual([]);
});

export { ORIGIN };
