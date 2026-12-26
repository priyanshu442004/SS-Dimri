import { describe, expect, it } from "vitest";
import { maskBill, maskCards } from "@/lib/domain/card-mask";
import { clientKey, matchClient, notAClient } from "@/lib/domain/client-names";
import { comboWarnings } from "@/lib/domain/compliance-combos";
import { EOD_REASONS, eodProblems, givesReason, joinReason, reasonWith, saysClient, splitReason } from "@/lib/domain/daily-plan";
import { entryStatus, referenceLabel, referenceProblem } from "@/lib/domain/tracker-registers";
import { opensOnMonth } from "@/lib/domain/trackers";

describe("card numbers", () => {
  it("keeps only the last four digits of a card", () => {
    expect(maskCards("Pnb Card No.- 4111111111111111")).toBe("Pnb Card No.- •••• 1111");
    expect(maskCards("Pay Hdfc Card No.- 12345678901234 — last date 10 Dec 2026")).toBe("Pay Hdfc Card No.- •••• 1234 — last date 10 Dec 2026");
    expect(maskCards("Axis Card 4111 1111 1111 1111, due 9th")).toBe("Axis Card •••• 1111, due 9th");
    expect(maskCards("paid with 4111-1111-1111-1111")).toBe("paid with •••• 1111");
  });
  it("leaves other numbers alone, and does nothing twice", () => {
    for (const s of ["Tpddl 1st Floor- 600060217721", "Axis Card No.- 1234", "Phone 9876543210", "Morning plan (24 Dec 2026)", "Airtel 1234567890123456"]) expect(maskCards(s)).toBe(s);
    const once = maskCards("Pnb Card No.- 4111111111111111");
    expect(maskCards(once)).toBe(once);
  });
  it("hides the account number of a card bill too", () => {
    expect(maskBill({ name: "Sbi Card", accountNumber: "4111111111111111" })).toEqual({ name: "Sbi Card", accountNumber: "•••• 1111" });
    expect(maskBill({ name: "Electricity", accountNumber: "600060217721" }).accountNumber).toBe("600060217721");
  });
});

describe("one client, one name", () => {
  const clients = [{ id: "1", tradeName: "R.K. Vision" }, { id: "2", tradeName: "Delco Shoes Pvt Ltd" }, { id: "3", tradeName: "Ab Traders" }, { id: "4", tradeName: "A B Traders" }];
  it("finds the client however it was written", () => {
    for (const n of ["R K Vision", "R.K Vision", "R. K. Vision", "Rk Vision", " rk  vision "]) expect(matchClient(clients, n)?.id, n).toBe("1");
    expect(matchClient(clients, "Delco Shoes")?.id).toBe("2");
    expect(new Set(["R K Vision", "Rk Vision"].map(clientKey)).size).toBe(1);
  });
  it("does not guess", () => {
    expect(matchClient(clients, "AB Traders")).toBeNull();
    expect(matchClient(clients, "Vision")).toBeNull();
    expect(matchClient(clients, "")).toBeNull();
  });
  it("knows what is not a client", () => {
    for (const n of ["Office / Other", "office work", "", null]) expect(notAClient(n)).toBe("Office / Other");
    for (const n of ["All Client", "All Clients", "all my clients"]) expect(notAClient(n)).toBe("All my clients");
    expect(notAClient("R K Vision")).toBeNull();
  });
});

describe("compliances that cannot stand together", () => {
  const keys = (c: string[]) => comboWarnings(c).map((w) => w.key);
  it("warns for composition with regular, monthly with QRMP, and two ITRs", () => {
    expect(keys(["CMP08", "GSTR3B"])).toEqual(["composition"]);
    expect(keys(["CMP08", "GSTR3BQ", "GSTR3B"])).toEqual(["composition", "qrmp"]);
    expect(keys(["ITRAUD", "ITRTP"])).toEqual(["itr"]);
  });
  it("is silent for a normal client", () => expect(keys(["GSTR1", "GSTR3B", "GSTR9", "ITRAUD", "TAR"])).toEqual([]));
});

describe("EOD reasons from the list", () => {
  it("needs a choice, and a note only for Other", () => {
    for (const s of ["Pendingggggg", ".", "under process", "Other", "Other: ."]) expect(eodProblems([{ task: "TDS", status: "PENDING", reason: s }]), s).toHaveLength(1);
    for (const r of EOD_REASONS.filter((x) => x.label !== "Other")) expect(givesReason(r.label), r.label).toBe(true);
    expect(givesReason("Other: bank server was down")).toBe(true);
    expect(eodProblems([{ task: "TDS", status: "PENDING", reason: "bank server was down" }])).toHaveLength(1);
  });
  it("keeps choice and note apart, and says who it waits for", () => {
    expect(splitReason(joinReason("Data awaited from client", "bank statement"))).toEqual({ choice: "Data awaited from client", note: "bank statement" });
    expect(splitReason("docs pending")).toEqual({ choice: "", note: "docs pending" });
    expect([reasonWith("Payment awaited from client"), reasonWith("With senior: Mohan"), reasonWith("typed")]).toEqual(["CLIENT", "TEAM", undefined]);
    expect(saysClient("Data awaited from client")).toBe(true);
    expect(saysClient("No time today")).toBe(false);
  });
});

describe("no Filed without its number", () => {
  const e = { trackStatus: null, workflowCode: null, stageNo: 0, taskStatus: "COMPLETED", filedOn: null, reference: null as string | null, code: "GSTR3B" };
  it("shows an old filing without a number apart", () => {
    expect(entryStatus(e)).toBe("FILED_PENDING");
    expect(entryStatus({ ...e, reference: "AA071226001111A" })).toBe("FILED");
    expect(entryStatus({ ...e, code: "AGM" })).toBe("FILED");
  });
  it("refuses made-up numbers", () => {
    const label = referenceLabel("GSTR3B")!;
    for (const v of [null, "", "NA", "pending", "done", "123", "abcdefgh"]) expect(referenceProblem(label, v), String(v)).toBeTruthy();
    expect(referenceProblem(label, "AA0712260011111")).toBeNull();
  });
});

it("trackers open on the current month, except notices, appeals and refunds", () => {
  expect(opensOnMonth("compliance")).toBe(true);
  expect(opensOnMonth("gst")).toBe(true);
});
