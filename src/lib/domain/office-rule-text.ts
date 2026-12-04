// The Office rules as text (4 Dec 2026): pieces of a rule, and the text an administrator types for one.

/** A piece of a rule: plain text, bold text, or a link inside the ERP. */
export type Seg = string | { b: string } | { link: string; text: string };

export const isCustomKey = (key: string) => key.startsWith("custom-");

/** One rule as typed by an administrator: plain text, with **bold** parts. */
export function parseRuleLine(line: string): Seg[] {
  const out: Seg[] = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m.index > last) out.push(line.slice(last, m.index));
    out.push({ b: m[1] });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out.length ? out : [line];
}

/** A rule back as editable text (links keep their words; bold becomes **bold**). */
export function ruleLineText(points: Seg[]): string {
  return points.map((x) => (typeof x === "string" ? x : "b" in x ? `**${x.b}**` : x.text)).join("").replace(/\s+/g, " ").trim();
}

/** A section's heading as numbered on the page and in the PDF (the declaration takes the next number). */
export const sectionHeading = (i: number, title: string) => `${i + 1}. ${title}`;

/** One rule per line; blank lines dropped, and a leading "-", "•" or "1." taken off. */
export function splitRuleLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-•*]|\d+[.)])\s+/, "").trim()).filter(Boolean);
}
