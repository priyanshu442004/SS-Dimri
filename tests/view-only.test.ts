import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { can, CAPABILITIES, VIEW_ONLY_DENIED, type Capability } from "@/lib/permissions";

const admin = { role: "ADMIN" as const };
const viewer = { role: "ADMIN" as const, viewOnly: true };

describe("view-only administrator (21 Dec 2026)", () => {
  it("sees every administrator page but has no adding, deleting or password rights", () => {
    for (const c of ["org.manage", "clients.view_all", "employees.view", "employees.manage", "payroll.manage", "timesheet.view_all", "assistant.chat", "audit.view"] as Capability[]) expect(can(viewer, c)).toBe(true);
    for (const c of VIEW_ONLY_DENIED) { expect(can(admin, c)).toBe(true); expect(can(viewer, c)).toBe(false); }
    for (const c of Object.keys(CAPABILITIES).filter((k) => k.endsWith(".delete"))) expect(VIEW_ONLY_DENIED).toContain(c);
  });

  it("only the listed calls are open to it as reading", () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== "generated") walk(p); } else if (/\.tsx?$/.test(f)) files.push(p); } };
    walk("src");
    const open = files.filter((f) => /actionContext\([^)]*read: true/.test(readFileSync(f, "utf8"))).map((f) => f.replaceAll("\\", "/")).sort();
    expect(open).toEqual([
      "src/app/api/ai-report/[id]/pdf/route.ts", "src/app/api/ai-report/latest/route.ts", "src/app/api/assistant/chat/route.ts", "src/app/api/assistant/files/[id]/route.ts",
      "src/app/api/dashboard/summary/route.ts", "src/app/app/assistant/actions.ts", "src/app/app/notifications/page.tsx",
    ].sort());
  });
});
