import { describe, expect, it } from "vitest";
import fixture from "./fixtures/compliance-rules-fy2026-27.json";
import { COMPLIANCE_CATALOGUE } from "@/lib/domain/compliance-catalogue";
import {
  describeSchedule, firstPeriod, fromIso, iso, periodsBetween, planOccurrences, previousWorkingDay, suggestedStartDate, type Schedule,
} from "@/lib/domain/compliance-schedule";
import { stageProgress, workflowFor, WORKFLOWS } from "@/lib/domain/compliance-workflows";
import { resolveComplianceTeam, type TeamAllocationLite } from "@/lib/domain/compliance-team";
import { canPerform } from "@/lib/domain/task-workflow";
import { complianceStatus, isEscalated } from "@/lib/domain/compliance";

// The client's workbook "Compliance Due Dates, Internal Due & Task Rules for ERP" (Dec 2026): every row with a
// date (FY 2026-27 and the annual returns due in it). Internal due and task dates in the fixture are the
// sheet's own WORKDAY.INTL formulas (Sunday weekend, no holidays).

const byCode = new Map(COMPLIANCE_CATALOGUE.map((c) => [c.code, c]));
const SHEET_CODE: Record<string, string> = { TDSRET: "TDSRET140" };
const schedule = (code: string) => byCode.get(SHEET_CODE[code] ?? code)!.schedule!;
const FROM = fromIso("2026-04-01");
const TO = fromIso("2027-07-31");

describe("compliance rules match the client's sheet (FY 2026-27)", () => {
  const rows = fixture as { code: string; period: string; due: string; lead: number; internal: string; task: string }[];

  it("covers every dated row", () => {
    expect(rows.length).toBe(163);
    for (const r of rows) expect(byCode.has(SHEET_CODE[r.code] ?? r.code), r.code).toBe(true);
  });

  it("gives the statutory, internal and task dates of every row", () => {
    const delhi = "07";
    for (const r of rows) {
      const s = schedule(r.code);
      // The sheet's date-based ROC rows assume an AGM on 30 Sep 2026.
      const start = s.kind === "agm" ? fromIso("2026-09-30") : null;
      const occ = planOccurrences({ schedule: s, startDate: start, leadDays: r.lead, internalDays: 2, stateCode: delhi }, FROM, TO);
      const o = occ.find((x) => iso(x.due) === r.due);
      expect(o, `${r.code} ${r.period} due ${r.due}`).toBeTruthy();
      expect(iso(o!.internalDue), `${r.code} ${r.period} internal`).toBe(r.internal);
      // AGM rows: the sheet keeps its task date even when it is before the AGM; ours is the same rule.
      expect(iso(o!.taskDate), `${r.code} ${r.period} task`).toBe(r.task);
    }
  });

  it("has no due date the sheet does not have, for the periodic rules", () => {
    for (const code of ["GSTR1", "GSTR3B", "IFF", "PMT06", "GSTR1Q", "CMP08", "TDSPAY", "TCSRET", "F131", "ADVTAX", "ITC04", "MSME1"]) {
      const s = schedule(code);
      const sheet = rows.filter((r) => r.code === code).map((r) => r.due).sort();
      const ours = periodsBetween(s, fromIso(sheet[0]), fromIso(sheet[sheet.length - 1]), "07").map((p) => iso(p.due));
      expect(ours, code).toEqual(sheet);
    }
  });

  it("labels the periods as the task shows them", () => {
    const p = (code: string, due: string) => periodsBetween(schedule(code), fromIso(due), fromIso(due), "07")[0].label;
    expect(p("GSTR3B", "2026-12-20")).toBe("Nov-2026");
    expect(p("TDSRET", "2027-05-31")).toBe("Jan–Mar 2027");
    expect(p("GSTR9", "2026-12-31")).toBe("FY 2025-26");
    expect(p("ADVTAX", "2026-12-15")).toBe("Q3 – 75% · FY 2026-27");
    expect(p("ITC04", "2027-04-25")).toBe("Oct 2026–Mar 2027");
  });
});

describe("the date entered on a client's compliance is the first task date", () => {
  // The user's example: task on 3 July, internal due 8 July, statutory due 10 July — then 3 Aug, 3 Sep …
  const tenth: Schedule = { kind: "monthly", day: 10 };

  it("repeats the same number of days before every later due date", () => {
    const occ = planOccurrences({ schedule: tenth, startDate: fromIso("2026-07-03"), leadDays: 7, internalDays: 2 }, FROM, fromIso("2026-10-31"));
    expect(occ.map((o) => [o.label, iso(o.taskDate), iso(o.internalDue), iso(o.due)])).toEqual([
      ["Jun-2026", "2026-07-03", "2026-07-08", "2026-07-10"],
      ["Jul-2026", "2026-08-03", "2026-08-08", "2026-08-10"],
      // 3 Sep 2026 is a Thursday; 10 Sep − 2 = 8 Sep (Tuesday).
      ["Aug-2026", "2026-09-03", "2026-09-08", "2026-09-10"],
      // 3 Oct 2026 is a Saturday (working day); 8 Oct is a Thursday.
      ["Sep-2026", "2026-10-03", "2026-10-08", "2026-10-10"],
    ]);
    expect(occ.every((o) => o.scheduled)).toBe(true);
  });

  it("starts with the earliest period due on or after the date", () => {
    const first = firstPeriod({ schedule: { kind: "monthly", day: 20 }, startDate: fromIso("2026-12-03"), leadDays: 9, internalDays: 2 });
    expect(first?.label).toBe("Nov-2026");
  });

  it("moves a task date that lands on a Sunday or an office holiday to the working day before", () => {
    // 11 Oct 2026 is a Sunday. Lead 7 from 3 Jul repeats on the 3rd; take a rule whose task lands on a Sunday.
    const occ = planOccurrences({ schedule: { kind: "monthly", day: 18 }, startDate: fromIso("2026-07-11"), leadDays: 0, internalDays: 2 }, FROM, fromIso("2026-11-30"));
    const oct = occ.find((o) => o.label === "Sep-2026")!;
    expect(iso(oct.taskDate)).toBe("2026-10-10");
    const holidays = new Set(["2026-10-10"]);
    expect(iso(previousWorkingDay(fromIso("2026-10-11"), holidays))).toBe("2026-10-09");
  });

  it("never gives an internal due date before the task date", () => {
    // Entered the day before the due date: the task is due internally the same day.
    const [o] = planOccurrences({ schedule: { kind: "monthly", day: 20 }, startDate: fromIso("2026-12-19"), leadDays: 9, internalDays: 2 }, FROM, fromIso("2026-12-31"));
    expect(iso(o.taskDate)).toBe("2026-12-19");
    expect(iso(o.internalDue)).toBe("2026-12-19");
  });

  it("applies a government extension to the due and internal due dates, not to the task date", () => {
    const ext = new Map([["FY2025-26", fromIso("2027-01-31")]]);
    const [o] = planOccurrences({ schedule: schedule("GSTR9"), startDate: fromIso("2026-12-01"), leadDays: 10, internalDays: 2, extensions: ext }, FROM, fromIso("2027-02-28"));
    expect([iso(o.taskDate), iso(o.internalDue), iso(o.due), iso(o.originalDue)]).toEqual(["2026-12-01", "2027-01-29", "2027-01-31", "2026-12-31"]);
  });

  it("repeats a 3-year rule (DIR-3 KYC) every third year from the first", () => {
    const occ = planOccurrences({ schedule: schedule("DIRKYC"), startDate: fromIso("2026-06-20"), leadDays: 10, internalDays: 2 }, FROM, fromIso("2033-12-31"));
    expect(occ.map((o) => iso(o.due))).toEqual(["2026-06-30", "2029-06-30", "2032-06-30"]);
  });
});

describe("state groups, AGM and event rules", () => {
  it("gives GSTR-3B (QRMP) the 22nd for Maharashtra and the 24th for Delhi", () => {
    const s = schedule("GSTR3BQ");
    expect(iso(periodsBetween(s, fromIso("2026-10-01"), fromIso("2026-10-31"), "27")[0].due)).toBe("2026-10-22");
    expect(iso(periodsBetween(s, fromIso("2026-10-01"), fromIso("2026-10-31"), "07")[0].due)).toBe("2026-10-24");
  });

  it("dates AGM-based forms from the AGM date entered, every year", () => {
    const occ = planOccurrences({ schedule: schedule("AOC4"), startDate: fromIso("2026-09-25"), leadDays: 10, internalDays: 2 }, FROM, fromIso("2027-12-31"));
    expect(occ.map((o) => [o.label, iso(o.due)])).toEqual([["FY 2025-26", "2026-10-25"], ["FY 2026-27", "2027-10-25"]]);
  });

  it("creates one task for an event: at once for a request, ahead of an expiry", () => {
    const reg = planOccurrences({ schedule: schedule("GSTREG"), startDate: fromIso("2026-12-02"), leadDays: 0, internalDays: 2 }, FROM, TO);
    expect(reg.map((o) => [iso(o.taskDate), iso(o.internalDue), iso(o.due)])).toEqual([["2026-12-02", "2026-12-07", "2026-12-09"]]);
    const dsc = planOccurrences({ schedule: schedule("DSC"), startDate: fromIso("2027-01-20"), leadDays: 10, internalDays: 2 }, FROM, TO);
    expect(dsc.map((o) => [iso(o.taskDate), iso(o.due)])).toEqual([["2027-01-09", "2027-01-20"]]);
    const appeal = planOccurrences({ schedule: schedule("GSTAPP"), startDate: fromIso("2026-11-30"), leadDays: 0, internalDays: 2 }, FROM, TO);
    expect(iso(appeal[0].due)).toBe("2027-02-28");
  });

  it("suggests the rule's task date of the period still open", () => {
    const s = schedule("GSTR1");
    // 1 Dec 2026: Nov return due 11 Dec, task 1 Dec.
    expect(iso(suggestedStartDate({ schedule: s, leadDays: 10, internalDays: 2 }, fromIso("2026-12-01"))!)).toBe("2026-12-01");
    // 5 Dec: the Nov return is still open (internal due 9 Dec): suggest its task date, created at once.
    expect(iso(suggestedStartDate({ schedule: s, leadDays: 10, internalDays: 2 }, fromIso("2026-12-05"))!)).toBe("2026-12-01");
    // 10 Dec: past the internal due; the next one is the Dec return (due 11 Jan, task 1 Jan).
    expect(iso(suggestedStartDate({ schedule: s, leadDays: 10, internalDays: 2 }, fromIso("2026-12-10"))!)).toBe("2027-01-01");
    expect(suggestedStartDate({ schedule: schedule("AOC4"), leadDays: 10, internalDays: 2 }, fromIso("2026-12-01"))).toBeNull();
  });

  it("describes the rules in words", () => {
    expect(describeSchedule(schedule("TDSPAY"))).toBe("7th of next month (Mar: 30 Apr)");
    expect(describeSchedule(schedule("TDSRET"))).toBe("31st of the month after the quarter (Q4: 31 May)");
    expect(describeSchedule(schedule("AOC4"))).toBe("AGM date + 30 days");
  });
});

describe("catalogue and workflows", () => {
  it("links every scheduled compliance to a known workflow, and codes are unique", () => {
    const codes = COMPLIANCE_CATALOGUE.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of COMPLIANCE_CATALOGUE) if (c.workflow) expect(workflowFor(c.workflow), c.code).toBeTruthy();
    for (const c of COMPLIANCE_CATALOGUE) if (c.schedule) expect(c.leadDays, c.code).not.toBeNull();
  });

  it("has the sheet's 20 workflows, the tax audit (S.No. 219) and their steps", () => {
    expect(WORKFLOWS.length).toBe(21);
    expect(workflowFor("WF_TAXAUDIT")!.stages.length).toBe(8);
    expect(workflowFor("WF_GST")!.stages.length).toBe(9);
    expect(workflowFor("WF_GSTR1")!.stages.length).toBe(7);
    expect(workflowFor("WF_ITR")!.stages.length).toBe(11);
    const p = stageProgress("WF_GST", 5)!;
    expect([p.label, p.percent, p.status]).toEqual(["Step 5 of 9: Challan / payment details given to client", 56, "WAITING_PAYMENT"]);
  });
});

describe("who gets an automatic compliance task", () => {
  const at = (s: string) => new Date(`${s}T00:00:00Z`);
  const team: TeamAllocationLite[] = [
    { employeeId: "junior", seniorityLevel: "JUNIOR", reportsToEmployeeId: "tl", teamLeaderEmployeeId: "hod", department: null, startDate: at("2026-04-01") },
    { employeeId: "mid", seniorityLevel: "MID_LEVEL", reportsToEmployeeId: "hod", teamLeaderEmployeeId: "hod", department: null, startDate: at("2026-04-01") },
    { employeeId: "senior", seniorityLevel: "SENIOR", reportsToEmployeeId: null, teamLeaderEmployeeId: null, department: null, startDate: at("2026-04-01") },
  ];

  it("gives the junior the making, the mid-level the checking and the senior the final review", () => {
    expect(resolveComplianceTeam(team, "GST", {}, "sanjay")).toEqual({ makerId: "junior", checkerId: "mid", reviewerId: "senior", unallocated: false });
  });

  it("falls back to the reports-to and team leader of the junior's allocation", () => {
    expect(resolveComplianceTeam([team[0]], "GST", {}, "sanjay")).toEqual({ makerId: "junior", checkerId: "tl", reviewerId: "hod", unallocated: false });
  });

  it("lets the client's compliance name its own maker, checker and reviewer", () => {
    expect(resolveComplianceTeam(team, "GST", { makerId: "x", checkerId: "y", reviewerId: "z" }, "sanjay")).toEqual({ makerId: "x", checkerId: "y", reviewerId: "z", unallocated: false });
  });

  it("sends the task to the 'if not allocated' person when the client has no team", () => {
    expect(resolveComplianceTeam([], "GST", {}, "sanjay")).toEqual({ makerId: "sanjay", checkerId: null, reviewerId: null, unallocated: true });
    expect(resolveComplianceTeam([], "GST", {}, null)).toEqual({ makerId: null, checkerId: null, reviewerId: null, unallocated: true });
  });

  it("prefers the team of the department's own service", () => {
    const gst = { ...team[0], employeeId: "gst-junior", department: "GST" };
    expect(resolveComplianceTeam([...team, gst], "GST", {}, null).makerId).toBe("gst-junior");
    expect(resolveComplianceTeam([...team, gst], "TDS", {}, null).makerId).toBe("junior");
  });
});

describe("final reviewer (HOD) on a compliance task", () => {
  const parties = { makerEmployeeId: "m", checkerEmployeeId: "c", reviewerEmployeeId: "r" };
  const staff = (id: string) => ({ role: "STAFF" as const, employeeId: id, isAssignee: false });
  it("may approve as well as the checker; the maker may not", () => {
    expect(canPerform(staff("c"), parties, "approve")).toBe(true);
    expect(canPerform(staff("r"), parties, "approve")).toBe(true);
    expect(canPerform(staff("m"), parties, "approve")).toBe(false);
    expect(canPerform(staff("x"), parties, "approve")).toBe(false);
  });
  it("counts a filing overdue after its internal due date and escalated after the statutory one", () => {
    const today = fromIso("2026-12-19");
    const e = { dueDate: fromIso("2026-12-20"), internalDueDate: fromIso("2026-12-18"), actionTaken: false, reminderLeadDays: 4 };
    expect(complianceStatus(e, today)).toBe("OVERDUE");
    expect(isEscalated(e, today)).toBe(false);
    expect(isEscalated(e, fromIso("2026-12-21"))).toBe(true);
    expect(complianceStatus({ ...e, actionTaken: true }, today)).toBe("COMPLETED");
    // Filed with its ARN: not overdue and not escalated, though the task still waits for the checker. An ARN without a date is not enough.
    const filed = { ...e, filingReference: "AA1", filedOn: today };
    expect(complianceStatus(filed, today)).toBe("COMPLETED");
    expect(isEscalated(filed, fromIso("2026-12-21"))).toBe(false);
    expect(complianceStatus({ ...filed, filedOn: null }, today)).toBe("OVERDUE");
  });
});
