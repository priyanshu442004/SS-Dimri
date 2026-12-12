// 7 Dec 2026: careers rights per person, client & team access rules, AI resume profile, multi-select filters.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/auth", () => ({ auth: {} }));
import { can, REVOCABLE_RIGHTS } from "@/lib/permissions";
import { hiddenFor, parseScope, ruleApplies } from "@/lib/domain/access-restrictions";
import { appendList, listParam, queryRecord } from "@/lib/list-params";
import { asProfile, experienceLine, findLinkedIn, linkedInHref, profileCells, PROFILE_HEADERS, topEducation } from "@/lib/careers/profile-shape";
import { parseClientFilters, clientFiltersQuery, clientListWhere } from "@/lib/services/client-list";
import { allocationWhere, filtersQuery, isCurrentStatus, parseAllocationFilters } from "@/lib/services/allocation-views";
import { parseReportFilters, reportQuery } from "@/lib/services/allocation-report";
import { titleWords } from "@/app/app/nav";
import type { AppContext } from "@/lib/session";

const A = "0190f3a4-0000-7000-8000-00000000000a";
const B = "0190f3a4-0000-7000-8000-00000000000b";
const C = "0190f3a4-0000-7000-8000-00000000000c";

describe("careers rights", () => {
  it("everyone may upload by default; an administrator can switch it off for one person", () => {
    expect(can({ role: "STAFF" }, "careers.upload")).toBe(true);
    expect(can({ role: "STAFF", revokedCapabilities: ["careers.upload"] }, "careers.upload")).toBe(false);
    expect(can({ role: "MANAGER", revokedCapabilities: ["careers.upload"] }, "careers.upload")).toBe(false);
  });
  it("owners and administrators cannot lose the upload right", () => {
    expect(can({ role: "ADMIN", revokedCapabilities: ["careers.upload"] }, "careers.upload")).toBe(true);
    expect(can({ role: "OWNER", revokedCapabilities: ["careers.upload"] }, "careers.upload")).toBe(true);
  });
  it("only rights listed as revocable can be switched off", () => {
    expect(REVOCABLE_RIGHTS).toEqual(["careers.upload"]);
    expect(can({ role: "STAFF", revokedCapabilities: ["careers.use"] }, "careers.use")).toBe(true);
  });
  it("downloading data is for administrators, or given by name", () => {
    expect(can({ role: "ADMIN" }, "careers.export")).toBe(true);
    expect(can({ role: "STAFF" }, "careers.export")).toBe(false);
    expect(can({ role: "STAFF", grantedCapabilities: ["careers.export"] }, "careers.export")).toBe(true);
    expect(can({ role: "CLIENT", grantedCapabilities: ["careers.export"] }, "careers.export")).toBe(false);
  });
});

describe("access restrictions", () => {
  const viewer = { role: "STAFF", departmentId: "d1", membershipId: "m1", employeeId: A };
  it("a rule applies by role, team or person", () => {
    expect(ruleApplies({ scopeKind: "ROLE", scopeKey: "STAFF" }, viewer)).toBe(true);
    expect(ruleApplies({ scopeKind: "ROLE", scopeKey: "SENIOR" }, viewer)).toBe(false);
    expect(ruleApplies({ scopeKind: "DEPARTMENT", scopeKey: "d1" }, viewer)).toBe(true);
    expect(ruleApplies({ scopeKind: "DEPARTMENT", scopeKey: "d1" }, { ...viewer, departmentId: null })).toBe(false);
    expect(ruleApplies({ scopeKind: "MEMBER", scopeKey: "m1" }, viewer)).toBe(true);
  });
  it("unites every rule that fits and never hides the person from themselves", () => {
    const rules = [
      { scopeKind: "ROLE", scopeKey: "STAFF", hiddenEmployeeIds: [A, B], hiddenClientIds: ["c1"] },
      { scopeKind: "DEPARTMENT", scopeKey: "d1", hiddenEmployeeIds: [C], hiddenClientIds: ["c2"] },
      { scopeKind: "MEMBER", scopeKey: "other", hiddenEmployeeIds: [C], hiddenClientIds: ["c3"] },
    ];
    const h = hiddenFor(rules, viewer);
    expect(h.employeeIds.sort()).toEqual([B, C].sort());
    expect(h.clientIds.sort()).toEqual(["c1", "c2"]);
  });
  it("owners and administrators are never limited", () => {
    const rules = [{ scopeKind: "ROLE", scopeKey: "ADMIN", hiddenEmployeeIds: [B], hiddenClientIds: ["c1"] }];
    expect(hiddenFor(rules, { ...viewer, role: "ADMIN" })).toEqual({ employeeIds: [], clientIds: [] });
    expect(hiddenFor(rules, { ...viewer, role: "OWNER" })).toEqual({ employeeIds: [], clientIds: [] });
  });
  it("accepts only real scopes from the form", () => {
    expect(parseScope("ROLE", "STAFF")).toEqual({ kind: "ROLE", key: "STAFF" });
    expect(parseScope("ROLE", "ADMIN")).toBeNull();
    expect(parseScope("DEPARTMENT", A)).toEqual({ kind: "DEPARTMENT", key: A });
    expect(parseScope("MEMBER", "x'; drop")).toBeNull();
    expect(parseScope("OTHER", A)).toBeNull();
  });
});

describe("multi-value filters", () => {
  it("reads repeated and comma-separated values, valid ones only", () => {
    expect(listParam([A, B, A, "bad"], (s) => s.length === 36)).toEqual([A, B]);
    expect(listParam(`${A},${B}`)).toEqual([A, B]);
    expect(listParam(undefined)).toEqual([]);
  });
  it("keeps repeated keys from a URL", () => {
    expect(queryRecord(`https://x.test/a?dept=GST&dept=Audit&q=1`)).toEqual({ dept: ["GST", "Audit"], q: "1" });
    const p = new URLSearchParams();
    appendList(p, "team", [A, "none"]);
    expect(p.getAll("team")).toEqual([A, "none"]);
  });
  it("clients: several departments, services, teams; round-trips through the query", () => {
    const f = parseClientFilters({ dept: ["GST", "Audit"], service: [A, "junk"], team: ["none", B], gst: ["REGULAR", "none", "BAD"] });
    expect(f.department).toEqual(["GST", "Audit"]);
    expect(f.service).toEqual([A]);
    expect(f.team).toEqual(["none", B]);
    expect(f.gstType).toEqual(["REGULAR", "none"]);
    const back = parseClientFilters(queryRecord(`https://x.test/${clientFiltersQuery(f)}`));
    expect(back).toEqual(f);
  });
  it("clients: hidden clients are left out of the list", async () => {
    const ctx = { organization: { id: "org" }, role: "OWNER", grantedCapabilities: [], hiddenClientIds: [C], user: { id: "u" }, employee: null } as unknown as AppContext;
    const where = await clientListWhere(ctx, parseClientFilters({}));
    expect(JSON.stringify(where)).toContain(C);
  });
  it("allocations: several clients and people; status defaults to current, none ticked = all", async () => {
    const f = parseAllocationFilters({ client: [A, B], person: C, freq: ["WEEKLY", "nope"] });
    expect(f.client).toEqual([A, B]);
    expect(f.person).toEqual([C]);
    expect(isCurrentStatus(f.status)).toBe(true);
    expect(parseAllocationFilters({ status: "all" }).status).toEqual([]);
    expect(parseAllocationFilters({ status: "current" }).status).toEqual(["ACTIVE", "PLANNED"]);
    expect(parseAllocationFilters({ status: ["ENDED", "ACTIVE"] }).status).toEqual(["ENDED", "ACTIVE"]);
    const w = await allocationWhere("org", parseAllocationFilters({ status: "all" }));
    expect(w.status).toEqual({ not: "CANCELLED" });
    const again = parseAllocationFilters(queryRecord(`https://x.test/${filtersQuery({ ...f, status: [] })}`));
    expect(again.client).toEqual([A, B]);
    expect(again.status).toEqual([]);
  });
  it("allocation report: active clients by default, any status when none ticked", () => {
    expect(parseReportFilters({}).status).toEqual(["ACTIVE"]);
    expect(parseReportFilters({ status: "all" }).status).toEqual([]);
    expect(parseReportFilters({ allocated: ["yes", "no"] }).allocated).toEqual([]);
    const f = parseReportFilters({ status: ["ACTIVE", "ON_HOLD"], member: [A, B] });
    expect(parseReportFilters(queryRecord(`https://x.test/${reportQuery(f)}`))).toEqual(f);
  });
});

describe("AI resume profile", () => {
  it("finds the LinkedIn profile in links or text", () => {
    expect(findLinkedIn("Contact: linkedin.com/in/rahul-kumar-12, Delhi")).toBe("https://www.linkedin.com/in/rahul-kumar-12");
    expect(findLinkedIn("", ["http://in.linkedin.com/in/asha.s/"])).toBe("https://in.linkedin.com/in/asha.s");
    expect(findLinkedIn("no profile here")).toBeNull();
  });
  it("links only to linkedin.com", () => {
    expect(linkedInHref("www.linkedin.com/in/x")).toBe("https://www.linkedin.com/in/x");
    expect(linkedInHref("https://evil.example/linkedin.com/in/x")).toBeNull();
    expect(linkedInHref("javascript:alert(1)")).toBeNull();
  });
  it("reads a stored profile and builds the columns", () => {
    const p = asProfile({
      summary: "B.Com graduate with 3 years in GST", education: [{ degree: "B.Com", institute: "DU", year: "2021" }], skills: ["GST", "Tally"],
      totalExperience: "3 yrs", experience: [{ role: "Accountant", company: "ABC & Co", period: "2022 – Present" }], projects: [], certificates: ["NISM"], location: "Delhi", linkedin: null,
    })!;
    expect(topEducation(p)).toBe("B.Com · DU · 2021");
    expect(experienceLine(p)).toBe("3 yrs · Accountant, ABC & Co");
    const cells = profileCells(p);
    expect(cells).toHaveLength(PROFILE_HEADERS.length);
    expect(cells[2]).toBe("GST, Tally");
    expect(asProfile(null)).toBeNull();
    expect(asProfile({ skills: "not a list" })).toBeNull();
    expect(profileCells(null).every((c) => c === "")).toBe(true);
  });
});

describe("sidebar", () => {
  it("the new page is in title case", () => {
    expect(titleWords("Client & team access")).toBe("Client & Team Access");
  });
});
