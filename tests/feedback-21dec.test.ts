import { describe, expect, it } from "vitest";
import { halfDay, lineState, remarkProblem } from "@/lib/domain/midday-review";
import { accepted, decisionProblem, reasonProblem } from "@/lib/domain/task-escalation";
import { autoIndex, byRank, fullOrder, inOrder, moveTo, ranks, type OrderItem } from "@/lib/domain/task-order";
import { dayLegs, travelMinutes, visitState } from "@/lib/domain/travel";
import { utilisation } from "@/lib/domain/hours-utilisation";
import { billHref, billsHref, oldBillsHref } from "@/lib/domain/utility-bills";

// Client feedback of 21 Dec 2026: travel time, P1 / P2 / P3, escalation, post-lunch review, bills inside Trackers.

const at = (hhmm: string) => new Date(`2026-12-21T${hhmm}:00+05:30`);
const visit = (placeName: string, a: string, b: string | null) => ({ placeName, startedAt: at(a), endedAt: b ? at(b) : null });
const trip = (toName: string, a: string, b: string | null, endedBy: string | null = b ? "REACHED" : null, fromName: string | null = null) => ({ fromName, toName, startedAt: at(a), endedAt: b ? at(b) : null, endedBy });

describe("travel between clients", () => {
  it("counts from the check-out until Reached; waiting at the gate is shown apart", () => {
    const legs = dayLegs({ visits: [visit("Alpha", "10:00", "12:00"), visit("Beta", "12:50", "14:00")], travels: [trip("Beta", "12:05", "12:45")] });
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ from: "Alpha", to: "Beta", minutes: 45, waitMinutes: 5, recorded: true });
  });
  it("counts the gap as travel also when Move to was not pressed", () => {
    const legs = dayLegs({ visits: [visit("Alpha", "10:00", "12:00"), visit("Beta", "12:30", null)], travels: [] });
    expect(legs).toMatchObject([{ minutes: 30, recorded: false }]);
  });
  it("coming back to the same client is not travel", () => {
    expect(dayLegs({ visits: [visit("Alpha", "10:00", "12:00"), visit("alpha", "12:30", "13:00")], travels: [] })).toEqual([]);
  });
  it("takes a lunch break on the way off the travel", () => {
    const legs = dayLegs({ visits: [visit("Alpha", "10:00", "13:00"), visit("Beta", "14:30", "16:00")], travels: [], lunch: { out: at("13:15"), in: at("14:00") } });
    expect(travelMinutes(legs)).toBe(45);
  });
  it("a journey going on counts up to now; on a past day it has no length", () => {
    const o = { visits: [visit("Alpha", "10:00", "12:00")], travels: [trip("Beta", "12:00", null)] };
    expect(travelMinutes(dayLegs({ ...o, now: at("12:20") }))).toBe(20);
    expect(travelMinutes(dayLegs(o))).toBe(0);
  });
  it("knows the next step: check in, move, reached, check in", () => {
    expect(visitState([visit("Alpha", "10:00", null)], []).kind).toBe("at");
    expect(visitState([visit("Alpha", "10:00", "12:00")], [trip("Beta", "12:00", null)])).toMatchObject({ kind: "moving", place: "Beta" });
    expect(visitState([visit("Alpha", "10:00", "12:00")], [trip("Beta", "12:00", "12:30")])).toMatchObject({ kind: "reached", place: "Beta" });
    expect(visitState([visit("Alpha", "10:00", "12:00")], [trip("Office", "12:00", "12:30")]).kind).toBe("free");
    expect(visitState([], []).kind).toBe("free");
  });
  it("travel is not unutilised time", () => {
    const u = utilisation(540, 390, 60);
    expect(u.travel).toBe(60);
    expect(u.remaining).toBe(90);
  });
});

const task = (taskId: string, sequence: number | null, o: Partial<OrderItem> = {}): OrderItem => ({ taskId, sequence, isAsap: false, priority: "MEDIUM", dueAt: null, assignedAt: at("10:00"), ...o });
describe("order of work: P1, P2, P3", () => {
  it("is P1 … Pn without holes, however the places are stored", () => {
    expect([...ranks(inOrder([task("c", 9), task("a", 2), task("b", 5)]))]).toEqual([["a", 1], ["b", 2], ["c", 3]]);
  });
  it("older tasks without a place follow by urgency, then due date", () => {
    expect(inOrder([task("low", null, { priority: "LOW" }), task("late", null, { dueAt: at("18:00") }), task("soon", null, { dueAt: at("12:00") }), task("asap", null, { isAsap: true }), task("placed", 1)]).map((t) => t.taskId))
      .toEqual(["placed", "asap", "soon", "late", "low"]);
  });
  it("puts a new task by hand at the chosen place, or by its priority", () => {
    const l = [task("a", 1, { priority: "HIGH" }), task("b", 2), task("n", null, { priority: "HIGH" })];
    const after = (at: number | null) => {
      const places = new Map(moveTo(l, "n", at).map((x) => [x.key, x.place]));
      return fullOrder(l.map((t) => ({ ...t, sequence: places.get(t.taskId) ?? t.sequence }))).map((t) => t.taskId);
    };
    expect(after(1)).toEqual(["n", "a", "b"]);
    expect(after(99)).toEqual(["a", "b", "n"]);
    expect(after(null)).toEqual(["a", "n", "b"]);
    expect(autoIndex([task("a", 1)], { isAsap: true, priority: "LOW" })).toBe(0);
  });
  it("orders the lines of a day, leaving the others as they were", () => {
    const r = new Map([["x", 2], ["y", 1]]);
    expect(byRank(["p", "x", "q", "y"], (l) => r.get(l))).toEqual(["y", "x", "p", "q"]);
  });
});

describe("escalating a task", () => {
  it("needs a reason of 5 characters, not spaces", () => {
    expect(reasonProblem("")).toBeTruthy();
    expect(reasonProblem("  a   b ")).toBeTruthy();
    expect(reasonProblem("leave")).toBeNull();
  });
  it("asks the giver only what the decision needs", () => {
    const o = { raiserId: "me", now: at("12:00"), latestDue: at("20:00") };
    expect(decisionProblem({ decision: "REASSIGNED" }, o)?.field).toBe("employeeId");
    expect(decisionProblem({ decision: "REASSIGNED", employeeId: "me" }, o)?.field).toBe("employeeId");
    expect(decisionProblem({ decision: "HELP_ADDED", employeeId: "x" }, o)).toBeNull();
    expect(decisionProblem({ decision: "MORE_TIME", dueAt: at("11:00") }, o)?.field).toBe("dueAt");
    expect(decisionProblem({ decision: "MORE_TIME", dueAt: at("21:00") }, o)?.message).toMatch(/statutory/);
    expect(decisionProblem({ decision: "KEPT" }, o)?.field).toBe("note");
    expect(decisionProblem({ decision: "CALLED_OFF" }, o)).toBeNull();
    expect(accepted("KEPT")).toBe(false);
    expect(accepted("REASSIGNED")).toBe(true);
  });
});

describe("post-lunch review", () => {
  const line = (status: string | null, o = {}) => ({ status, startedAt: null, workedMinutes: 0, taskStatus: null, ...o });
  it("sorts the first half of the day", () => {
    expect(lineState(line("DONE"))).toBe("done");
    expect(lineState(line(null, { taskStatus: "PENDING_REVIEW" }))).toBe("done");
    expect(lineState(line(null, { workedMinutes: 10 }))).toBe("working");
    expect(lineState(line(null, { taskStatus: "AWAITING_CLIENT" }))).toBe("waiting");
    expect(lineState(line(null))).toBe("open");
    expect(halfDay([line("DONE", { workedMinutes: 30 }), line(null, { startedAt: at("13:00") })], at("13:20"))).toEqual({ done: 1, working: 1, waiting: 0, open: 0, minutes: 50 });
  });
  it("needs words only when something is wrong", () => {
    expect(remarkProblem("ON_TRACK", "")).toBeNull();
    expect(remarkProblem("ATTENTION", "no")).toBeTruthy();
    expect(remarkProblem("ATTENTION", "Finish the GST return")).toBeNull();
  });
});

describe("utility bills live in Trackers", () => {
  it("old addresses lead to the same place", () => {
    expect(billsHref()).toBe("/app/trackers?tab=utility");
    expect(billsHref({ sub: "payments", show: "unverified" })).toBe("/app/trackers?tab=utility&sub=payments&show=unverified");
    expect(oldBillsHref({ tab: "add" })).toBe("/app/trackers?tab=utility&sub=add");
    expect(oldBillsHref({ tab: "nonsense" })).toBe("/app/trackers?tab=utility");
    expect(billHref("1")).toBe("/app/trackers/utility-bills/1");
  });
});
