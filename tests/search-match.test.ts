import { describe, expect, it } from "vitest";
import { editDistance, filterItems, highlightParts, matchesText, searchItems } from "@/lib/domain/search-match";

const PEOPLE = ["Nisha Kushwaha", "Manas Soni", "Mansi Singh", "Sonu Kumar Das", "Saurabh Kumar", "Sanjay Kumar"];
const find = (q: string) => searchItems(PEOPLE, q, (x) => x);

describe("search boxes: matching while typing", () => {
  it("finds a part of any word, from the first letters", () => {
    expect(find("kus")).toEqual(["Nisha Kushwaha"]);
    expect(find("waha")).toEqual(["Nisha Kushwaha"]);
    expect(find("so").sort()).toEqual(["Manas Soni", "Sonu Kumar Das"]);
  });
  it("finds a full name, in any word order, with extra spaces", () => {
    expect(find("nisha kushwaha")).toEqual(["Nisha Kushwaha"]);
    expect(find("  kushwaha   nisha ")).toEqual(["Nisha Kushwaha"]);
    expect(find("sau kum")).toEqual(["Saurabh Kumar"]);
  });
  it("forgives a small spelling mistake", () => {
    expect(find("kushwha")).toContain("Nisha Kushwaha");
    expect(find("suarabh")).toContain("Saurabh Kumar");
    expect(matchesText("Alpha Traders", "tradres")).toBe(true);
  });
  it("ignores dots, spaces and case in firm names", () => {
    expect(matchesText("S S DIMRI & ASSOCIATES", "ssdimri")).toBe(true);
    expect(matchesText("A.K. Enterprises", "ak enter")).toBe(true);
  });
  it("does not match something else", () => {
    expect(find("zebra")).toEqual([]);
    expect(find("manas kumar")).toEqual([]);
    expect(matchesText("CL-0012 Alpha", "0013")).toBe(false);
  });
  it("a filtered list shows look-alikes only when nothing matches as typed", () => {
    expect(filterItems(["Sonia", "Sonja"], "sonia", (x) => x)).toEqual(["Sonia"]);
    expect(filterItems(["Sonia", "Sonja"], "sonka", (x) => x)).toEqual(["Sonia", "Sonja"]);
  });
  it("an empty search shows everything", () => expect(find(" ")).toEqual(PEOPLE));
  it("counts a swapped pair of letters as one mistake", () => expect(editDistance("traders", "tradres", 2)).toBe(1));
  it("marks the typed part", () => expect(highlightParts("Nisha Kushwaha", "kush").filter((p) => p.hit).map((p) => p.text)).toEqual(["Kush"]));
});
