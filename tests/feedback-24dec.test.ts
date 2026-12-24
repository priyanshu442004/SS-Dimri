import { describe, expect, it } from "vitest";
import { monthDays, monthName, periodsText } from "@/lib/domain/trackers";

// Client video, 24 Dec 2026: December in the tracker shows what is due in December, nothing else.
describe("tracker month", () => {
  const inMonth = (iso: string, month: string) => { const d = new Date(`${iso}T00:00:00Z`), r = monthDays(month); return d >= r.gte && d < r.lt; };
  it("holds the whole month and only that month", () => {
    expect(inMonth("2026-12-01", "2026-12")).toBe(true);
    expect(inMonth("2026-12-31", "2026-12")).toBe(true);
    expect(inMonth("2026-11-20", "2026-12")).toBe(false);
    expect(inMonth("2027-01-01", "2026-12")).toBe(false);
  });
  it("names the month and the periods shown", () => {
    expect(monthName("2026-12")).toBe("December 2026");
    expect(periodsText(["Nov-2026", null, "Nov-2026"])).toBe("Nov-2026");
    expect(periodsText(["a", "b", "c", "d", "e"])).toBe("a, b, c and 2 more");
  });
});
