import { describe, expect, it } from "vitest";
import { readRupees, REFERRER_PHONE, salaryText } from "@/lib/domain/job-openings";
import { resumeAckEmail } from "@/lib/careers/mail";

// Careers open positions (client feedback 1 Dec 2026): the pure parts.

describe("expected salary of an open position", () => {
  it("shows a range, one end, or Not specified", () => {
    expect(salaryText(25000, 35000, "MONTH")).toBe("₹25,000 – ₹35,000 a month");
    expect(salaryText(350000, 450000, "YEAR")).toBe("₹3,50,000 – ₹4,50,000 a year");
    expect(salaryText(20000, null, "MONTH")).toBe("From ₹20,000 a month");
    expect(salaryText(null, 450000, "YEAR")).toBe("Up to ₹4,50,000 a year");
    expect(salaryText(30000, 30000, "MONTH")).toBe("₹30,000 a month");
    expect(salaryText(null, null, "MONTH")).toBe("Not specified");
    expect(salaryText(null, undefined, null)).toBe("Not specified");
  });
  it("reads amounts as people type them", () => {
    expect(readRupees("25,000")).toBe(25000);
    expect(readRupees("₹ 35000/-")).toBe(35000);
    expect(readRupees("3.5 lakh")).toBe(350000);
    expect(readRupees("4.5L")).toBe(450000);
    expect(readRupees("35k")).toBe(35000);
    expect(readRupees("Rs. 18,500")).toBe(18500);
    expect(readRupees("")).toBeNull();
    expect(readRupees(undefined)).toBeNull();
    expect(readRupees("negotiable")).toBeNaN();
  });
});

describe("contact of the person who shared a resume", () => {
  it("takes an Indian mobile or an international number", () => {
    for (const ok of ["9876543210", "+919876543210", "+447911123456"]) expect(REFERRER_PHONE.test(ok)).toBe(true);
    for (const bad of ["", "12345", "5876543210", "98765432101", "+91987654321", "abc"]) expect(REFERRER_PHONE.test(bad)).toBe(false);
  });
});

describe("the candidate's email names the position", () => {
  it("says which position, and keeps the client's wording otherwise", () => {
    const withPos = resumeAckEmail({ name: "Asha", firm: "S S Dimri & Associates", ref: "CV-ABC234", position: "GST Executive" });
    expect(withPos.text).toContain("Thank you for sharing your resume with us for the position of GST Executive.");
    expect(withPos.html).toContain("for the position of GST Executive.");
    expect(withPos.subject).toBe("Thank you for sharing your resume – S S Dimri & Associates [Ref CV-ABC234]");
    const general = resumeAckEmail({ name: "Asha", firm: "S S Dimri & Associates", ref: "CV-ABC234" });
    expect(general.text).toContain("Thank you for sharing your resume with us.\n");
    expect(general.text).not.toContain("position of");
    expect(resumeAckEmail({ name: "A", firm: "F", ref: "CV-X", position: "<b>x</b>" }).html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});
