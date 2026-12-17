import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // Dummy settings so the server modules load; nothing here talks to a database.
  Object.assign(process.env, {
    DATABASE_URL: "postgres://u:p@localhost:5432/x", BETTER_AUTH_SECRET: "x".repeat(40), BETTER_AUTH_URL: "http://localhost:3000",
    DATA_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"), AWS_ACCESS_KEY_ID: "x", AWS_SECRET_ACCESS_KEY: "x", AWS_REGION: "x", AWS_BUCKET_NAME: "x",
  });
});
vi.mock("@/lib/db", () => ({ prisma: {} }));
import { youify } from "@/lib/perf/report2";
import { focusAreas, insightOf, sectionStatus } from "@/lib/perf/view1";
import type { Kpi, Status } from "@/lib/perf/types";

const kpi = (key: string, value: string, status: Status, sub = ""): Kpi => ({ key, label: key, value, sub, status, delta: null });

describe("AI report speaks to the admin as you (17 Dec 2026)", () => {
  it("rewrites Admin in sentences and owners", () => {
    expect(youify("However, 19% are missing, so Admin should check the records before drawing conclusions.")).toBe("However, 19% are missing, so you should check the records before drawing conclusions.");
    expect(youify("Admin should first clear the 258 pending approvals.")).toBe("You should first clear the 258 pending approvals.");
    expect(youify("Admin")).toBe("You");
    expect(youify("Team leads with Admin")).toBe("Team leads with you");
    expect(youify("The admin has 3 approvals; the Admin's list is long.")).toBe("You have 3 approvals; your list is long.");
    expect(youify("Admin team")).toBe("Your team");
    expect(youify("Administrative work is fine.")).toBe("Administrative work is fine.");
  });
});

describe("View 1 rules", () => {
  it("section status", () => {
    expect(sectionStatus([kpi("a", "1", "GOOD"), kpi("b", "1", "TREND")])).toBe("GOOD");
    expect(sectionStatus([kpi("a", "1", "WATCH"), kpi("b", "1", "BAD"), kpi("c", "1", "GOOD")])).toBe("WATCH");
    expect(sectionStatus([kpi("a", "1", "BAD"), kpi("b", "1", "BAD"), kpi("c", "1", "BAD"), kpi("d", "1", "WATCH")])).toBe("BAD");
    expect(sectionStatus([kpi("a", "1", "TREND")])).toBe("TREND");
  });

  it("focus areas: BAD first, at most 5, owner You instead of Admin", () => {
    const rows = focusAreas({
      approvals: kpi("approvals", "12", "TREND"), oldestappr: kpi("oldestappr", "9 days", "BAD"),
      overdue: kpi("overdue", "23", "BAD"), overduerate: kpi("overduerate", "21%", "BAD"),
      unallocated: kpi("unallocated", "6", "BAD"), missingrate: kpi("missingrate", "14%", "BAD", "2 of 14"),
      late: kpi("late", "3", "WATCH", "staff"), util: kpi("util", "68%", "WATCH"), over: kpi("over", "0", "GOOD"),
      under: { ...kpi("under", "4", "BAD", "of 14 staff"), detail: { title: "", columns: [], rows: [["Neha Rawat", 1, 1, "40%"], ["Sunita Negi", 1, 1, "50%"]] } },
    });
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ area: "Pending approvals stuck", owner: "You", status: "BAD" });
    expect(rows.map((r) => r.area)).toEqual(["Pending approvals stuck", "Overdue tasks", "Unallocated tasks", "Missing timesheets", "Low use of capacity"]);
    expect(rows[2].action).toContain("Neha, Sunita");
    expect(rows.some((r) => r.owner === "Admin")).toBe(false);
  });

  it("insight lines use the figures", () => {
    expect(insightOf(1, { util: kpi("util", "68%", "WATCH"), under: kpi("under", "4", "BAD", "of 14 staff"), over: kpi("over", "1", "WATCH", "of 14 staff") }, "WATCH", "Yesterday"))
      .toBe("Capacity needs a look: staff used 68% of available hours; 4 of 14 staff are under 60% and 1 above 100%.");
    expect(insightOf(2, { ontime: kpi("ontime", "72%", "WATCH"), overdue: { ...kpi("overdue", "23", "BAD"), delta: { text: "3", dir: "up", good: false, prev: "Yesterday (20)" } } }, "WATCH", "Yesterday"))
      .toBe("Output is slipping: on-time completion is 72% and 23 tasks are overdue (up 3 vs Yesterday).");
  });
});
