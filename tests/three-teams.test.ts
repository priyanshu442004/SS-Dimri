// The three teams (client, 2 Dec 2026) and the salary they lead to, worked out to the rupee.
//   Backend team            office hours 9:30–18:30, wherever they mark in
//   Outsourcing team        9 hours from the client's opening time
//   Multi-client visit team office hours; 8 h 30 min on a day marked in or out at a client
import { describe, expect, it } from "vitest";
import {
  computePay, daySchedule, hhmm, overtimeDayShare, scheduleAtMarkOut, scheduleFor, scoreMonth, teamHoursText, teamOf, teamOptions, timesOfDay,
  type DayInput, type PolicyNumbers, type PolicyTimes, type Schedule,
} from "@/lib/domain/attendance-policy";
import { fileMatch, searchWords } from "@/lib/ai/file-match";
import { addDays, dateOnly, toIsoDate } from "@/lib/dates";

const TZ = "Asia/Kolkata";
const ist = (iso: string) => new Date(`${iso}+05:30`);
const TIMES: PolicyTimes = {
  officeStart: "09:30", reportingGraceUntil: "09:45", officeEnd: "18:30", leavingGraceUntil: "18:45", halfDayIfLeavingBefore: "17:30", autoAbsentAt: "12:00",
  onsiteRequiredMinutes: 540, multiClientSiteMinutes: 510,
};
const NUM: PolicyNumbers = {
  lateArrivalsPerHalfDay: 3, lateGracePerMonth: 1, veryLateAfterMinutes: 60, paidLeavesPerMonth: 1, unrequestedAbsenceDays: 2, noLeaveBonusDays: 2,
  overtimeMinutesPerDay: 540, officeDayMinutes: 540, requestMarksPerMonth: 3,
};
const span = (s: Schedule) => [s.start, s.graceUntil, s.halfDayBefore, s.end, s.overtimeAfter, s.absentAt].map(hhmm);
const BACKEND = { attendanceProfile: "STANDARD", siteReportingTime: null };
const MULTI = { attendanceProfile: "MULTI_CLIENT", siteReportingTime: null };
const OUT = (t: string | null) => ({ attendanceProfile: "ONSITE", siteReportingTime: t });

describe("Backend team: office hours, wherever they mark in", () => {
  it("office day 9:30–18:30 with grace 9:45, half day before 17:30, overtime after 18:45, absent at 12:00", () => {
    expect(span(daySchedule(TIMES, BACKEND))).toEqual(["09:30", "09:45", "17:30", "18:30", "18:45", "12:00"]);
  });
  it("at a client whose office opens at 10:30: still office hours (not the client's time)", () => {
    expect(span(daySchedule(TIMES, BACKEND, { inLocation: "CLIENT_OFFICE", clientOpens: "10:30" }))).toEqual(["09:30", "09:45", "17:30", "18:30", "18:45", "12:00"]);
    expect(span(daySchedule(TIMES, BACKEND, { inLocation: "CLIENT_VISIT", outLocation: "CLIENT_VISIT" }))[3]).toBe("18:30");
  });
  it("marking out at a client changes nothing", () => {
    const s = daySchedule(TIMES, BACKEND, { inLocation: "OFFICE" });
    expect(scheduleAtMarkOut(TIMES, BACKEND, s, "OFFICE", "CLIENT_VISIT")).toBe(s);
  });
});

describe("Outsourcing team: 9 hours from the client's opening time", () => {
  it("from the time the Team Lead set: 10:10 → 19:10, everything moves with it", () => {
    expect(span(daySchedule(TIMES, OUT("10:10")))).toEqual(["10:10", "10:25", "18:10", "19:10", "19:25", "12:40"]);
  });
  it("reporting straight to a client with an opening time uses that client's time", () => {
    expect(span(daySchedule(TIMES, OUT("10:10"), { inLocation: "CLIENT_OFFICE", clientOpens: "11:00" })).slice(0, 4)).toEqual(["11:00", "11:15", "19:00", "20:00"]);
  });
  it("a day at the firm's office keeps their client timing (as before); no time set → office start, 9 h", () => {
    expect(span(daySchedule(TIMES, OUT("11:00"), { inLocation: "OFFICE" })).slice(0, 4)).toEqual(["11:00", "11:15", "19:00", "20:00"]);
    expect(span(daySchedule(TIMES, OUT(null)))).toEqual(["09:30", "09:45", "17:30", "18:30", "18:45", "12:00"]);
  });
  it("the old per-person hours are ignored: every outsourcing day is 9 h", () => {
    const s = daySchedule(TIMES, { ...OUT("11:00"), siteDayMinutes: 480 });
    expect(s.end - s.start).toBe(540);
  });
});

describe("Multi-client visit team: office 9 h; 8 h 30 min on a client day", () => {
  it("before mark-in and on an office day: office hours", () => {
    expect(span(daySchedule(TIMES, MULTI))).toEqual(["09:30", "09:45", "17:30", "18:30", "18:45", "12:00"]);
    expect(span(daySchedule(TIMES, MULTI, { inLocation: "OFFICE", outLocation: "OFFICE" }))[3]).toBe("18:30");
  });
  it("marked in at a client: 9:30–18:00, half day before 17:00, overtime after 18:15", () => {
    expect(span(daySchedule(TIMES, MULTI, { inLocation: "CLIENT_VISIT" }))).toEqual(["09:30", "09:45", "17:00", "18:00", "18:15", "12:00"]);
    expect(span(daySchedule(TIMES, MULTI, { inLocation: "CLIENT_OFFICE" }))[3]).toBe("18:00");
  });
  it("reporting straight to a client that opens at 10:00: 10:00–18:30", () => {
    expect(span(daySchedule(TIMES, MULTI, { inLocation: "CLIENT_OFFICE", clientOpens: "10:00" })).slice(0, 4)).toEqual(["10:00", "10:15", "17:30", "18:30"]);
  });
  it("in at the office, out at a client: the day becomes 9:30–18:00 at mark-out", () => {
    const office = daySchedule(TIMES, MULTI, { inLocation: "OFFICE" });
    expect(span(scheduleAtMarkOut(TIMES, MULTI, office, "OFFICE", "CLIENT_VISIT"))).toEqual(["09:30", "09:45", "17:00", "18:00", "18:15", "12:00"]);
    // In and out at the office: unchanged. In at a client: already the client day, unchanged at mark-out.
    expect(scheduleAtMarkOut(TIMES, MULTI, office, "OFFICE", "OFFICE")).toBe(office);
    const client = daySchedule(TIMES, MULTI, { inLocation: "CLIENT_VISIT" });
    expect(scheduleAtMarkOut(TIMES, MULTI, client, "CLIENT_VISIT", "OFFICE")).toBe(client);
  });
  it("the day saved on the record (as HH:MM) reads back the same", () => {
    const s = daySchedule(TIMES, MULTI, { inLocation: "CLIENT_VISIT" });
    expect(span(scheduleFor(TIMES, OUT("11:00"), { start: hhmm(s.start), end: hhmm(s.end) }))).toEqual(span(s));
  });
  it("leaving a client day at 17:30 is early (needs permission) but not a half day; 16:55 is a half day", () => {
    const s = daySchedule(TIMES, MULTI, { inLocation: "CLIENT_VISIT" });
    const t1 = timesOfDay({ timeIn: ist("2026-11-02T09:30:00"), timeOut: ist("2026-11-02T17:30:00") }, "2026-11-02", s, 60, TZ);
    expect([t1.leftEarly, t1.earlyHalfDay]).toEqual([true, false]);
    const t2 = timesOfDay({ timeIn: ist("2026-11-02T09:30:00"), timeOut: ist("2026-11-02T16:55:00") }, "2026-11-02", s, 60, TZ);
    expect(t2.earlyHalfDay).toBe(true);
    const t3 = timesOfDay({ timeIn: ist("2026-11-02T09:30:00"), timeOut: ist("2026-11-02T18:00:00") }, "2026-11-02", s, 60, TZ);
    expect([t3.leftEarly, t3.workedMinutes]).toEqual([false, 510]);
  });
});

describe("team names and choices: only the three teams", () => {
  it("the three teams with their hours, and drivers (3 Dec 2026)", () => {
    expect(teamOptions(TIMES).map((o) => o.label)).toEqual([
      "Backend team — office 09:30–18:30 (9 h)",
      "Outsourcing team — 9 h from the client's opening time",
      "Multi-client visit team — office 09:30–18:30; 8 h 30 min on a day at a client",
      "Driver — 10 h duty from 09:30; overtime after that",
    ]);
    expect(teamHoursText("MULTI_CLIENT", { ...TIMES, multiClientSiteMinutes: 480 })).toContain("8 h on a day at a client");
  });
  it("an unknown or old profile is read as the backend team", () => {
    expect(teamOf("FAR_CLIENT")).toBe("STANDARD");
    expect(teamOf(null)).toBe("STANDARD");
    expect(teamOf("MULTI_CLIENT")).toBe("MULTI_CLIENT");
  });
});

describe("overtime is valued against the day's own hours", () => {
  it("54 min on a 9 h day = 0.1 day; 51 min on an 8 h 30 min day = 0.1 day", () => {
    expect(overtimeDayShare(54, { start: 570, end: 1110 }, NUM)).toBeCloseTo(0.1, 10);
    expect(overtimeDayShare(51, { start: 570, end: 1080 }, NUM)).toBeCloseTo(0.1, 10);
    expect(overtimeDayShare(0, { start: 570, end: 1080 }, NUM)).toBe(0);
    // Without the office length (older callers): minutes ÷ the policy's minutes per day.
    expect(overtimeDayShare(51, { start: 570, end: 1080 }, { overtimeMinutesPerDay: 540 })).toBeCloseTo(51 / 540, 10);
  });
});

/** November 2026 (1 Nov is a Sunday, 30 days) for a multi-client visit team member. */
function november(over: Record<string, Partial<DayInput>>) {
  const OFFICE = daySchedule(TIMES, MULTI, { inLocation: "OFFICE" });
  const out: (DayInput & { inMonth: boolean })[] = [];
  for (let d = dateOnly("2026-10-25"); d <= dateOnly("2026-12-06"); d = addDays(d, 1)) {
    const iso = toIsoDate(d);
    const off = d.getUTCDay() === 0;
    const future = iso > "2026-11-30";
    const base: DayInput = {
      iso, off, employed: true, future, schedule: OFFICE, leave: null, requested: false, lateIntimated: false, earlyLeaveApproved: false, overtimeApproved: false,
      record: off || future ? null : { status: "PRESENT", timeIn: ist(`${iso}T09:30:00`), timeOut: ist(`${iso}T18:30:00`) },
    };
    out.push({ ...base, ...over[iso], inMonth: iso.startsWith("2026-11") });
  }
  return out;
}

describe("a month's salary for the multi-client visit team (₹30,000, 30 days → ₹1,000 a day)", () => {
  const CLIENT = daySchedule(TIMES, MULTI, { inLocation: "CLIENT_VISIT" });
  const day = (iso: string, inT: string, outT: string, extra: Partial<DayInput> = {}): Partial<DayInput> =>
    ({ record: { status: "PRESENT", timeIn: ist(`${iso}T${inT}:00`), timeOut: ist(`${iso}T${outT}:00`) }, ...extra });
  const score = scoreMonth(november({
    "2026-11-02": day("2026-11-02", "09:30", "18:00", { schedule: CLIENT }), // full client day
    "2026-11-03": day("2026-11-03", "09:30", "16:55", { schedule: CLIENT }), // left before 17:00 → ½ day
    "2026-11-04": day("2026-11-04", "09:30", "17:30", { schedule: CLIENT }), // early, not a half day
    "2026-11-05": day("2026-11-05", "09:30", "19:06", { schedule: CLIENT, overtimeApproved: true }), // 51 min after 18:15 → 0.1 day
    "2026-11-06": day("2026-11-06", "09:30", "19:39", { overtimeApproved: true }), // office: 54 min after 18:45 → 0.1 day
    "2026-11-09": day("2026-11-09", "10:00", "18:30"), // three late arrivals → ½ day
    "2026-11-10": day("2026-11-10", "10:00", "18:30"),
    "2026-11-11": day("2026-11-11", "10:00", "18:30"),
    "2026-11-12": { record: null }, // absent, no request → counts double
  }), NUM, TZ);
  const pay = computePay({ monthlySalary: 30000, daysInMonth: 30, complete: true, fullMonth: true, score, fines: 0 }, NUM);

  it("deductions: ½ (left a client day before 17:00) + ½ (3 lates) + 2 (absent without request) = 3 days", () => {
    expect(score.earlyHalfDays).toBe(0.5);
    expect(score.lateHalfDays).toBe(0.5);
    expect(score.absentDaysCharged).toBe(2);
    expect(score.unpaidDays).toBe(3);
    expect(score.payableDays).toBe(27);
    expect(score.days.find((d) => d.iso === "2026-11-04")?.leftEarlyUnapproved).toBe(true);
  });
  it("overtime: 51 + 54 minutes = 0.2 day (each against its own day's hours)", () => {
    expect(score.overtimeMinutes).toBe(105);
    expect(score.overtimeDays).toBeCloseTo(0.2, 10);
    expect(pay.overtimeDays).toBe(0.2);
    expect(pay.overtimePay).toBe(200);
  });
  it("salary: ₹1,000 × (27 + 0.2 overtime + 1 no-leave bonus day) = ₹28,200", () => {
    expect(pay.perDay).toBe(1000);
    expect(pay.bonusDays).toBe(1); // one day of absence takes one of the two bonus days
    expect(pay.payableDaysTotal).toBe(28.2);
    expect(pay.basePay).toBe(27000);
    expect(pay.salaryForDays).toBe(28200);
    expect(pay.net).toBe(28200);
  });
  it("with fines, an advance, conveyance and an allowance: every line adds up", () => {
    const p = computePay({ monthlySalary: 30000, daysInMonth: 30, complete: true, fullMonth: true, score, fines: 200, conveyance: 1234.5, advanceDeduction: 1000, fixedAllowance: 600 }, NUM);
    expect(p.fixedAllowance).toBe(540); // ₹600 × 27 payable ÷ 30
    expect(p.net).toBe(28200 + 540 + 1234.5 - 200 - 1000);
  });
});

describe("assistant: finding client files by name (never by content)", () => {
  const files = [
    "ITR set FY 2025-26 ITR & COMPURTATION (FY-2025-26).pdf",
    "ITR set FY 2024-25 ITR & COMPURTATION (FY-2024-25).pdf",
    "ITR Set FY 2023-24 ITR & COMPURTATION (FY-2023-24).pdf",
    "GST RC AA071123072188B_RC28122023.pdf",
    "PAN Card SONAL PAN CARD.jpg",
    "Aadhar card Sonal Aadhar -derawala nagar.pdf",
    "ACK558269820011024 FY 2023-24.pdf",
    "Company profile.pdf",
  ];
  const hits = (q: string) => files.filter((f) => fileMatch(f, searchWords(q)).allMatched);
  it("“ITR for year 2024” finds both financial years around 2024, not 2025-26", () => {
    expect(searchWords("can you get me ITR for year 2024 from ABC")).toEqual(["itr", "2024", "abc"].filter((w) => w !== "abc").concat(["abc"]));
    expect(hits("ITR 2024")).toEqual([files[1], files[2]]);
    expect(hits("itr fy 2025-26")).toEqual([files[0]]);
    expect(hits("income tax return 2023")).toEqual([files[2]]);
  });
  it("certificates, PAN, Aadhaar by everyday words", () => {
    expect(hits("GST certificate")).toEqual([files[3]]);
    expect(hits("pan")).toEqual([files[4]]);
    expect(hits("aadhaar")).toEqual([files[5]]);
    expect(hits("acknowledgement 2024")).toEqual([files[6]]);
  });
  it("“pan” is not found inside another word", () => {
    expect(fileMatch("Company profile.pdf", ["pan"]).score).toBe(0);
  });
});
