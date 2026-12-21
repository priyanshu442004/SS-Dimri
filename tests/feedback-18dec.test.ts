import { describe, expect, it } from "vitest";
import { earliestDeductionMonth } from "@/lib/domain/advance";
import { backTarget, visit } from "@/lib/domain/back-stack";
import { shortAddress } from "@/lib/domain/address";
import { monthsBetween, penaltiesHref } from "@/lib/domain/penalties";
import { parsePenaltyFilters, penaltyQuery } from "@/app/app/penalties/filters";

describe("advance: earliest salary month (S.No. 191)", () => {
  it("allows last month's salary until it is released", () => {
    expect(earliestDeductionMonth("2026-12-02", 10)).toBe("2026-11");
    expect(earliestDeductionMonth("2026-12-10", 10)).toBe("2026-11");
    expect(earliestDeductionMonth("2026-12-11", 10)).toBe("2026-12");
    expect(earliestDeductionMonth("2027-01-05", 7)).toBe("2026-12");
  });
});

describe("addresses (S.No. 194)", () => {
  it("is short, without repeats, and falls back to the full name", () => {
    expect(shortAddress({ road: "Nehru Place Rd", suburb: "Kalkaji", city: "New Delhi", state: "Delhi", postcode: "110019" })).toBe("Nehru Place Rd, Kalkaji, New Delhi, Delhi 110019");
    expect(shortAddress({ suburb: "Naraina", city: "Delhi", state: "Delhi", postcode: "110028" })).toBe("Naraina, Delhi 110028");
    expect(shortAddress({ suburb: "Noida", city: "Noida" })).toBe("Noida");
    expect(shortAddress(undefined, "Somewhere")).toBe("Somewhere");
    expect(shortAddress(undefined)).toBeNull();
  });
});

describe("Back button (S.No. 203–204)", () => {
  const go = (...urls: string[]) => urls.reduce<string[]>((s, u) => visit(s, u), []);
  it("goes from a bill to the payment log it was opened from, with its filter", () => {
    const s = go("/app/trackers?tab=utility", "/app/trackers?tab=utility&sub=payments", "/app/trackers?tab=utility&sub=payments&show=unverified", "/app/trackers/utility-bills/1");
    expect(backTarget(s, "/app/trackers/utility-bills/1", "/app/trackers?tab=utility")).toBe("/app/trackers?tab=utility&sub=payments&show=unverified");
  });
  it("going back shortens the trail instead of going round in circles", () => {
    const s = go("/app/a", "/app/b", "/app/c", "/app/b");
    expect(s).toEqual(["/app/a", "/app/b"]);
    expect(backTarget(s, "/app/b", "/app")).toBe("/app/a");
  });
  it("skips a form already saved, and opens the page above when there is no trail", () => {
    const s = go("/app/tasks", "/app/tasks/new", "/app/tasks/9");
    expect(backTarget(s, "/app/tasks/9", "/app/tasks")).toBe("/app/tasks");
    expect(backTarget([], "/app/clients/5", "/app/clients")).toBe("/app/clients");
  });
  it("a changed filter is not a step", () => {
    expect(go("/app/penalties", "/app/penalties?from=2026-12-01", "/app/penalties?from=2026-12-05")).toEqual(["/app/penalties?from=2026-12-05"]);
  });
});

describe("penalty register (S.No. 199)", () => {
  it("covers every month of the period", () => {
    expect(monthsBetween("2026-11-20", "2027-01-03")).toEqual(["2026-11", "2026-12", "2027-01"]);
  });
  it("reads its filters back from its own address", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const f = parsePenaltyFilters({ from: "2026-12-10", to: "2026-12-01", employee: id, kind: ["EOD", "x"] }, "2026-12-18");
    expect(f).toEqual({ from: "2026-12-01", to: "2026-12-10", employees: [id], kinds: ["EOD"] });
    expect(penaltyQuery(f, { kinds: ["LEAD"] })).toBe(`from=2026-12-01&to=2026-12-10&employee=${id}&kind=LEAD`);
    expect(penaltiesHref({ from: "2026-12-01", kind: "LEAD" })).toBe("/app/penalties?from=2026-12-01&kind=LEAD");
    expect(parsePenaltyFilters({}, "2026-12-18").from).toBe("2026-12-01");
  });
});
