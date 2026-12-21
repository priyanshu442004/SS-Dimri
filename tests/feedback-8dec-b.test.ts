import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { checkFence, distanceM, distanceText, outsideMessage, parseCoordinates, type Place } from "@/lib/domain/geofence";
import { availableFor, utilisation } from "@/lib/domain/hours-utilisation";
import { grantedFor } from "@/lib/domain/access-restrictions";
import { candidateFieldsFrom, profileSchema } from "@/lib/careers/profile-shape";
import { nameLike, notAName } from "@/lib/careers/email-extract";

// Client feedback 8 Dec 2026 (second round): hours, geofence, access grants, candidate fields.

const naraina: Place = { id: "n", name: "Naraina office", latitude: 28.6297, longitude: 77.1386, radiusM: null };
const rohini: Place = { id: "r", name: "Rohini site", latitude: 28.7383, longitude: 77.0822, radiusM: 300 };

describe("geofence", () => {
  it("measures distance in metres", () => {
    expect(distanceM(naraina, naraina)).toBe(0);
    const d = distanceM(naraina, rohini);
    expect(d).toBeGreaterThan(12_000);
    expect(d).toBeLessThan(14_000);
  });

  it("inside the range is IN, outside is OUT, no places is NONE", () => {
    const near = { latitude: 28.6305, longitude: 77.1386 }; // ~90 m north
    expect(checkFence(near, [naraina], 200)).toMatchObject({ status: "IN", place: { id: "n" } });
    const far = { latitude: 28.6400, longitude: 77.1386 }; // ~1.1 km
    expect(checkFence(far, [naraina], 200)).toMatchObject({ status: "OUT", radiusM: 200 });
    expect(checkFence(far, [], 200)).toEqual({ status: "NONE" });
  });

  it("uses a place's own range, picks the place the mark is inside, and allows at most 100 m of GPS accuracy", () => {
    const nearRohini = { latitude: 28.7405, longitude: 77.0822 }; // ~245 m
    expect(checkFence(nearRohini, [naraina, rohini], 200)).toMatchObject({ status: "IN", place: { id: "r" } });
    const edge = { latitude: 28.6324, longitude: 77.1386 }; // ~300 m from Naraina
    expect(checkFence(edge, [naraina], 200, 50).status).toBe("OUT");
    expect(checkFence(edge, [naraina], 200, 120).status).toBe("IN");
    expect(checkFence(edge, [naraina], 200, 5000).status).toBe("IN"); // capped at 100 m
    expect(checkFence({ latitude: 28.6340, longitude: 77.1386 }, [naraina], 200, 5000).status).toBe("OUT");
  });

  it("reads coordinates from Google Maps links and plain text", () => {
    expect(parseCoordinates("28.6297, 77.1386")).toEqual({ latitude: 28.6297, longitude: 77.1386 });
    expect(parseCoordinates("https://www.google.com/maps/place/X/@28.6297,77.1386,17z/data=!3d28.63!4d77.14")).toEqual({ latitude: 28.63, longitude: 77.14 });
    expect(parseCoordinates("https://maps.google.com/?q=28.7383,77.0822")).toEqual({ latitude: 28.7383, longitude: 77.0822 });
    expect(parseCoordinates("https://www.google.com/maps/@28.7383,77.0822,15z")).toEqual({ latitude: 28.7383, longitude: 77.0822 });
    expect(parseCoordinates("Naraina Industrial Area")).toBeNull();
    expect(parseCoordinates("0, 0")).toBeNull();
    expect(parseCoordinates("95, 77")).toBeNull();
  });

  it("explains a refusal", () => {
    const c = checkFence({ latitude: 28.6400, longitude: 77.1386 }, [naraina], 200);
    if (c.status === "NONE") throw new Error("expected a check");
    expect(outsideMessage("marking in", c)).toMatch(/^You are 1\.\d km from Naraina office; marking in is allowed only within 200 m of it\./);
    expect(outsideMessage("marking in", c, 900)).toMatch(/approximate location/);
    expect(distanceText(45)).toBe("45 m");
    expect(distanceText(null)).toBe("—");
  });
});

describe("available vs utilised hours", () => {
  it("a present day has the full day; a half day half; leave / absent none", () => {
    expect(availableFor("PRESENT", 540)).toBe(540);
    expect(availableFor("HALF_DAY", 540)).toBe(270);
    expect(availableFor("ABSENT", 540)).toBe(0);
    expect(availableFor(null, 540)).toBe(0);
  });

  it("splits utilised, unutilised and over", () => {
    expect(utilisation(540, 390)).toEqual({ available: 540, utilised: 390, remaining: 150, over: 0, percent: 72, travel: 0 });
    expect(utilisation(540, 600)).toEqual({ available: 540, utilised: 600, remaining: 0, over: 60, percent: 111, travel: 0 });
    expect(utilisation(0, 30)).toMatchObject({ remaining: 0, over: 30, percent: 0 });
  });
});

describe("Select manually: ticked staff / clients outside the line are granted", () => {
  const rule = { scopeKind: "MEMBER", scopeKey: "m1", hiddenEmployeeIds: [], hiddenClientIds: [], manualEmployees: true, manualClients: false, shownEmployeeIds: ["e1", "e2"], shownClientIds: ["c1"] };
  it("only the person's own manual lists count, less anything hidden", () => {
    expect(grantedFor([rule], "m1", { employeeIds: ["e2"], clientIds: [] })).toEqual({ employeeIds: ["e1"], clientIds: [] });
    expect(grantedFor([rule], "m2", { employeeIds: [], clientIds: [] })).toEqual({ employeeIds: [], clientIds: [] });
    expect(grantedFor([{ ...rule, scopeKind: "ROLE", scopeKey: "STAFF" }], "m1", { employeeIds: [], clientIds: [] })).toEqual({ employeeIds: [], clientIds: [] });
  });
});

describe("candidate fields (S.No. 166)", () => {
  it("fills address, qualification, experience and company from the resume", () => {
    const p = profileSchema.parse({
      address: "Janakpuri, New Delhi", totalExperienceYears: 4, currentCompany: "ABC & Co.",
      education: [{ degree: "B.Com", institute: "DU", year: "2019" }],
      experience: [{ company: "ABC & Co.", role: "Accountant", period: "2021–now" }, { company: "XYZ", role: "Trainee", period: "2019–2021" }],
    });
    const f = candidateFieldsFrom(p);
    expect(f).toMatchObject({ address: "Janakpuri, New Delhi", qualification: "B.Com, DU, 2019", totalExperience: "4 yrs", currentCompany: "ABC & Co." });
    expect(f.workExperience).toBe("ABC & Co. (2021–now) – Accountant; XYZ (2019–2021) – Trainee");
  });

  it("a skill line is not a name", () => {
    expect(nameLike("Accounting Software")).toBeNull();
    expect(nameLike("Tally Prime")).toBeNull();
    expect(nameLike("Rahul Sharma")).toBe("Rahul Sharma");
    expect(notAName("Accounting Software")).toBe(true);
    expect(notAName("Nihal Rao")).toBe(false);
  });
});
