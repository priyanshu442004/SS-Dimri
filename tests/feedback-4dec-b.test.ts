// 4 Dec 2026 (second round): names in one form, sidebar capitals, Office rules text an admin edits.
import { describe, expect, it } from "vitest";
import { formatNameArgs, properName, type RelationMap } from "@/lib/names";
import { parseRuleLine, ruleLineText, sectionHeading, splitRuleLines } from "@/lib/domain/office-rule-text";
import { titleWords } from "@/app/app/nav";

describe("properName", () => {
  it("makes every word small with a capital first letter", () => {
    expect(properName("RAHUL KUMAR")).toBe("Rahul Kumar");
    expect(properName("rahul kumar")).toBe("Rahul Kumar");
    expect(properName("rAhUl   kUMAR ")).toBe("Rahul Kumar");
    expect(properName("ABC TRADERS PRIVATE LIMITED")).toBe("Abc Traders Private Limited");
  });
  it("handles initials, hyphens, apostrophes and M/s", () => {
    expect(properName("a.k. sharma")).toBe("A.K. Sharma");
    expect(properName("MARY-JANE D'SOUZA")).toBe("Mary-Jane D'Souza");
    expect(properName("m/s gupta & co")).toBe("M/S Gupta & Co");
    expect(properName("sharma (huf)")).toBe("Sharma (HUF)");
    expect(properName("dimri associates llp")).toBe("Dimri Associates LLP");
  });
  it("leaves empty text and digits alone", () => {
    expect(properName("")).toBe("");
    expect(properName("  ")).toBe("");
    expect(properName("sector 21 traders")).toBe("Sector 21 Traders");
  });
});

describe("formatNameArgs (every write)", () => {
  const rel: RelationMap = (m, f) => ({ "Client.contacts": "ClientContact", "Organization.employees": "Employee", "Employee.references": "EmployeeReference" } as Record<string, string>)[`${m}.${f}`];
  it("formats the model's own name fields on create / update / upsert / createMany", () => {
    expect(formatNameArgs("Employee", "create", { data: { firstName: "RAJ", lastName: "verma", email: "RAJ@X.IN" } }, rel))
      .toEqual({ data: { firstName: "Raj", lastName: "Verma", email: "RAJ@X.IN" } });
    expect(formatNameArgs("Client", "update", { where: { id: "1" }, data: { tradeName: { set: "XYZ LTD" } } }, rel))
      .toEqual({ where: { id: "1" }, data: { tradeName: { set: "Xyz Ltd" } } });
    expect(formatNameArgs("User", "upsert", { where: {}, create: { name: "AMIT" }, update: { name: "amit k" } }, rel))
      .toEqual({ where: {}, create: { name: "Amit" }, update: { name: "Amit K" } });
    expect(formatNameArgs("DailyWorker", "createMany", { data: [{ name: "RAMU" }, { name: "shyam" }] }, rel))
      .toEqual({ data: [{ name: "Ramu" }, { name: "Shyam" }] });
  });
  it("follows nested writes, and leaves other models' names (services, departments) alone", () => {
    const out = formatNameArgs("Client", "create", { data: { tradeName: "abc", contacts: { create: [{ name: "SURESH" }] } } }, rel);
    expect(out).toEqual({ data: { tradeName: "Abc", contacts: { create: [{ name: "Suresh" }] } } });
    const nested = formatNameArgs("Organization", "update", { where: { id: "o" }, data: { tradeName: "SS DIMRI", employees: { update: { where: { id: "e" }, data: { firstName: "KAMAL" } } } } }, rel);
    expect(nested).toEqual({ where: { id: "o" }, data: { tradeName: "SS DIMRI", employees: { update: { where: { id: "e" }, data: { firstName: "Kamal" } } } } });
    expect(formatNameArgs("Service", "create", { data: { name: "GST RETURN", pocName: "ravi" } }, rel)).toEqual({ data: { name: "GST RETURN", pocName: "Ravi" } });
    expect(formatNameArgs("Department", "update", { where: {}, data: { name: "GST" } }, rel)).toEqual({ where: {}, data: { name: "GST" } });
  });
  it("does not touch reads", () => {
    const a = { where: { firstName: "RAJ" } };
    expect(formatNameArgs("Employee", "findMany", a, rel)).toBe(a);
  });
});

describe("sidebar", () => {
  it("capitalises every word, keeps AI / GST as written", () => {
    expect(titleWords("Fees & dues")).toBe("Fees & Dues");
    expect(titleWords("Bulk allocate / transfer")).toBe("Bulk Allocate / Transfer");
    expect(titleWords("AI reporting")).toBe("AI Reporting");
    expect(titleWords("Compliance due dates")).toBe("Compliance Due Dates");
    expect(titleWords("GST Reconciliation")).toBe("GST Reconciliation");
  });
});

describe("office rules text", () => {
  it("splits one rule per line and drops list marks", () => {
    expect(splitRuleLines("- First rule\n\n2. Second rule\r\n• Third\n  ")).toEqual(["First rule", "Second rule", "Third"]);
  });
  it("reads **bold** and writes it back", () => {
    const p = parseRuleLine("Phones on **silent** in the office.");
    expect(p).toEqual(["Phones on ", { b: "silent" }, " in the office."]);
    expect(ruleLineText(p)).toBe("Phones on **silent** in the office.");
    expect(ruleLineText(["See ", { link: "/app/attendance", text: "Attendance" }])).toBe("See Attendance");
  });
  it("numbers sections in order", () => {
    expect(sectionHeading(10, "Driver – duty and overtime")).toBe("11. Driver – duty and overtime");
  });
});
