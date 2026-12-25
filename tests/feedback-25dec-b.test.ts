import { describe, expect, it } from "vitest";
import { dateInYear, fixedOccurrences, nextOccurrence } from "@/lib/domain/fixed-holidays";
import { parseHolidayRows } from "@/lib/domain/holiday-import";
import { can, isAttendanceOnly, type Member } from "@/lib/permissions";
import { navFor } from "@/app/app/nav";

const rule = (month: number, day: number, name = "X", skippedYears: number[] = []) => ({ id: `${month}-${day}`, month, day, name, skippedYears });

describe("fixed yearly holidays", () => {
  it("carry forward to every coming year, not before the start day, not on Sundays", () => {
    const days = fixedOccurrences([rule(1, 26), rule(8, 15), rule(12, 20)], "2026-12-25", 2).map((o) => o.date);
    // 15 Aug 2027 is a Sunday; 20 Dec 2026 is past.
    expect(days).toEqual(["2027-01-26", "2027-12-20", "2028-01-26", "2028-08-15", "2028-12-20"]);
  });
  it("leave out a year in which the office works", () => {
    expect(fixedOccurrences([rule(10, 2, "Gandhi Jayanti", [2027])], "2027-01-01", 1).map((o) => o.date)).toEqual(["2028-10-02"]);
    expect(nextOccurrence(rule(10, 2, "G", [2027]), "2027-01-01")).toBe("2028-10-02");
  });
  it("29 February only in leap years", () => {
    expect(dateInYear(2, 29, 2027)).toBeNull();
    expect(dateInYear(2, 29, 2028)).toBe("2028-02-29");
  });
});

describe("holiday calendar upload", () => {
  const row = (n: number, ...cells: string[]) => ({ n, cells });
  it("a festival marked Working is not a holiday", () => {
    const r = parseHolidayRows([row(1, "Date", "Festival", "Type"), row(2, "14-01-2027", "Lohri", "Working day"), row(3, "26-01-2027", "Republic Day", "Full Day"), row(4, "22-03-2027", "Holi", "Non-working")]);
    expect(r.errors).toEqual([]);
    expect(r.working).toEqual([{ date: "2027-01-14", name: "Lohri" }]);
    expect(r.holidays.map((h) => h.name)).toEqual(["Republic Day", "Holi"]);
  });
});

describe("attendance-only people (caretaker, driver)", () => {
  const driver: Member = { role: "STAFF", moduleRestricted: true, allowedModules: ["attendance", "payroll"] };
  it("are recognised by their module access", () => {
    expect(isAttendanceOnly(driver)).toBe(true);
    expect(isAttendanceOnly({ role: "STAFF", moduleRestricted: true, allowedModules: ["attendance"] })).toBe(true);
    expect(isAttendanceOnly({ role: "STAFF", moduleRestricted: true, allowedModules: ["attendance", "tasks"] })).toBe(false);
    expect(isAttendanceOnly({ role: "STAFF", moduleRestricted: true, allowedModules: ["payroll"] })).toBe(false);
    expect(isAttendanceOnly({ role: "STAFF" })).toBe(false);
    expect(isAttendanceOnly({ ...driver, role: "ADMIN" })).toBe(false);
  });
  it("see attendance, their salary, the rules and their profile only", () => {
    expect(navFor(driver, false, true).map((i) => i.href)).toEqual(["/app/attendance", "/app/payroll", "/app/rules", "/app/profile"]);
    expect(can(driver, "careers.upload")).toBe(false);
    expect(can(driver, "attendance.mark_own")).toBe(true);
  });
});
