import { beforeEach, describe, expect, it, vi } from "vitest";

// Assistant: client portal logins (9 Dec 2026). "When the user asks about a particular compliance,
// retrieve that client's ID and password and show them in the response."

const calls: { model: string; op: string; q: Record<string, unknown> }[] = [];
let clientResults: unknown[][] = [];

const LIST = [
  { code: "GSTR1", name: "GSTR-1 (monthly)", department: "GST" },
  { code: "GSTR3B", name: "GSTR-3B (monthly)", department: "GST" },
  { code: "GSTR3BQ", name: "GSTR-3B (quarterly – QRMP)", department: "GST" },
  { code: "CMP08", name: "GST CMP-08 (quarterly, composition)", department: "GST" },
  { code: "GSTR9", name: "GSTR-9 (annual return)", department: "GST" },
  { code: "GSTR9C", name: "GSTR-9C (reconciliation statement)", department: "GST" },
  { code: "EINV", name: "E-invoice (IRN)", department: "GST" },
  { code: "EWB", name: "E-way bill", department: "GST" },
  { code: "LUT", name: "LUT (RFD-11) renewal for next FY", department: "GST" },
  { code: "ADVTAX", name: "Advance tax instalment", department: "Income Tax" },
  { code: "ITR12", name: "ITR-1 / ITR-2 (no business income)", department: "Income Tax" },
  { code: "TAR", name: "Tax audit report (3CA/3CB-3CD)", department: "Income Tax" },
  { code: "TDSPAY", name: "TDS payment (challan, monthly)", department: "TDS" },
  { code: "TDSRET140", name: "TDS statement – resident non-salary", department: "TDS" },
  { code: "F130", name: "Salary TDS certificate – Form 130 (old Form 16)", department: "TDS" },
  { code: "MGT7", name: "ROC MGT-7 / 7A (annual return)", department: "ROC" },
  { code: "AOC4", name: "ROC AOC-4 (financial statements)", department: "ROC" },
  { code: "PF", name: "PF (ECR) payment & return", department: "EPF" },
  { code: "ESI", name: "ESI contribution & filing", department: "ESI" },
];

vi.mock("@/lib/db", () => ({
  prisma: {
    complianceItem: { findMany: async (q: Record<string, unknown>) => { calls.push({ model: "complianceItem", op: "findMany", q }); return LIST; } },
    client: { findMany: async (q: Record<string, unknown>) => { calls.push({ model: "client", op: "findMany", q }); return clientResults.shift() ?? []; } },
  },
}));
vi.mock("@/lib/auth", () => ({ auth: { api: {} } }));
vi.mock("@/lib/ai/deepseek", () => ({ streamStep: vi.fn(), quickCompletion: vi.fn(), stripToolMarkup: (t: string) => t }));

import type { AppContext } from "@/lib/session";
import { matchCompliance, portalsFor } from "@/lib/ai/portal-match";
import { findClientLogins } from "@/lib/ai/client-logins";
import { runTool, toolSpecs } from "@/lib/ai/tools";
import { historyMessages } from "@/lib/ai/agent";

const ORG = "00000000-0000-7000-8000-000000000001";
function ctx(role: AppContext["role"], granted: string[] = []): AppContext {
  return {
    user: { id: "u1", name: "Asha", email: "a@example.invalid", username: null },
    role, grantedCapabilities: granted, moduleRestricted: false, allowedModules: [], membershipId: `m-${role}-${Math.random()}`,
    mustChangePassword: false, tempPasswordExpiresAt: null,
    organization: { id: ORG, tradeName: "Firm", timezone: "Asia/Kolkata", pendingDaysBasis: "CALENDAR" },
    employee: role === "CLIENT" ? null : { id: "e1", firstName: "Asha", lastName: null }, client: null, access: { state: "full", graceEndsAt: null },
  } as unknown as AppContext;
}
const SECRET = "v1.aaaa.bbbb.cccc-encrypted-secret";
function client(over: Record<string, unknown> = {}) {
  return {
    id: "c1", tradeName: "Alpha Traders", legalName: "Alpha Traders Pvt Ltd", clientCode: "C-001", pan: "ABCDE1234F", departments: ["GST", "Income Tax"],
    gstUserId: "alpha_gst", gstPasswordEncrypted: SECRET, incomeTaxUserId: "ABCDE1234F", incomeTaxPasswordEncrypted: SECRET,
    tracesUserId: null, tracesPasswordEncrypted: null, ewayBillUserId: null, ewayBillPasswordEncrypted: null,
    gstRegistrations: [{ gstin: "07ABCDE1234F1Z5", state: "Delhi" }], compliances: [{ item: { code: "GSTR3B", name: "GSTR-3B (monthly)" } }],
    ...over,
  };
}

beforeEach(() => { calls.length = 0; clientResults = []; });

describe("which login a compliance needs", () => {
  const p = (t: string) => portalsFor(t, LIST).portals;
  it("GST returns → GST; e-way bill and e-invoice → the e-way bill login", () => {
    for (const t of ["GSTR-3B", "gstr 3b", "GSTR3B Nov", "GSTR-1", "CMP-08", "GSTR-9C", "LUT", "gst return", "GST"]) expect(p(t), t).toEqual(["gst"]);
    for (const t of ["e-way bill", "EWB", "eway", "e-invoice", "IRN"]) expect(p(t), t).toEqual(["ewayBill"]);
  });
  it("income tax work → Income Tax; TDS / TCS → TRACES then Income Tax; TRACES named → TRACES only", () => {
    for (const t of ["ITR", "itr-2", "income tax", "Advance tax", "tax audit", "26AS", "AIS"]) expect(p(t), t).toEqual(["incomeTax"]);
    for (const t of ["TDS return", "26Q", "24Q", "TDS payment", "Form 16", "TCS"]) expect(p(t), t).toEqual(["traces", "incomeTax"]);
    expect(p("TRACES")).toEqual(["traces"]);
    expect(p("traces login for 24Q")).toEqual(["traces"]);
  });
  it("no compliance, or 'all logins' → every portal", () => {
    for (const t of ["", "all logins", "credentials", "sab"]) expect(p(t), t).toEqual(["gst", "incomeTax", "traces", "ewayBill"]);
  });
  it("ROC, PF, ESI, MSME: no login kept in the ERP", () => {
    for (const [t, d] of [["MGT-7", "ROC"], ["AOC 4", "ROC"], ["MCA", "ROC / MCA"], ["PF", "EPF"], ["ESI", "ESI"], ["udyam", "MSME"]] as const) {
      const m = portalsFor(t, LIST);
      expect(m.portals, t).toEqual([]);
      expect(m.noLoginKept, t).toBe(d);
    }
  });
  it("names the compliance it understood; the longest code wins; short codes only as whole words", () => {
    expect(matchCompliance("GSTR-9C for FY 25-26", LIST)?.code).toBe("GSTR9C");
    expect(matchCompliance("gstr 9", LIST)?.code).toBe("GSTR9");
    expect(matchCompliance("GSTR-3B", LIST)?.code).toBe("GSTR3B");
    expect(matchCompliance("Tax audit report", LIST)?.code).toBe("TAR");
    expect(matchCompliance("start up", LIST)).toBeNull(); // "tar" inside a word is not TAR
    expect(portalsFor("GSTR-3B", LIST).understood).toBe("GSTR-3B (monthly)");
  });
});

describe("client_logins tool", () => {
  it("is offered to people who can open clients, and says the card holds the password", () => {
    const names = toolSpecs(ctx("ADMIN")).map((t) => t.function.name);
    expect(names).toContain("client_logins");
    expect(toolSpecs(ctx("CLIENT")).map((t) => t.function.name)).not.toContain("client_logins");
  });

  it("GSTR-3B → a card with the GST user ID; the password never goes to the model or into the card data", async () => {
    clientResults = [[client()]];
    const r = await runTool(ctx("ADMIN"), "client_logins", { client: "Alpha Traders", compliance: "GSTR-3B" });
    expect(r.failed).toBeFalsy();
    expect(r.label).toMatch(/Alpha Traders's portal login/);
    expect(JSON.stringify(r.result)).not.toContain(SECRET);
    expect(JSON.stringify(r.block)).not.toContain(SECRET);
    expect(r.block).toMatchObject({
      type: "client_logins", canSeePasswords: true, about: "GSTR-3B (monthly)",
      clients: [{ clientId: "c1", client: "Alpha Traders", logins: [{ portal: "gst", label: "GST", userId: "alpha_gst", hasPassword: true }] }],
    });
    const res = r.result as { clients: { logins: { password: string }[] }[]; passwordsVisibleToThisUser: boolean };
    expect(res.passwordsVisibleToThisUser).toBe(true);
    expect(res.clients[0].logins[0].password).toMatch(/shown to the user in the login card/);
    // Only clients in this person's reach (clientScope) are searched.
    expect(JSON.stringify(calls.find((c) => c.model === "client")!.q.where)).toContain(ORG);
  });

  it("TDS return: TRACES (not saved) and Income Tax, both in the card", async () => {
    clientResults = [[client()]];
    const r = await findClientLogins(ctx("ADMIN"), { client: "Alpha", compliance: "TDS return 26Q" });
    expect(r.block!.clients[0].logins.map((l) => [l.portal, l.userId, l.hasPassword])).toEqual([["traces", null, false], ["incomeTax", "ABCDE1234F", true]]);
    expect(JSON.stringify(r.result)).toContain("not saved");
  });

  it("all logins: only the saved ones in the card, the rest named as not saved", async () => {
    clientResults = [[client()]];
    const r = await findClientLogins(ctx("ADMIN"), { client: "Alpha" });
    expect(r.block!.clients[0].logins.map((l) => l.portal)).toEqual(["gst", "incomeTax"]);
    expect(r.block!.note).toMatch(/no TRACES \/ E-way bill login saved/);
  });

  it("without the right: user IDs only, and the answer says an administrator must allow it", async () => {
    clientResults = [[client()]];
    const r = await findClientLogins(ctx("MANAGER"), { client: "Alpha", compliance: "GST" });
    expect(r.block!.canSeePasswords).toBe(false);
    expect(JSON.stringify(r.result)).toMatch(/no right to see passwords/);
    expect((r.result as { rightNote?: string }).rightNote).toMatch(/See client portal passwords/);
    // Granted the right → passwords shown.
    clientResults = [[client()]];
    const g = await findClientLogins(ctx("MANAGER", ["clients.passwords"]), { client: "Alpha", compliance: "GST" });
    expect(g.block!.canSeePasswords).toBe(true);
  });

  it("several clients match → asks which, no card; allMatching shows the group", async () => {
    const two = [client(), client({ id: "c2", tradeName: "Alpha Exports", clientCode: "C-002" })];
    clientResults = [[], two];
    const r = await findClientLogins(ctx("ADMIN"), { client: "Alpha", compliance: "GST" });
    expect(r.block).toBeUndefined();
    expect((r.result as { note: string }).note).toMatch(/2 clients match "Alpha". Ask which one/);
    clientResults = [[], two];
    const all = await findClientLogins(ctx("ADMIN"), { client: "Alpha", compliance: "GST", allMatching: true });
    expect(all.block!.clients.map((c) => c.client)).toEqual(["Alpha Traders", "Alpha Exports"]);
  });

  it("unknown client, ROC compliance, and show: false", async () => {
    clientResults = [[], []];
    const none = await findClientLogins(ctx("ADMIN"), { client: "Zeta", compliance: "GST" });
    expect(none.block).toBeUndefined();
    expect((none.result as { found: boolean }).found).toBe(false);

    clientResults = [[client()]];
    const roc = await findClientLogins(ctx("ADMIN"), { client: "Alpha", compliance: "MGT-7" });
    expect(roc.block).toBeUndefined();
    expect((roc.result as { note: string }).note).toMatch(/only GST, Income Tax, TRACES and E-way bill/);

    clientResults = [[client()]];
    const check = await findClientLogins(ctx("ADMIN"), { client: "Alpha", compliance: "GST", show: false });
    expect(check.block).toBeUndefined();
    expect(JSON.stringify(check.result)).toContain('"password":"saved"');
  });

  it("flags a compliance that is not in the client's list", async () => {
    clientResults = [[client()]];
    const r = await findClientLogins(ctx("ADMIN"), { client: "Alpha", compliance: "GSTR-9" });
    expect(JSON.stringify(r.result)).toMatch(/not in this client's compliance list/);
  });

  it("needs a client", async () => {
    const r = await runTool(ctx("ADMIN"), "client_logins", { compliance: "GST" });
    expect(r.failed).toBe(true);
  });
});

describe("chat history", () => {
  it("a login card is not replayed as a table (its look-up already is)", () => {
    const msgs = historyMessages([
      { role: "user", content: "GST login of Alpha" },
      {
        role: "assistant", content: "Here is the GST login of Alpha Traders.",
        context: 'client_logins({"client":"Alpha","compliance":"GST"}) → {"understoodAs":"GST"}',
        blocks: [{ type: "client_logins", createdAt: "2026-12-09T10:00:00Z", canSeePasswords: true, clients: [{ clientId: "c1", client: "Alpha Traders", code: "C-001", logins: [{ portal: "gst", label: "GST", userId: "alpha_gst", hasPassword: true }] }] }],
      },
    ], false);
    const names = msgs.flatMap((m) => ("tool_calls" in m && m.tool_calls ? m.tool_calls.map((c) => c.function.name) : []));
    expect(names).toEqual(["client_logins"]);
  });
});
