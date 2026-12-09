// Which government portal login a compliance needs (9 Dec 2026, client request: "when someone asks
// about a client's compliance, show that client's ID and password too"). The ERP keeps four portal
// logins per client (Clients → client → Details): GST, Income Tax, TRACES and E-way bill.
// Pure — shared by the assistant tool and the unit tests.

export const PORTAL_LABELS = { gst: "GST", incomeTax: "Income Tax", traces: "TRACES", ewayBill: "E-way bill" } as const;
export type PortalKey = keyof typeof PORTAL_LABELS;
export const ALL_PORTALS = Object.keys(PORTAL_LABELS) as PortalKey[];

/** Departments of the compliance list (compliance_items.department) → the logins used to file them. */
const BY_DEPARTMENT: Record<string, PortalKey[]> = {
  GST: ["gst"],
  "Income Tax": ["incomeTax"],
  // TDS / TCS: statements, Form 16 / 16A and defaults on TRACES; challans and filing on the Income Tax portal.
  TDS: ["traces", "incomeTax"],
};
/** Compliance codes that use another login than their department's. E-invoice (IRP) uses the e-way bill login. */
const BY_CODE: Record<string, PortalKey[]> = { EWB: ["ewayBill"], EINV: ["ewayBill"] };

export type ComplianceRef = { code: string | null; name: string; department: string };
export type PortalMatch = {
  /** Logins to show, most relevant first. Empty = this compliance has no login kept in the ERP. */
  portals: PortalKey[];
  /** What the words were understood as, e.g. "GSTR-3B (monthly)" or "Income Tax". */
  understood: string | null;
  /** The compliance matched in the firm's list, if any. */
  compliance: ComplianceRef | null;
  /** Department with no portal login kept (ROC / MCA, EPF, ESI, MSME …). */
  noLoginKept?: string;
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, " ").trim();

/** Plain words → portal, for when no compliance of the list is named (checked in this order). */
const KEYWORDS: { re: RegExp; portals: PortalKey[]; understood: string; noLogin?: boolean }[] = [
  { re: /\b(e ?way|ewb|eway ?bill|e ?invoice|einvoice|irn|irp)\b/, portals: ["ewayBill"], understood: "E-way bill / e-invoice" },
  { re: /\b(traces|form ?16a?|form ?13[01]|24q|26q|27q|27eq|26qb|tds|tcs|tan)\b/, portals: ["traces", "incomeTax"], understood: "TDS / TCS" },
  { re: /\b(gst|gstr ?\d*[a-z]?|gstin|cmp ?0?8|pmt ?0?6|iff|itc ?0?4|lut|rfd|gst ?(refund|appeal|amendment|registration))\b/, portals: ["gst"], understood: "GST" },
  { re: /\b(income ?tax|incometax|itr ?[0-9u]*|it ?return|advance ?tax|tax ?audit|3c[abd]|26as|ais|tis|e ?filing|efiling|pan|aaykar)\b/, portals: ["incomeTax"], understood: "Income Tax" },
  { re: /\b(roc|mca|mgt ?7a?|aoc ?4|dir ?3|kyc|dpt ?3|adt ?1|llp|inc ?20a|agm|board meeting)\b/, portals: [], understood: "ROC / MCA", noLogin: true },
  { re: /\b(epf|pf|ecr|uan|provident)\b/, portals: [], understood: "EPF", noLogin: true },
  { re: /\b(esi|esic)\b/, portals: [], understood: "ESI", noLogin: true },
  { re: /\b(msme|udyam)\b/, portals: [], understood: "MSME", noLogin: true },
  { re: /\b(dsc|iec|dgft)\b/, portals: [], understood: "DSC / IEC", noLogin: true },
];

function portalsOf(c: ComplianceRef): PortalKey[] {
  return (c.code && BY_CODE[c.code.toUpperCase()]) || BY_DEPARTMENT[c.department] || [];
}

/** Every run of 1–3 neighbouring words, joined ("gstr", "3b", "gstr3b") — codes match only whole runs. */
function tokenRuns(text: string): Set<string> {
  const t = words(text).split(" ").filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i < t.length; i++) for (let n = 1; n <= 3 && i + n <= t.length; n++) out.add(t.slice(i, i + n).join(""));
  return out;
}

/**
 * The compliance of the firm's list that the user's words name: by code as whole words ("GSTR3B",
 * "gstr-3b", "TAR"), else by the start of its name ("tax audit report", "advance tax"). Longest match
 * wins, so "GSTR-9C" beats "GSTR-9".
 */
export function matchCompliance(text: string, list: ComplianceRef[]): ComplianceRef | null {
  const t = norm(text);
  if (!t) return null;
  const runs = tokenRuns(text);
  let best: { c: ComplianceRef; len: number } | null = null;
  const take = (c: ComplianceRef, len: number) => { if (!best || len > best.len) best = { c, len }; };
  for (const c of list) {
    const code = c.code ? norm(c.code) : "";
    if (code.length >= 3 && runs.has(code)) take(c, code.length);
    const name = norm(c.name.replace(/\(.*?\)/g, "").split(/[–—/]/)[0] ?? "");
    if (name.length >= 5 && t.includes(name)) take(c, name.length);
  }
  return (best as { c: ComplianceRef } | null)?.c ?? null;
}

/**
 * Which logins to show for the user's words (a compliance, a department or a portal). No words, or
 * words naming none of them ("all logins") → every portal.
 */
export function portalsFor(text: string | null | undefined, list: ComplianceRef[] = []): PortalMatch {
  const raw = (text ?? "").trim();
  if (!raw) return { portals: [...ALL_PORTALS], understood: null, compliance: null };
  // A portal named outright wins over a compliance code inside the words ("TRACES login for 24Q").
  const w = words(raw);
  if (/\btraces\b/.test(w)) return { portals: ["traces"], understood: "TRACES", compliance: null };
  const c = matchCompliance(raw, list);
  if (c) {
    const portals = portalsOf(c);
    return { portals, understood: c.name, compliance: c, ...(portals.length ? {} : { noLoginKept: c.department }) };
  }
  const k = KEYWORDS.find((x) => x.re.test(w));
  if (k) return { portals: k.portals, understood: k.understood, compliance: null, ...(k.noLogin ? { noLoginKept: k.understood } : {}) };
  return { portals: [...ALL_PORTALS], understood: null, compliance: null };
}
