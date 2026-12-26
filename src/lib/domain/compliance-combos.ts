// Compliances that cannot stand together on one client (client, 26 Dec 2026): CMP-08 with a monthly 3B, QRMP
// with monthly returns, two kinds of income-tax return in one year. A warning, not a stop: the person saving
// may know better (a client changed scheme in the year). Pure: form, trackers and the set-up checks share it.

export type ComboWarning = { key: "composition" | "qrmp" | "itr"; text: string; codes: string[] };

const COMPOSITION = ["CMP08", "GSTR4"];
const MONTHLY = ["GSTR1", "GSTR3B"];
const QRMP = ["GSTR1Q", "GSTR3BQ", "IFF", "PMT06"];
const ITR = ["ITRAUD", "ITR34", "ITR12", "ITRTP", "TITR7"];
const NAME: Record<string, string> = {
  CMP08: "CMP-08", GSTR4: "GSTR-4", GSTR1: "GSTR-1 (monthly)", GSTR3B: "GSTR-3B (monthly)", GSTR1Q: "GSTR-1 (QRMP)", GSTR3BQ: "GSTR-3B (QRMP)", IFF: "IFF", PMT06: "PMT-06",
  ITRAUD: "ITR – audit case", ITR34: "ITR-3 / 4 (business, no audit)", ITR12: "ITR-1 / 2", ITRTP: "ITR – transfer pricing", TITR7: "ITR-7 (trust)",
};
const names = (codes: string[]) => codes.map((c) => NAME[c] ?? c).join(", ");

export function comboWarnings(codes: Iterable<string | null | undefined>): ComboWarning[] {
  const has = new Set([...codes].filter((c): c is string => !!c));
  const of = (list: string[]) => list.filter((c) => has.has(c));
  const out: ComboWarning[] = [];
  const comp = of(COMPOSITION), regular = [...of(MONTHLY), ...of(QRMP)], monthly = of(MONTHLY), qrmp = of(QRMP), itr = of(ITR);
  if (comp.length && regular.length) out.push({ key: "composition", codes: [...comp, ...regular], text: `${names(comp)} is for a composition dealer, who does not file ${names(regular)}. Keep one side.` });
  if (monthly.length && qrmp.length) out.push({ key: "qrmp", codes: [...monthly, ...qrmp], text: `Monthly (${names(monthly)}) and quarterly QRMP (${names(qrmp)}) returns are both chosen. A client files one way in a quarter.` });
  if (itr.length > 1) out.push({ key: "itr", codes: itr, text: `More than one income-tax return for the same year: ${names(itr)}. Keep the one that applies.` });
  return out;
}
