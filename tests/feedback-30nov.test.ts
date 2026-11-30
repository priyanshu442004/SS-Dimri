import { describe, expect, it } from "vitest";
import { letterheadLines, safeLogo, salarySlipHtml } from "@/lib/domain/salary-slip";
import { priorityRank, sortByPriority, taskPlanPriority } from "@/lib/domain/daily-plan";
import { findHeaderRow, isRepeatHeader, locate, norm, readDate, readNumber } from "@/lib/domain/sheet-columns";

// Client feedback 30 Nov 2026 (tracker S.No. 99–131): the pure parts.

describe("salary slip letterhead (S.No. 114)", () => {
  const firm = { name: "S.S. Dimri & Associates", tagline: "Financial & Tax Consultants", address: "B-191, 2nd Floor, Naraina Indl. Area, Ph.-1, Delhi-28", phone: "011-47094120", website: "www.ssdimri.com", logo: "data:image/png;base64,iVBORw0KGgo=" };
  it("prints office address, phone and website as in the new sample", () => {
    expect(letterheadLines(firm)).toEqual(["Office: B-191, 2nd Floor, Naraina Indl. Area, Ph.-1, Delhi-28", "Phone: 011-47094120   |   Web: www.ssdimri.com"]);
    expect(letterheadLines({ ...firm, address: "Office: X", phone: null, website: null })).toEqual(["Office: X"]);
    expect(letterheadLines({ ...firm, address: null, phone: null, website: null })).toEqual([]);
  });
  it("only an inline image is printed as the logo", () => {
    expect(safeLogo(firm.logo)).toBe(firm.logo);
    expect(safeLogo("https://example.com/logo.png")).toBeNull();
    expect(safeLogo("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(safeLogo(null)).toBeNull();
  });
  it("the slip header has the logo, name, tagline and office details — no personal mobile or e-mail", () => {
    const score = { leaveTaken: 0, payableDays: 31, countedDays: 31, unpaidDays: 0 };
    const pay = { payableDaysTotal: 38, overtimeDays: 3, bonusDays: 2, extraDays: 2, salaryForDays: 33709.68, fixedAllowance: 200, conveyance: 2363, advanceDeduction: 0, fines: 0, net: 36272.68 };
    const html = salarySlipHtml({ firm, month: "2026-10", daysInMonth: 31, complete: true, payDay: 10, row: { name: "Vishal Nagarwal", code: "08", designation: null, department: null, dateOfJoining: new Date(Date.UTC(2023, 9, 31)), salaryMode: "TRANSFER", monthlySalary: 27500, fixedAllowance: 200, conveyanceClaims: 1, score, pay, fines: { eodMissed: [], leadMissed: [] } } });
    for (const t of ["S.S. Dimri &amp; Associates", "Financial &amp; Tax Consultants", "Office: B-191, 2nd Floor, Naraina Indl. Area, Ph.-1, Delhi-28", "Phone: 011-47094120", "Web: www.ssdimri.com", '<img class="logo" src="data:image/png;base64,iVBORw0KGgo="', "NET SALARY PAID", "36,272.68"]) expect(html).toContain(t);
    expect(html).not.toMatch(/[\w.]+@[\w-]+\.[a-z]{2,}|\+91/i);
  });
});

describe("priority on tasks and the morning plan (S.No. 129)", () => {
  it("Urgent → High → Medium (or unset) → Low, then the nearest expected date; ties keep their order", () => {
    const lines = [
      { id: "a", priority: "LOW", expectedBy: "2026-12-01" },
      { id: "b", priority: null, expectedBy: "2026-12-03" },
      { id: "c", priority: "HIGH", expectedBy: "2026-12-05" },
      { id: "d", priority: "URGENT", expectedBy: null },
      { id: "e", priority: "MEDIUM", expectedBy: "2026-12-02" },
      { id: "f", priority: "HIGH", expectedBy: "2026-12-04" },
      { id: "g", priority: "MEDIUM", expectedBy: null },
    ];
    expect(sortByPriority(lines).map((l) => l.id)).toEqual(["d", "f", "c", "e", "b", "g", "a"]);
    expect(sortByPriority([{ id: "x", priority: "HIGH", expectedBy: new Date(Date.UTC(2026, 11, 2)) }, { id: "y", priority: "HIGH", expectedBy: new Date(Date.UTC(2026, 11, 1)) }]).map((l) => l.id)).toEqual(["y", "x"]);
    expect(priorityRank(undefined)).toBe(priorityRank("MEDIUM"));
  });
  it("an ASAP task is Urgent in the plan; otherwise its own priority", () => {
    expect(taskPlanPriority({ isAsap: true, priority: "LOW" })).toBe("URGENT");
    expect(taskPlanPriority({ isAsap: false, priority: "HIGH" })).toBe("HIGH");
  });
});

describe("Excel templates: headings, numbers, dates (S.No. 103, 127)", () => {
  it("keeps Increment % and Increment ₹ apart", () => {
    expect(norm("Increment %")).toBe("increment percent");
    expect(norm("Increment ₹")).toBe("increment rs");
    expect(norm("Amount (₹)")).toBe("amount rs");
    const cols = locate(["Employee code *", "Employee name", "Current monthly salary", "New monthly salary", "Increment %", "Increment ₹", "Effective from *"], {
      code: ["employee code"], newSalary: ["new monthly salary"], percent: ["increment %"], amount: ["increment ₹", "increment"], effective: ["effective from"],
    });
    expect(cols).toEqual({ code: 0, newSalary: 3, percent: 4, amount: 5, effective: 6 });
  });
  it("finds the SSDA conveyance sheet headings below its title rows", () => {
    const rows = [["Kamal Conveyance Sheet"], ["09-Jun'20 to 08-Jul'20"], ["Date", "Name of Client", "Total Run", "Comuted Home to Offce", "KM run for Office", "Rate Per KM", "Amount", "Remark if any", "Recived Date"]];
    const spec = { date: ["date"], client: ["name of client"], totalRun: ["total run"], commute: ["comuted home to offce", "commuted home to office"], km: ["km run for office"], rate: ["rate per km"], amount: ["amount"], remark: ["remark if any"] };
    expect(findHeaderRow(rows, spec, 3)).toBe(2);
    expect(locate(rows[2], spec)).toEqual({ date: 0, client: 1, totalRun: 2, commute: 3, km: 4, rate: 5, amount: 6, remark: 7 });
    expect(isRepeatHeader(rows[2], rows[2])).toBe(true);
    expect(isRepeatHeader(["2026-11-03", "Tri International", "70"], rows[2])).toBe(false);
  });
  it("reads amounts and dates as people type them", () => {
    expect(readNumber("₹ 1,23,456.50")).toBe(123456.5);
    expect(readNumber("")).toBeNull();
    expect(readNumber("abc")).toBeNaN();
    expect(readDate("01-12-2026")).toBe("2026-12-01");
    expect(readDate("1-Dec-2026")).toBe("2026-12-01");
    expect(readDate("2026-12-01")).toBe("2026-12-01");
    expect(readDate("31-02-2026")).toBeNull();
  });
});
