// Reading fixed-template imports (salary changes, conveyance claims): find the heading row by its
// column names (titles above it are allowed), locate columns by any of their usual names, and read
// numbers ("₹ 1,234.50") and dates (DD-MM-YYYY, 1-Nov-2026, Excel dates). Pure.

import { parseAnyDate } from "./allocation-import";

/** Lower case, punctuation as spaces; "%" reads as "percent" and "₹" / "Rs." as "rs", so "Increment %" and "Increment ₹" stay apart. */
export const norm = (s: string) =>
  s.toLowerCase().replace(/%/g, " percent ").replace(/₹|\brs\b\.?/g, " rs ").replace(/[*().:]/g, " ").replace(/[_/\\-]/g, " ").replace(/\s+/g, " ").trim();

export type ColumnSpec = Record<string, string[]>;

/** Index of the first row that has at least `need` of the columns, or -1. */
export function findHeaderRow(rows: string[][], spec: ColumnSpec, need: number): number {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cols = locate(rows[i], spec);
    if (Object.values(cols).filter((v) => v >= 0).length >= need) return i;
  }
  return -1;
}

/** Column index for each field (-1 when missing). An exact name wins over a name the heading starts with. */
export function locate(header: string[], spec: ColumnSpec): Record<string, number> {
  const h = header.map((x) => norm(x ?? ""));
  const out: Record<string, number> = {};
  const used = new Set<number>();
  for (const [field, names] of Object.entries(spec)) {
    const n = names.map(norm);
    let i = h.findIndex((x, j) => !used.has(j) && n.includes(x));
    if (i < 0) i = h.findIndex((x, j) => !used.has(j) && x !== "" && n.some((a) => x.startsWith(a)));
    out[field] = i;
    if (i >= 0) used.add(i);
  }
  return out;
}

/** "₹ 1,23,456.50" → 123456.5; blank → null; not a number → NaN. */
export function readNumber(raw: string | undefined): number | null {
  const t = (raw ?? "").replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  if (!t || t === "-") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

export const readDate = (raw: string | undefined) => (raw && raw.trim() ? parseAnyDate(raw) : null);

/** A heading row repeated lower down (sheets with one block per month), or a totals row. */
export const isRepeatHeader = (row: string[], header: string[]) => row.filter((c, i) => c && norm(c) === norm(header[i] ?? "")).length >= 2;
