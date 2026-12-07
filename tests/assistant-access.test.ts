import { describe, expect, it } from "vitest";
import { can, type Member } from "@/lib/permissions";
import { navFor } from "@/app/app/nav";

// 7 Dec 2026: the AI assistant chat is for firm owners, administrators and the demo login only.
const m = (role: Member["role"], email = "someone@firm.in", grantedCapabilities: string[] = []): Member => ({ role, user: { email }, grantedCapabilities });

describe("AI assistant access", () => {
  it("is open to owners, administrators and demo@gmail.com", () => {
    expect(can(m("OWNER"), "assistant.chat")).toBe(true);
    expect(can(m("ADMIN"), "assistant.chat")).toBe(true);
    expect(can(m("ADMIN", "demo@gmail.com"), "assistant.chat")).toBe(true);
    expect(can(m("STAFF", "Demo@Gmail.com"), "assistant.chat")).toBe(true);
  });
  it("is closed to everyone else, even with granted rights", () => {
    for (const role of ["MANAGER", "SENIOR", "STAFF"] as const) {
      expect(can(m(role), "assistant.chat")).toBe(false);
      expect(can(m(role, "x@firm.in", ["assistant.chat", "assistant.use"]), "assistant.chat")).toBe(false);
    }
    expect(can(m("CLIENT", "demo@gmail.com"), "assistant.chat")).toBe(false);
  });
  it("AI reporting stays with the demo login only", () => {
    expect(can(m("ADMIN"), "assistant.use")).toBe(false);
    expect(can(m("ADMIN", "demo@gmail.com"), "assistant.use")).toBe(true);
  });
});

describe("AI assistant in the sidebar", () => {
  const has = (member: Member) => navFor(member, false, true).some((i) => i.href === "/app/assistant");
  it("shows only for owners, administrators and the demo login", () => {
    expect(has(m("ADMIN"))).toBe(true);
    expect(has(m("OWNER"))).toBe(true);
    expect(has(m("MANAGER"))).toBe(false);
    expect(has(m("SENIOR"))).toBe(false);
    expect(has(m("STAFF"))).toBe(false);
  });
});
