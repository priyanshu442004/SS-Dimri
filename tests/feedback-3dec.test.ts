// 3 Dec 2026 round: utility bill cycles and import rows, driver duty & overtime, a day's reporting-time
// change, the six staff departments and the advance policy.
import { describe, expect, it } from "vitest";
import {
  billKey, billState, cyclesBetween, firstDueFromRule, internalDueOf, mapBillHeaders, needsAction, nextCycleDue, ownerInvolved, parseBillDate, parseFrequency, readBillRow,
} from "@/lib/domain/utility-bills";
import { daySchedule, driverOvertime, driverOvertimeAmount, hhmm, type PolicyTimes } from "@/lib/domain/attendance-policy";
import { departmentForTeam, STAFF_DEPARTMENTS, teamOfDepartment } from "@/lib/domain/staff-departments";
import { advancePolicyProblems, type AdvancePolicy } from "@/lib/domain/advance";
import { evidenceOf, stepCells, trackerStatus } from "@/lib/domain/trackers";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : null);

describe("Utility bills: cycles", () => {
  it("monthly keeps the day; 30 / 31 become the last day of a short month", () => {
    expect(iso(nextCycleDue({ frequency: "MONTHLY", dueDay: 30 }, d("2027-01-30")))).toBe("2027-02-28");
    expect(iso(nextCycleDue({ frequency: "MONTHLY", dueDay: 30 }, d("2027-02-28")))).toBe("2027-03-30");
    expect(iso(nextCycleDue({ frequency: "MONTHLY", dueDay: 6 }, d("2026-12-06")))).toBe("2027-01-06");
  });
  it("month end, every N days, yearly, one-time", () => {
    expect(iso(nextCycleDue({ frequency: "MONTH_END" }, d("2026-12-31")))).toBe("2027-01-31");
    expect(iso(nextCycleDue({ frequency: "MONTH_END" }, d("2027-01-31")))).toBe("2027-02-28");
    expect(iso(nextCycleDue({ frequency: "EVERY_N_DAYS", everyNDays: 45 }, d("2026-12-20")))).toBe("2027-02-03");
    expect(iso(nextCycleDue({ frequency: "YEARLY", dueDay: 19 }, d("2027-05-19")))).toBe("2028-05-19");
    expect(nextCycleDue({ frequency: "ONE_TIME" }, d("2026-12-20"))).toBeNull();
  });
  it("calendar cycles within a window", () => {
    expect(cyclesBetween({ frequency: "MONTHLY", dueDay: 10 }, d("2026-12-10"), d("2027-01-01"), d("2027-03-31")).map(iso)).toEqual(["2027-01-10", "2027-02-10", "2027-03-10"]);
  });
  it("state: internal due 2 days before; Maker + Checker from then, Owner from the last date", () => {
    const b = { nextDueDate: d("2026-12-10"), leadDays: 2 };
    expect(iso(internalDueOf(b.nextDueDate, 2))).toBe("2026-12-08");
    expect(billState(b, d("2026-11-20"))).toBe("SCHEDULED");
    expect(billState(b, d("2026-12-03"))).toBe("UPCOMING");
    expect(billState(b, d("2026-12-08"))).toBe("DUE");
    expect(billState(b, d("2026-12-10"))).toBe("FINAL_DAY");
    expect(billState(b, d("2026-12-12"))).toBe("OVERDUE");
    expect(billState({ nextDueDate: null, leadDays: 2 }, d("2026-12-12"))).toBe("NO_DATE");
    expect(needsAction("UPCOMING")).toBe(false);
    expect(needsAction("DUE")).toBe(true);
    expect(ownerInvolved("DUE")).toBe(false);
    expect(ownerInvolved("FINAL_DAY")).toBe(true);
    expect(ownerInvolved("OVERDUE")).toBe(true);
  });
  it("first due date from the client's Due Day / Due Month columns", () => {
    const today = d("2026-12-03");
    expect(iso(firstDueFromRule("MONTHLY", today, { dueDay: 1 }))).toBe("2027-01-01");
    expect(iso(firstDueFromRule("MONTHLY", today, { dueDay: 6 }))).toBe("2026-12-06");
    expect(iso(firstDueFromRule("MONTH_END", today, {}))).toBe("2026-12-31");
    expect(iso(firstDueFromRule("YEARLY", today, { dueDay: 19, dueMonth: 5 }))).toBe("2027-05-19");
    expect(firstDueFromRule("EVERY_N_DAYS", today, { everyNDays: 45 })).toBeNull();
  });
});

describe("Utility bills: reading import rows", () => {
  const today = d("2026-12-03");
  it("dates in the usual formats; a bad one is reported", () => {
    expect(iso(parseBillDate("2026-12-31")!)).toBe("2026-12-31");
    expect(iso(parseBillDate("31-12-2026")!)).toBe("2026-12-31");
    expect(iso(parseBillDate("31/12/2026")!)).toBe("2026-12-31");
    expect(iso(parseBillDate("6-Dec-2026")!)).toBe("2026-12-06");
    expect(parseBillDate("")).toBeUndefined();
    expect(parseBillDate("31-02-2026")).toBeNull();
    expect(parseBillDate("next week")).toBeNull();
    expect(parseFrequency("Every N Days")).toBe("EVERY_N_DAYS");
    expect(parseFrequency("Month End")).toBe("MONTH_END");
    expect(parseFrequency("fortnightly")).toBeNull();
  });
  it("our template", () => {
    const head = ["Utility / bill name *", "Provider", "Account / consumer no.", "Location", "Frequency *", "Every N days", "Internal due date", "Last due date *", "Amount (usual)", "Maker *", "Checker *", "Owner", "Remark"];
    const map = mapBillHeaders(head)!;
    expect(map).not.toBeNull();
    const ok = readBillRow(["TPDDL Office", "TPDDL", "60006021772", "Office", "Monthly", "", "04-12-2026", "06-12-2026", "4,500", "Ginish", "Sanjay", "", ""], map, 4, today, { leadDays: 2 });
    expect("bill" in ok && ok.bill.leadDays).toBe(2);
    expect("bill" in ok && iso(ok.bill.nextDueDate)).toBe("2026-12-06");
    expect("bill" in ok && ok.bill.dueDay).toBe(6);
    expect("bill" in ok && ok.bill.usualAmount).toBe(4500);
    const bad = readBillRow(["", "", "", "", "Fortnightly", "", "", "2026/13/01", "", "", "Sanjay", "", ""], map, 5, today, { leadDays: 2 });
    expect("errors" in bad && bad.errors.join(" | ")).toMatch(/name is missing.*Frequency "Fortnightly".*not a date.*Maker is missing/);
    expect("skip" in readBillRow(["", "", ""], map, 6, today, { leadDays: 2 })).toBe(true);
  });
  it("the client's Bills Master sheet", () => {
    const head = ["S.No.", "Bills Name & Number", "Amount (₹)", "Due Date (as per bill)", "Repeat Type", "Due Day", "Due Month (1-12)", "Every N Days", "Last / One-time Due Date", "Maker", "Checker", "Lead Days", "Next Due Date", "Internal Due Date", "Days to Due", "Paid?", "Verified?", "Maker Seq", "Checker Seq", "Status"];
    const map = mapBillHeaders(head)!;
    const row = readBillRow(["13", "Tpddl Office- 60006021772", "", "1st of every month", "Monthly", "1", "", "", "", "Ginish", "Sanjay", "2", "2027-01-01", "2026-12-30", "30", "No", "No", "", "", "Scheduled"], map, 15, today, { leadDays: 2 });
    expect("bill" in row && iso(row.bill.nextDueDate)).toBe("2027-01-01");
    expect("bill" in row && row.bill.remark).toBe("1st of every month");
    const igl = readBillRow(["16", "Igl Bp No.- 4001831021", "", "Every 45 days", "Every N Days", "", "", "45", "", "Ginish", "Sanjay", "2", "", "", "", "", "", "", "", "Enter Last Due Date"], map, 18, today, { leadDays: 2 });
    expect("errors" in igl).toBe(true);
    const iglOpening = readBillRow(["16", "Igl Bp No.- 4001831021", "", "Every 45 days", "Every N Days", "", "", "45", "", "Ginish", "Sanjay", "2", "", "", "", "", "", "", "", ""], map, 18, today, { leadDays: 2 }, { allowNoDate: true });
    expect("bill" in iglOpening && iglOpening.bill.everyNDays).toBe(45);
    expect("bill" in iglOpening && iglOpening.bill.nextDueDate).toBeNull();
  });
  it("duplicates: same name and account number, spaces and case ignored", () => {
    expect(billKey("Jio  Home", "113 590")).toBe(billKey("jio home", "113590"));
    expect(billKey("Jio Home", "1")).not.toBe(billKey("Jio Home", "2"));
  });
});

describe("Driver duty & overtime", () => {
  const TIMES: PolicyTimes = {
    officeStart: "09:30", reportingGraceUntil: "09:45", officeEnd: "18:30", leavingGraceUntil: "18:45", halfDayIfLeavingBefore: "17:30", autoAbsentAt: "12:00",
    onsiteRequiredMinutes: 540, multiClientSiteMinutes: 510, driverReportingTime: "09:00", driverDutyMinutes: 600,
  };
  const DRIVER = { attendanceProfile: "DRIVER", siteReportingTime: null };
  it("10 hours' duty from the driver's reporting time", () => {
    const s = daySchedule(TIMES, DRIVER);
    expect([hhmm(s.start), hhmm(s.end)]).toEqual(["09:00", "19:00"]);
  });
  it("a day's revised reporting time moves the whole day (not late against it)", () => {
    const s = daySchedule(TIMES, { ...DRIVER, reportingOverride: "11:00" });
    expect([hhmm(s.start), hhmm(s.end)]).toEqual(["11:00", "21:00"]);
    const b = daySchedule(TIMES, { attendanceProfile: "STANDARD", siteReportingTime: null, reportingOverride: "11:00" });
    expect([hhmm(b.start), hhmm(b.end)]).toEqual(["11:00", "20:00"]);
  });
  it("overtime only beyond 10 hours, in steps, at ₹100 an hour", () => {
    const s = daySchedule(TIMES, DRIVER);
    expect(driverOvertime(600, s, {})).toBe(0);
    expect(driverOvertime(689, s, {})).toBe(60);
    expect(driverOvertime(689, s, { driverOvertimeStepMinutes: 60 })).toBe(60);
    expect(driverOvertime(719, s, { driverOvertimeStepMinutes: 60 })).toBe(60);
    expect(driverOvertime(745, s, { driverOvertimeStepMinutes: 1 })).toBe(145);
    expect(driverOvertime(null, s, {})).toBe(0);
    expect(driverOvertimeAmount(90, {})).toBe(150);
    expect(driverOvertimeAmount(60, { driverOvertimeRate: 120 })).toBe(120);
  });
});

describe("Staff departments", () => {
  it("exactly the six the client listed, each with its team where it decides one", () => {
    expect(STAFF_DEPARTMENTS.map((x) => x.name)).toEqual(["Backend Team", "Multi-Client Visit Team", "Outsourcing – Full Time", "Driver", "Office boy", "Audit department"]);
    expect(teamOfDepartment("driver")).toBe("DRIVER");
    expect(teamOfDepartment("Office boy")).toBeNull();
    expect(departmentForTeam("ONSITE")).toBe("Outsourcing – Full Time");
  });
});

describe("Advance policy", () => {
  const P: AdvancePolicy = { minServiceMonths: 6, maxTimesSalary: 1, maxAmount: 50000, maxInstalments: 6, maxEmiPercent: 25, oneOpenOnly: true };
  it("meets the policy", () => {
    expect(advancePolicyProblems(P, { amount: 20000, monthlyDeduction: 5000, monthlySalary: 30000, serviceMonths: 12, openBalance: 0 })).toEqual([]);
  });
  it("each condition is reported", () => {
    const out = advancePolicyProblems(P, { amount: 40000, monthlyDeduction: 5000, monthlySalary: 30000, serviceMonths: 3, openBalance: 2000 });
    expect(out.join(" | ")).toMatch(/6 months of service.*earlier advance.*most you can ask.*6 monthly instalments/);
    expect(advancePolicyProblems(P, { amount: 20000, monthlyDeduction: 10000, monthlySalary: 30000, serviceMonths: 12, openBalance: 0 })[0]).toMatch(/25%/);
  });
  it("no joining date or salary in the ERP does not block (the administrator judges)", () => {
    expect(advancePolicyProblems(P, { amount: 20000, monthlyDeduction: 5000, monthlySalary: null, serviceMonths: null, openBalance: 0 })).toEqual([]);
  });
});

describe("Trackers: status from the task's steps", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const base = { workflowCode: "WF_GSTR1", stageNo: 0, stageUpdatedAt: null, createdAt: new Date("2026-12-02T00:00:00Z"), status: "PENDING", dueAt: new Date("2026-12-11T00:00:00Z") };
  it("not started → working → filed / done", () => {
    expect(trackerStatus(base, now)).toBe("not_started");
    expect(trackerStatus({ ...base, stageNo: 2, stageUpdatedAt: now }, now)).toBe("working");
    expect(trackerStatus({ ...base, stageNo: 6, stageUpdatedAt: now }, now)).toBe("done");
    expect(trackerStatus({ ...base, status: "COMPLETED" }, now)).toBe("done");
  });
  it("overdue past the internal due date, or stuck 7 days on a step", () => {
    expect(trackerStatus({ ...base, internalDue: new Date("2026-12-01T00:00:00Z") }, now)).toBe("overdue");
    expect(trackerStatus({ ...base, stageNo: 2, stageUpdatedAt: new Date("2026-11-20T00:00:00Z") }, now)).toBe("overdue");
  });
  it("notices wait with the department after the reply is filed; waiting for the client's payment", () => {
    expect(trackerStatus({ ...base, workflowCode: "WF_NOTICE", stageNo: 7, stageUpdatedAt: now }, now)).toBe("waiting");
    expect(trackerStatus({ ...base, workflowCode: "WF_GST", stageNo: 5, stageUpdatedAt: now }, now)).toBe("waiting");
  });
  it("matrix cells", () => {
    expect(stepCells({ ...base, stageNo: 2, stageUpdatedAt: now }, now)).toEqual(["done", "done", "working", "todo", "todo", "todo", "todo"]);
    expect(stepCells({ ...base, stageNo: 1, stageUpdatedAt: now, internalDue: new Date("2026-12-01T00:00:00Z") }, now)[1]).toBe("overdue");
    expect(evidenceOf("Step 6 of 7: Return filed on portal — ARN AA071226000123")).toBe("ARN AA071226000123");
    expect(evidenceOf("Step 2 of 7: Information entered")).toBeNull();
  });
});
