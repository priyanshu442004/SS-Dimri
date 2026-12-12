import { describe, expect, it } from "vitest";
import { BIRTHDAY_NOTICE_DAYS, birthdayInYear, birthdayWhen, nextBirthday } from "@/lib/domain/birthdays";
import { automaticWithoutDate, fromIso, iso, lateInternalDue, planOccurrences, type Schedule } from "@/lib/domain/compliance-schedule";
import { notificationTab } from "@/lib/domain/notification-kind";
import { filterItems, searchItems } from "@/lib/domain/search-match";

describe("birthdays of the coming week (12 Dec 2026)", () => {
  it("a birthday on 10 Dec shows from 4 Dec to 10 Dec", () => {
    expect(nextBirthday("1990-12-10", "2026-12-03").inDays).toBe(7);
    expect(nextBirthday("1990-12-10", "2026-12-04").inDays).toBe(BIRTHDAY_NOTICE_DAYS);
    expect(nextBirthday("1990-12-10", "2026-12-10")).toEqual({ date: "2026-12-10", inDays: 0 });
    expect(nextBirthday("1990-12-10", "2026-12-11").inDays).toBeGreaterThan(300);
  });
  it("crosses the year end and keeps 29 February on 28 February", () => {
    expect(nextBirthday("1995-01-02", "2026-12-28")).toEqual({ date: "2027-01-02", inDays: 5 });
    expect(birthdayInYear("2000-02-29", 2027)).toBe("2027-02-28");
    expect(birthdayInYear("2000-02-29", 2028)).toBe("2028-02-29");
  });
  it("words", () => {
    expect([0, 1, 4].map(birthdayWhen)).toEqual(["Today", "Tomorrow", "In 4 days"]);
  });
});

describe("compliances reach the to-do list without a first task date", () => {
  const monthly: Schedule = { kind: "monthly", day: 20 };
  it("periodic rules are automatic; AGM, event, optional and once-in-N-years rules wait for a date", () => {
    expect(automaticWithoutDate(monthly, false)).toBe(true);
    expect(automaticWithoutDate(monthly, true)).toBe(false);
    expect(automaticWithoutDate({ kind: "agm", days: 30 }, false)).toBe(false);
    expect(automaticWithoutDate({ kind: "annual", month: 6, day: 30, yearOffset: 0, everyYears: 3 }, false)).toBe(false);
  });
  it("without a date the periods are scheduled only when automatic", () => {
    const from = fromIso("2026-12-01");
    const to = fromIso("2027-01-31");
    const off = planOccurrences({ schedule: monthly, startDate: null, leadDays: 9, internalDays: 2 }, from, to);
    const on = planOccurrences({ schedule: monthly, startDate: null, leadDays: 9, internalDays: 2, automatic: true }, from, to);
    expect(off.every((o) => !o.scheduled)).toBe(true);
    expect(on.every((o) => o.scheduled)).toBe(true);
    expect(on.map((o) => iso(o.due))).toEqual(["2026-12-20", "2027-01-20"]);
  });
  it("a task created late is not overdue at once", () => {
    const today = fromIso("2026-12-12");
    expect(iso(lateInternalDue({ due: fromIso("2026-12-15"), internalDue: fromIso("2026-12-12") }, today))).toBe("2026-12-14");
    expect(iso(lateInternalDue({ due: fromIso("2026-12-13"), internalDue: fromIso("2026-12-11") }, today))).toBe("2026-12-13");
    expect(iso(lateInternalDue({ due: fromIso("2026-12-20"), internalDue: fromIso("2026-12-18") }, today))).toBe("2026-12-18");
  });
});

describe("notifications: Exception reports tab", () => {
  it("plan, EOD and location exceptions go to their own tab", () => {
    for (const type of ["daily_plan.missing", "daily_plan.eod_missing_team", "daily_plan.eod_late", "daily_plan.approval_pending", "attendance.out_of_range", "exception.digest"]) {
      expect(notificationTab({ type, title: "x" })).toBe("exceptions");
    }
    expect(notificationTab({ type: "attendance.auto_absent", title: "x" })).toBe("observations");
    expect(notificationTab({ type: "task.assigned", title: "x" })).toBe("notifications");
  });
});

describe("search suggestions", () => {
  const people = ["Kushal Sharma", "Saurabh Kumar", "Sanjay Rawat", "Priya Kushwaha"];
  it("matches part of a name, the full name in any order, and a near spelling", () => {
    expect(searchItems(people, "kush", (p) => p)).toEqual(expect.arrayContaining(["Kushal Sharma", "Priya Kushwaha"]));
    expect(searchItems(people, "kumar saurabh", (p) => p)[0]).toBe("Saurabh Kumar");
    expect(searchItems(people, "saurab", (p) => p)[0]).toBe("Saurabh Kumar");
    expect(searchItems(people, "sanjey", (p) => p)[0]).toBe("Sanjay Rawat");
  });
  it("a tick list keeps only exact matches when there are some", () => {
    expect(filterItems(people, "sanjay", (p) => p)).toEqual(["Sanjay Rawat"]);
  });
});
