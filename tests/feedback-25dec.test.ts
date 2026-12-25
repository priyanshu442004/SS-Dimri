import { describe, expect, it } from "vitest";
import { describeWeek, parseWeek, weekIndex, weekOn, weekProblem, type WeekDay } from "@/lib/domain/client-week";
import { firstApprover, nextApprover, officeMinutes, seniorChoices, type RouteGraph } from "@/lib/domain/request-routing";
import {
  advanceTax, cleanValues, dayOf, dueRange, einvoiceCheck, ENTRY_STATUSES, entryFields, entryStatus, eVerifyAlert, iecStatus, needsReason, refundAlerts, refundStatus, REGISTERS, registerOfCode, stageOfStatus, statusOfStage, trustReg,
} from "@/lib/domain/tracker-registers";
import { workflowFor } from "@/lib/domain/compliance-workflows";

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("who decides a request (S.No. 230, 231, 233)", () => {
  const g: RouteGraph = {
    roles: new Map([["junior", "STAFF"], ["mid", "STAFF"], ["senior", "SENIOR"], ["manager", "MANAGER"], ["admin", "ADMIN"], ["tl", "SENIOR"]]),
    managers: new Map([["junior", ["mid"]], ["mid", ["senior"]], ["senior", ["manager"]], ["manager", ["admin"]], ["loopA", ["loopB"]]]),
    allocations: new Map([["junior", [{ clientId: "c1", clientName: "Alpha", reportsTo: "tl", teamLeader: "senior" }, { clientId: "c2", clientName: "Beta", reportsTo: "junior", teamLeader: "gone" }]]]),
  };
  it("goes to the client's senior, else the reporting senior", () => {
    expect(firstApprover(g, "junior", "c1")).toBe("tl");
    expect(firstApprover(g, "junior", null)).toBe("mid");
    // An allocation that names the person themself, or someone without a login, is not a senior.
    expect(firstApprover(g, "junior", "c2")).toBe("mid");
    expect(firstApprover(g, "admin", null)).toBeNull();
  });
  it("moves up one level at a time and ends with the administrators", () => {
    expect(nextApprover(g, "junior", "mid", null, 0)).toBe("senior");
    expect(nextApprover(g, "junior", "senior", null, 1)).toBe("manager");
    expect(nextApprover(g, "junior", "manager", null, 2)).toBe("admin");
    expect(nextApprover(g, "junior", "admin", null, 1)).toBeNull();
    expect(nextApprover(g, "junior", "tl", "c1", 0)).toBe("senior");
    expect(nextApprover(g, "junior", "mid", null, 3)).toBeNull();
  });
  it("offers only the person's own seniors", () => {
    expect(seniorChoices(g, "junior").map((c) => c.id).sort()).toEqual(["mid", "senior", "tl"]);
  });
  it("counts office minutes only", () => {
    const clock = { start: 570, end: 1110, isOff: (iso: string) => iso === "2026-12-27" };
    expect(officeMinutes({ iso: "2026-12-24", minute: 600 }, { iso: "2026-12-24", minute: 700 }, clock)).toBe(100);
    expect(officeMinutes({ iso: "2026-12-24", minute: 1140 }, { iso: "2026-12-25", minute: 540 }, clock)).toBe(0);
    // Saturday 18:00 to Monday 10:00, Sunday not counted.
    expect(officeMinutes({ iso: "2026-12-26", minute: 1080 }, { iso: "2026-12-28", minute: 600 }, clock)).toBe(60);
  });
});

describe("fixed weekly timing of a client (S.No. 234)", () => {
  const day = (opens: string, closes: string, off = false): WeekDay => ({ opens, closes, off });
  const week = [day("09:30", "14:00"), ...Array.from({ length: 4 }, () => day("09:30", "18:30")), day("09:30", "14:00"), day("00:00", "00:00", true)];
  it("reads the table of the date, keeping the history", () => {
    const old = { effectiveFrom: d("2026-04-01"), days: week }, next = { effectiveFrom: d("2027-01-01"), days: week.map((x) => ({ ...x, closes: "19:00" })) };
    expect(weekOn([next, old], d("2026-12-31"))).toBe(old);
    expect(weekOn([old, next], d("2027-01-01"))).toBe(next);
    expect(weekOn([old], d("2026-03-31"))).toBeNull();
    expect(weekIndex(d("2026-12-28"))).toBe(0); // Monday
    expect(weekIndex(d("2026-12-27"))).toBe(6);
  });
  it("checks and describes the table", () => {
    expect(weekProblem(week)).toBeNull();
    expect(weekProblem([day("10:00", "09:00"), ...week.slice(1)])).toMatch(/Monday/);
    expect(weekProblem(week.map((x) => ({ ...x, off: true })))).toMatch(/working day/);
    expect(describeWeek(week)).toBe("Mon 09:30–14:00, Tue–Fri 09:30–18:30, Sat 09:30–14:00, Sun weekly off");
    expect(parseWeek([1, 2])).toBeNull();
  });
});

describe("tracker statuses (S.No. 212)", () => {
  it("every status and stage agree in both directions", () => {
    for (const code of ["WF_GSTR1", "WF_GST", "WF_ITR", "WF_TAXAUDIT"]) {
      const n = workflowFor(code)!.stages.length;
      for (let i = 0; i <= n; i++) expect(Object.keys(ENTRY_STATUSES), `${code} ${i}`).toContain(statusOfStage(code, i));
      const filed = stageOfStatus(code, "FILED", 0);
      expect(filed === null || (filed >= 0 && filed <= n)).toBe(true);
    }
  });
  it("Hold and Pending need a reason; a filed return shows Filed", () => {
    expect(needsReason("HOLD")).toBe(true);
    expect(needsReason("FILED")).toBe(false);
    expect(entryStatus({ trackStatus: null, workflowCode: "WF_GSTR1", stageNo: 7, taskStatus: "COMPLETED", filedOn: d("2026-12-10"), reference: "AA1" })).toBe("FILED");
    expect(entryStatus({ trackStatus: "HOLD", workflowCode: "WF_GSTR1", stageNo: 2, taskStatus: "IN_PROGRESS", filedOn: null, reference: null })).toBe("HOLD");
  });
  it("a return marked Filed by mistake can be taken back", () => {
    for (const code of ["WF_GSTR1", "WF_GST", "WF_ITR", "WF_TAXAUDIT"]) {
      const filed = stageOfStatus(code, "FILED", 0)!;
      for (const s of ["HOLD", "PENDING_PREV", "DATA_AWAITED", "IN_PROGRESS", "NOT_STARTED"] as const) {
        const stageNo = stageOfStatus(code, s, filed)!;
        expect(stageNo, `${code} ${s}`).toBeLessThan(filed);
        expect(entryStatus({ trackStatus: s, workflowCode: code, stageNo, taskStatus: "IN_PROGRESS", filedOn: null, reference: null }), `${code} ${s}`).toBe(s);
      }
      // Not filed yet: Hold leaves the step alone.
      expect(stageOfStatus(code, "HOLD", 1)).toBeNull();
    }
  });
  it("each compliance code belongs to one register and every register has a portal", () => {
    expect(registerOfCode("GSTR1")?.key).toBe("gst");
    expect(registerOfCode("LUT")?.key).toBe("lut");
    expect(new Set(REGISTERS.map((r) => r.key)).size).toBe(REGISTERS.length);
    for (const r of REGISTERS) expect(r.portal).toBeTruthy();
  });
  it("refuses values that do not fit the field", () => {
    expect("error" in cleanValues(entryFields("GSTR1"), { invoices: "abc" })).toBe(true);
    expect(cleanValues(entryFields("GSTR1"), { invoices: "12", hack: "x" })).toMatchObject({ values: { invoices: 12 } });
  });
  it("chooses returns by due month, year and quarter", () => {
    expect(dueRange("month", "2026-12")).toEqual({ from: d("2026-12-01"), to: d("2026-12-31") });
    expect(dueRange("month", "junk")).toBeNull();
  });
});

describe("alerts of the other trackers", () => {
  const t = d("2026-12-25");
  it("refund: 15 days for RFD-02/03, 60 days for the order, 15 for the reply, 3 months for the appeal", () => {
    const keys = (v: Record<string, string | number>) => refundAlerts(v, refundStatus(v), t).map((a) => a.key);
    expect(keys({ rfd01On: "2026-12-01" })).toEqual(["ack15"]);
    expect(keys({ rfd01On: "2026-12-20" })).toEqual([]);
    expect(keys({ rfd01On: "2026-10-01", rfd02On: "2026-10-10" })).toEqual(["order60"]);
    expect(keys({ rfd01On: "2026-11-20", rfd02On: "2026-11-30", rfd08On: "2026-12-20" })).toEqual(["scn15"]);
    expect(keys({ rfd01On: "2026-09-01", rfd02On: "2026-09-10", rfd06On: "2026-10-10", rejected: 500 })).toEqual(["appeal3m"]);
    expect(refundStatus({ rfd01On: "2026-11-01", rfd03On: "2026-11-10" })).toBe("DEFICIENCY");
  });
  it("ITR e-verification: 30 days", () => {
    expect(eVerifyAlert(d("2026-12-01"), "", t)?.tone).toBe("warn");
    expect(eVerifyAlert(d("2026-11-01"), "", t)?.tone).toBe("danger");
    expect(eVerifyAlert(d("2026-11-01"), "2026-11-05", t)).toBeNull();
  });
  it("12AB / 80G: renew 6 months before expiry, alert a month earlier", () => {
    const x = trustReg({ number: "1", expiryOn: "2027-07-10" }, t);
    expect(x.renewBy).toEqual(d("2027-01-10"));
    expect(x.alertFrom).toEqual(d("2026-12-10"));
  });
  it("advance tax: instalments, shortfall and the next one", () => {
    const x = advanceTax({ estimate: 100000, paid1: 15000, paid2: 30000 }, 2026, t);
    expect(x.list.map((i) => i.required)).toEqual([15000, 45000, 75000, 100000]);
    expect(x.shortfall).toBe(30000);
    expect(x.next).toEqual({ due: d("2027-03-15"), amount: 55000 });
    expect(advanceTax({}, 2026, t).status).toBe("MISSING");
  });
  it("e-invoice check and the yearly IEC update", () => {
    expect(einvoiceCheck({ invCount: 5, invValue: 100, b2bCount: 5, b2bValue: 100 }).status).toBe("MATCHED");
    expect(einvoiceCheck({ invCount: 5, invValue: 100, b2bCount: 4, b2bValue: 80 }).status).toBe("DIFFERENCE");
    expect(iecStatus({ lastUpdateOn: "2026-05-02" }, t).status).toBe("ACTIVE");
    expect(iecStatus({ lastUpdateOn: "2025-05-02" }, t).status).toBe("RISK");
    expect(dayOf("bad")).toBeNull();
  });
});
