// Tracker registers (client's trackers of 25 Dec 2026, S.No. 212–228): one row per client and return / claim /
// demand / year, with the same columns everywhere — S.No, Client, Login, Coordinator, Period, due dates, Status,
// Reason, Filed on + reference, Remark — and only the form-specific columns on top. Everything else is on the
// row's detail page. Pure: the page, the detail form, the Excel export, the alerts and the tests share it.

import { workflowFor } from "./compliance-workflows";

const DAY = 86_400_000;
export type Tone = "ok" | "info" | "warn" | "danger" | "neutral";
export type FieldType = "text" | "longtext" | "number" | "money" | "date" | "yesno" | "select";
export type Option = { value: string; label: string };
export type Field = { key: string; label: string; type: FieldType; options?: Option[]; group: string; hint?: string; /** Offer the values already used elsewhere. */ suggest?: boolean };
export type Values = Record<string, string | number | null | undefined>;

const f = (group: string) => (key: string, label: string, type: FieldType = "text", x: Partial<Field> = {}): Field => ({ key, label, type, group, ...x });
const opts = (...v: string[]): Option[] => v.map((x) => ({ value: x, label: x }));

// ------------------------------------------------------------------ portals (S.No. 214)

export const PORTAL_LABELS = {
  gst: "GST", incomeTax: "Income Tax", traces: "TRACES", itTan: "Income Tax (TAN)", ewayBill: "E-way bill", einvoice: "E-invoice", dgft: "DGFT (IEC)", mca: "MCA",
} as const;
export type PortalKey = keyof typeof PORTAL_LABELS;
export const PORTAL_KEYS = Object.keys(PORTAL_LABELS) as PortalKey[];
/** The four kept on the client row since the start; the others live in client_portal_logins. */
export const CLIENT_ROW_PORTALS = ["gst", "incomeTax", "traces", "ewayBill"] as const;
export const LOGIN_STATUS: Record<string, { label: string; tone: Tone }> = {
  OK: { label: "OK", tone: "ok" }, INCORRECT: { label: "Password incorrect", tone: "danger" }, NOT_AVAILABLE: { label: "Not available", tone: "warn" },
};

// ------------------------------------------------------------------ the one status list (S.No. 212)

export const ENTRY_STATUSES = {
  NOT_STARTED: { label: "Not started", tone: "neutral" },
  DATA_AWAITED: { label: "Data awaited from client", tone: "warn" },
  IN_PROGRESS: { label: "Data received – in progress", tone: "info" },
  APPROVAL: { label: "Sent to client / CA for approval", tone: "info" },
  APPROVED: { label: "Approved – ready to file", tone: "info" },
  CHALLAN: { label: "Challan given – payment awaited", tone: "warn" },
  PAID: { label: "Payment confirmed", tone: "info" },
  FILED: { label: "Filed", tone: "ok" },
  FILED_NIL: { label: "Filed – NIL", tone: "ok" },
  /** Worked out, never chosen: marked done, but the ARN / Ack. / Token / SRN was never entered (26 Dec 2026). */
  FILED_PENDING: { label: "Filed – number pending", tone: "warn", auto: true },
  HOLD: { label: "Hold", tone: "danger" },
  PENDING_PREV: { label: "Pending – previous return not filed", tone: "danger" },
  NA: { label: "Not applicable", tone: "neutral" },
} as const satisfies Record<string, { label: string; tone: Tone; auto?: boolean }>;
export type EntryStatus = keyof typeof ENTRY_STATUSES;
export const isEntryStatus = (s: string | null | undefined): s is EntryStatus => !!s && Object.hasOwn(ENTRY_STATUSES, s);
/** Filed with its number. */
export const isFiled = (s: string) => s === "FILED" || s === "FILED_NIL";
/** Filed, with or without its number: nothing is overdue any more. */
export const isFiledAny = (s: string) => isFiled(s) || s === "FILED_PENDING";
export const needsReason = (s: string) => s === "HOLD" || s === "PENDING_PREV" || s === "NA";

/** The status a work step stands for. */
export function statusOfStage(workflowCode: string | null | undefined, stageNo: number, taskStatus?: string | null): EntryStatus {
  if (taskStatus === "COMPLETED") return "FILED";
  if (taskStatus === "CANCELLED") return "NA";
  const wf = workflowFor(workflowCode);
  const n = Math.max(0, Math.min(stageNo, wf?.stages.length ?? 0));
  const filedAt = wf ? wf.stages.findIndex((s) => s.status === "FILED") + 1 : 0;
  if (filedAt && n >= filedAt) return "FILED";
  if (taskStatus === "ON_HOLD") return "HOLD";
  if (!wf || n === 0) return taskStatus === "AWAITING_CLIENT" ? "DATA_AWAITED" : "NOT_STARTED";
  const s = wf.stages[n - 1].status;
  if (s === "COMPLETED") return "FILED";
  return s === "UNDER_REVIEW" ? "APPROVAL" : s === "WAITING_PAYMENT" ? "CHALLAN" : s === "PAID" ? "PAID" : "IN_PROGRESS";
}

/** The step a chosen status stands for (null = leave the step as it is). */
export function stageOfStatus(workflowCode: string | null | undefined, status: EntryStatus, current: number): number | null {
  const wf = workflowFor(workflowCode);
  if (!wf) return null;
  if (status === "NOT_STARTED") return 0;
  if (statusOfStage(workflowCode, current) === status) return current;
  const at = (...s: string[]) => wf.stages.findIndex((x) => s.includes(x.status)) + 1 || null;
  const filed = at("FILED") ?? at("COMPLETED");
  // A return marked Filed by mistake: the filing step is taken back, or the line would go on showing Filed.
  const back = (n: number | null) => (filed && current >= filed && (n === null || n >= filed) ? filed - 1 : n);
  switch (status) {
    case "IN_PROGRESS": return back(at("DATA_RECEIVED", "IN_PROGRESS"));
    case "APPROVAL": return back(at("UNDER_REVIEW"));
    case "APPROVED": return filed && filed > 1 ? filed - 1 : null;
    case "CHALLAN": return back(at("WAITING_PAYMENT"));
    case "PAID": return back(at("PAID"));
    case "FILED": case "FILED_NIL": return filed;
    case "NA": return null;
    default: return back(null);
  }
}

/** Status shown: what was chosen in the tracker, unless the work has since moved past it. */
export function entryStatus(e: { trackStatus: string | null; workflowCode: string | null; stageNo: number; taskStatus: string | null; filedOn: Date | null; reference: string | null; /** Compliance code: a return with a number is Filed only once it is entered. */ code?: string | null }): EntryStatus {
  const s = statusChosen(e);
  return isFiled(s) && !e.reference && e.code && referenceLabel(e.code) ? "FILED_PENDING" : s;
}
function statusChosen(e: Parameters<typeof entryStatus>[0]): EntryStatus {
  const derived = statusOfStage(e.workflowCode, e.stageNo, e.taskStatus);
  if (isEntryStatus(e.trackStatus)) return isFiled(derived) && !isFiled(e.trackStatus) && e.trackStatus !== "NA" ? "FILED" : e.trackStatus;
  if (e.filedOn && e.reference) return "FILED";
  return derived;
}

/** Red when overdue, amber two days before. Null once filed / not applicable. */
export function daysLeft(due: Date | null, today: Date, status: string): number | null {
  if (!due || isFiledAny(status) || status === "NA") return null;
  return Math.round((due.getTime() - today.getTime()) / DAY);
}
export const daysTone = (n: number | null): Tone => (n === null ? "neutral" : n < 0 ? "danger" : n <= 2 ? "warn" : "neutral");
export const daysText = (n: number | null) => (n === null ? "—" : n < 0 ? `${-n} day${n === -1 ? "" : "s"} overdue` : n === 0 ? "Due today" : `${n} day${n === 1 ? "" : "s"}`);
export const lateDays = (due: Date | null, filedOn: Date | null) => (due && filedOn && filedOn > due ? Math.round((filedOn.getTime() - due.getTime()) / DAY) : 0);

// ------------------------------------------------------------------ return-wise fields

const g = f("Return details"), tax = f("Tax & payment"), more = f("More");
const PAY = [tax("cpin", "CPIN"), tax("paidOn", "Paid on", "date")];
const COMMON: Field[] = [
  more("dataReceivedOn", "Data received on", "date"),
  more("lateFee", "Late fee (₹)", "money"), more("interest", "Interest (₹)", "money"),
  more("nextAction", "Next action"), more("nextActionOn", "Next action date", "date"),
];

const ENTRY_FIELDS: Record<string, Field[]> = {
  GSTR1: [g("invoices", "No. of invoices", "number"), g("b2b", "B2B taxable value (₹)", "money"), g("b2c", "B2C taxable value (₹)", "money"), g("einvoiceMatched", "E-invoices matched", "yesno"), g("amendments", "Amendments", "yesno"), g("nil", "Nil return", "yesno"), g("exportInvoice", "Export / SEZ invoice raised without tax", "yesno", { hint: "Yes: a valid LUT is needed for the year" }), g("iffM1", "IFF filed for month 1 (QRMP)", "yesno"), g("iffM2", "IFF filed for month 2 (QRMP)", "yesno")],
  IFF: [g("invoices", "No. of invoices", "number"), g("b2b", "B2B taxable value (₹)", "money"), g("exportInvoice", "Export / SEZ invoice raised without tax", "yesno")],
  GSTR3B: [g("outputTax", "Output tax (₹)", "money"), g("itc2b", "ITC as per 2B (₹)", "money"), g("itcClaimed", "ITC claimed (₹)", "money"), g("nil", "Nil return", "yesno"), tax("cash", "Cash payable (₹)", "money"), ...PAY],
  PMT06: [g("method", "Amount as per", "select", { options: opts("Fixed sum", "Self-assessed") }), tax("cash", "Amount (₹)", "money"), ...PAY],
  CMP08: [g("turnover", "Turnover (₹)", "money"), tax("cash", "Tax payable (₹)", "money"), ...PAY],
  GSTR4: [g("turnover", "Annual turnover (₹)", "money"), g("paidCmp08", "Tax paid as per CMP-08 (₹)", "money"), g("taxDue", "Tax as per GSTR-4 (₹)", "money")],
  GSTR9: [g("turnoverBooks", "Turnover as per books (₹)", "money"), g("turnoverReturns", "Turnover as per GSTR-1 / 3B (₹)", "money"), g("itcBooks", "ITC as per books (₹)", "money"), g("itcReturns", "ITC as per 3B (₹)", "money"), tax("drc03", "DRC-03 paid (₹)", "money"), tax("drc03On", "DRC-03 date", "date")],
  GSTR9C: [g("reconciled", "Reconciliation done", "yesno"), g("selfCertified", "Self-certified", "yesno"), g("difference", "Difference (₹)", "money"), g("differenceReason", "Reason of difference", "longtext")],
  ITC04: [g("challansSent", "Challans sent", "number"), g("received", "Received back", "number"), g("withWorker", "Goods with job worker (₹)", "money")],
  GSTR6: [g("itcDistributed", "ITC distributed (₹)", "money"), g("recipients", "No. of recipients", "number")],
  GSTR7: [g("tdsDeducted", "TDS deducted (₹)", "money"), g("recipients", "No. of deductees", "number")],
  GSTR8: [g("tdsDeducted", "TCS collected (₹)", "money"), g("recipients", "No. of suppliers", "number")],
  LUT: [g("exportInvoice", "Export / SEZ invoice already raised this year", "yesno")],
  ITR: [g("itrForm", "ITR form", "select", { options: opts("ITR-1", "ITR-2", "ITR-3", "ITR-4", "ITR-5", "ITR-6", "ITR-7") }), g("eVerifiedOn", "E-verified on", "date"), g("refundAmount", "Refund claimed (₹)", "money"), tax("cash", "Tax payable (₹)", "money"), tax("paidOn", "Paid on", "date")],
  TAR: [
    g("auditType", "Audit type", "select", { options: opts("Business – 44AB(a)", "Profession – 44AB(b)", "Presumptive – 44AB(d) / (e)", "Company audit + tax audit", "Other") }),
    g("itrForm", "ITR form", "select", { options: opts("ITR-3", "ITR-4", "ITR-5", "ITR-6", "ITR-7") }),
    g("reportForm", "Audit report form", "select", { options: opts("3CA-3CD", "3CB-3CD") }),
    g("auditor", "Auditor (CA)", "text", { suggest: true }), g("udin", "UDIN"), g("itrFiledOn", "ITR uploaded on", "date"), g("itrAck", "ITR acknowledgement no."),
    ...["Client meeting", "Typing", "3CD draft", "Client sign", "CA sign", "Webtel feeding", "3CD upload", "ITR upload"].map((s, i) => f("Target dates")(`target${i + 1}`, `${i + 1}. ${s}`, "date")),
  ],
  ROC: [g("fee", "Government fee (₹)", "money"), g("filedBy", "Filed by", "select", { options: opts("SSDA", "Rawat ji", "GKC") }), g("agmHeldOn", "AGM held on", "date")],
  TDSRET: [
    g("processing", "Processing status", "select", { options: [{ value: "PENDING", label: "Not processed yet" }, { value: "NO_DEFAULT", label: "Processed without default" }, { value: "DEFAULT", label: "Processed with default" }], hint: "“With default” opens a line in the TDS demand tracker" }),
    g("defaultAmount", "Default amount (₹)", "money"), g("defaultType", "Default type", "select", { options: opts("Short deduction", "Short payment", "Interest", "Late fee 234E", "PAN error") }),
    g("correctionOn", "Correction filed on", "date"), g("correctionToken", "Correction token no."), g("certDownloadedOn", "Form 16 / 16A downloaded", "date"), g("certIssuedOn", "Form 16 / 16A issued", "date"),
  ],
  TRUST: [g("tenBeIssuedOn", "Form 10BE issued to donors on", "date"), g("amount", "Amount (₹)", "money")],
};

/** Which set of fields a compliance uses, by its code. */
export function fieldSetOf(code: string | null): string {
  if (!code) return "";
  if (code === "GSTR1Q") return "GSTR1";
  if (code === "GSTR3BQ") return "GSTR3B";
  if (ITR_CODES.includes(code)) return "ITR";
  if (TDS_CODES.includes(code)) return "TDSRET";
  if (ROC_CODES.includes(code)) return "ROC";
  if (TRUST_CODES.includes(code)) return "TRUST";
  return code;
}
export const entryFields = (code: string | null): Field[] => [...(ENTRY_FIELDS[fieldSetOf(code)] ?? []), ...COMMON];

export const ITR_CODES = ["ITRAUD", "ITR34", "ITR12", "ITRTP", "ITRBEL"];
export const TDS_CODES = ["TDSRET138", "TDSRET140", "TDSRET144", "TCSRET"];
export const ROC_CODES = ["AGM", "AOC4", "MGT7", "ADT1", "DPT3", "MSME1", "MSME1-M", "DIRKYC", "LLP11", "LLP8", "MGT14", "INC20A"];
export const TRUST_CODES = ["T10B", "TITR7", "T10BD", "T9A10"];
export const TDS_FORM: Record<string, string> = { TDSRET138: "24Q", TDSRET140: "26Q", TDSRET144: "27Q", TCSRET: "27EQ" };
/** Short names of the ROC forms, as on the client's sheet. */
export const PERIODICITY: Record<string, string> = { GSTR1Q: "QRMP", GSTR3BQ: "QRMP", IFF: "QRMP", PMT06: "QRMP", CMP08: "Quarterly", GSTR4: "Yearly", GSTR9: "Yearly", GSTR9C: "Yearly", ITC04: "Half-yearly", LUT: "Yearly" };

// ------------------------------------------------------------------ the registers

export type RegisterKey = "gst" | "einvoice" | "refund" | "lut" | "tdsret" | "tdsdemand" | "itr" | "advtax" | "itdemand" | "trust" | "audit" | "roc" | "iec";
export type PeriodKind = "month" | "quarter" | "year" | "none";
export type RegisterDef = {
  key: RegisterKey; tab: string; label: string; what: string;
  /** entries = periodic returns of the compliance rules; records = lines added by hand; clients = one line per client (and year / month). */
  source: "entries" | "records" | "clients";
  /** Compliances (ticked in the client profile) this register follows. */
  codes: string[]; department: string; portal: PortalKey; idLabel: "GSTIN" | "PAN" | "TAN"; period: PeriodKind; periodLabel: string; refLabel: string;
  statuses?: Record<string, { label: string; tone: Tone; closed?: boolean; auto?: boolean }>;
  fields?: Field[]; columns: string[]; addLabel?: string;
};

export const GST_RETURNS = [
  { key: "GSTR-1", codes: ["GSTR1", "GSTR1Q"] }, { key: "IFF", codes: ["IFF"] }, { key: "GSTR-3B", codes: ["GSTR3B", "GSTR3BQ"] }, { key: "PMT-06", codes: ["PMT06"] },
  { key: "CMP-08", codes: ["CMP08"] }, { key: "GSTR-4", codes: ["GSTR4"] }, { key: "GSTR-9", codes: ["GSTR9"] }, { key: "GSTR-9C", codes: ["GSTR9C"] }, { key: "ITC-04", codes: ["ITC04"] },
  { key: "GSTR-6", codes: ["GSTR6"] }, { key: "GSTR-7", codes: ["GSTR7"] }, { key: "GSTR-8", codes: ["GSTR8"] },
] as const;
/** Yearly / half-yearly returns: shown for the year they fall due in, not for a month. */
export const YEARLY_GST = new Set(["GSTR-4", "GSTR-9", "GSTR-9C", "ITC-04"]);

const rf = f("Claim"), rs = f("Stages (dates)"), rm = f("Amounts (₹)");
const REFUND_FIELDS: Field[] = [
  rf("arn", "ARN of RFD-01"), rf("refundType", "Refund type", "select", { options: opts("Export – with payment of IGST", "Export / SEZ – LUT, unutilised ITC", "Inverted duty structure", "Excess balance in cash ledger", "Excess payment of tax", "Deemed export", "Order / appeal", "Other") }),
  rf("period", "Period of the claim", "text", { hint: "e.g. Apr-2026 to Jun-2026" }),
  rm("claimed", "Claimed", "money"), rm("provisional", "Provisional (RFD-04)", "money"), rm("sanctioned", "Sanctioned (RFD-06)", "money"), rm("rejected", "Rejected", "money"), rm("received", "Received (RFD-05)", "money"),
  rs("rfd01On", "RFD-01 filed", "date"), rs("rfd02On", "RFD-02 acknowledgement", "date"), rs("rfd03On", "RFD-03 deficiency memo", "date"), rs("refiledOn", "Filed again", "date"), rs("rfd08On", "RFD-08 show-cause notice", "date"), rs("rfd09On", "RFD-09 reply filed", "date"), rs("rfd06On", "RFD-06 order", "date"), rs("receivedOn", "Amount received (RFD-05)", "date"),
];
const id = f("Demand"), ir = f("Response & action");
const ITD_FIELDS: Field[] = [
  id("ay", "Assessment year", "text", { hint: "e.g. 2024-25" }), id("section", "Section", "text", { hint: "e.g. 143(1), 147, 271(1)(c)" }), id("din", "Demand reference (DIN)"), id("orderOn", "Order date", "date"),
  id("demand", "Demand – tax (₹)", "money"), id("interest", "Interest (₹)", "money"),
  ir("response", "Response on portal", "select", { options: opts("Agree", "Disagree", "Partly agree", "Rectification requested") }), ir("responseOn", "Response date", "date"),
  ir("rectificationOn", "Rectification u/s 154 filed on", "date"), ir("appealOn", "Appeal filed on", "date"), ir("adjusted", "Adjusted u/s 245 (₹)", "money"), ir("paid", "Paid (₹)", "money"), ir("challan", "Challan no."), ir("paidOn", "Paid on", "date"),
];
const TDSD_FIELDS: Field[] = [
  id("fy", "Financial year", "text", { hint: "e.g. 2026-27" }), id("quarter", "Quarter", "select", { options: opts("Q1", "Q2", "Q3", "Q4") }), id("form", "Form", "select", { options: opts("24Q", "26Q", "27Q", "27EQ") }),
  id("defaultType", "Default type", "select", { options: opts("Short deduction", "Short payment", "Interest", "Late fee 234E", "PAN error") }), id("amount", "Default amount (₹)", "money"), id("noticeOn", "Intimation date", "date"),
  ir("justificationOn", "Justification report downloaded", "date"), ir("correctionOn", "Correction filed on", "date"), ir("correctionToken", "Correction token no."), ir("revised", "Revised default (₹)", "money"), ir("paid", "Paid (₹)", "money"), ir("challan", "Challan no."), ir("paidOn", "Paid on", "date"),
];
const ei = f("E-invoice (IRN)"), ew = f("E-way bills");
const EINV_FIELDS: Field[] = [
  ei("invCount", "E-invoices generated", "number"), ei("invValue", "E-invoice taxable value (₹)", "money"), ei("b2bCount", "B2B invoices in GSTR-1", "number"), ei("b2bValue", "B2B taxable value in GSTR-1 (₹)", "money"), ei("cancelled", "E-invoices cancelled", "number"),
  ew("ewbGenerated", "Generated", "number"), ew("ewbCancelled", "Cancelled", "number"), ew("ewbExpiring", "Expiring / expired without delivery", "number"),
  f("Difference")("explained", "Difference corrected / explained", "yesno"), f("Difference")("explanation", "Explanation", "longtext"),
];
const ic = f("IEC details");
const IEC_FIELDS: Field[] = [ic("iecNo", "IEC no."), ic("issueOn", "Date of issue", "date"), ic("lastUpdateOn", "Last yearly update on", "date"), ic("updateAck", "Update acknowledgement"), ic("regEmail", "Registered email"), ic("regMobile", "Registered mobile"), ic("contactOf", "Email / mobile is", "select", { options: opts("Ours (SSDA)", "Client's") })];
export const INSTALMENTS = [{ n: 1, month: 6, percent: 15 }, { n: 2, month: 9, percent: 45 }, { n: 3, month: 12, percent: 75 }, { n: 4, month: 3, percent: 100 }] as const;
const INST_NAME = ["15 June – 15%", "15 September – 45%", "15 December – 75%", "15 March – 100%"];
const ADV_FIELDS: Field[] = [
  f("Estimate")("estimate", "Estimated tax for the year (₹)", "money", { hint: "After TDS / TCS. The instalments are worked out from it." }),
  ...INSTALMENTS.flatMap((i) => { const a = f(INST_NAME[i.n - 1]); return [a(`paid${i.n}`, "Paid (₹)", "money"), a(`paidOn${i.n}`, "Paid on", "date"), a(`cin${i.n}`, "Challan CIN")]; }),
];
const TREG = f("Registration");
export const TRUSTREG_FIELDS: Field[] = [TREG("number", "Registration no."), TREG("approvedOn", "Approval date", "date"), TREG("kind", "Type", "select", { options: opts("Provisional", "Final") }), TREG("fromAy", "Valid from AY", "text", { hint: "e.g. 2024-25" }), TREG("tillAy", "Valid till AY", "text", { hint: "e.g. 2028-29" }), TREG("expiryOn", "Expiry date", "date")];

export const REGISTERS: RegisterDef[] = [
  { key: "gst", tab: "gst", label: "GST returns", what: "one line per client, return and period", source: "entries", codes: GST_RETURNS.flatMap((r) => [...r.codes]), department: "GST", portal: "gst", idLabel: "GSTIN", period: "month", periodLabel: "Due in month", refLabel: "ARN", columns: [] },
  {
    key: "einvoice", tab: "gst", label: "E-way bill & e-invoice", what: "monthly check of e-invoices and e-way bills, before GSTR-1 is filed", source: "clients", codes: ["EINV", "EWB"], department: "GST", portal: "einvoice", idLabel: "GSTIN", period: "month", periodLabel: "Month of the invoices", refLabel: "",
    statuses: { NOT_CHECKED: { label: "Not checked", tone: "neutral", auto: true }, MATCHED: { label: "Matched", tone: "ok", closed: true, auto: true }, DIFFERENCE: { label: "Difference – correct before GSTR-1", tone: "danger", auto: true }, CORRECTED: { label: "Difference explained", tone: "info", closed: true, auto: true } },
    fields: EINV_FIELDS, columns: ["E-invoices (no. / value)", "GSTR-1 B2B (no. / value)", "Difference", "E-invoices cancelled", "E-way bills: made / cancelled / expiring"],
  },
  {
    key: "refund", tab: "gst", label: "GST refund", what: "one line per refund claim (ARN)", source: "records", codes: ["GSTREF"], department: "GST", portal: "gst", idLabel: "GSTIN", period: "none", periodLabel: "", refLabel: "ARN", addLabel: "Add refund claim",
    statuses: {
      PREPARING: { label: "Preparing", tone: "neutral" }, FILED: { label: "RFD-01 filed – acknowledgement awaited", tone: "info" }, DEFICIENCY: { label: "Deficiency memo (RFD-03) – file again", tone: "danger" }, ACKNOWLEDGED: { label: "Acknowledged (RFD-02) – order awaited", tone: "info" },
      SCN: { label: "Show-cause (RFD-08) – reply due", tone: "danger" }, REPLIED: { label: "Reply filed (RFD-09)", tone: "info" }, SANCTIONED: { label: "Sanctioned (RFD-06) – credit awaited", tone: "ok" }, REJECTED: { label: "Rejected – appeal to be decided", tone: "danger" },
      RECEIVED: { label: "Amount received", tone: "ok", closed: true }, CLOSED: { label: "Closed / withdrawn", tone: "neutral", closed: true },
    },
    fields: REFUND_FIELDS, columns: ["Refund type", "Claimed", "Sanctioned", "Received", "RFD-01", "RFD-02 / 03", "RFD-08 / 09", "RFD-06", "Next action"],
  },
  { key: "lut", tab: "gst", label: "LUT (RFD-11)", what: "one line per GSTIN and year: internal date 20 March, last date 31 March", source: "entries", codes: ["LUT"], department: "GST", portal: "gst", idLabel: "GSTIN", period: "year", periodLabel: "LUT for", refLabel: "ARN", columns: ["Valid till"] },
  { key: "tdsret", tab: "tds", label: "TDS / TCS returns", what: "24Q, 26Q, 27Q and 27EQ of a quarter", source: "entries", codes: TDS_CODES, department: "TDS", portal: "traces", idLabel: "TAN", period: "quarter", periodLabel: "Quarter", refLabel: "Token no.", columns: ["Form", "Processing", "Default", "Form 16 / 16A"] },
  {
    key: "tdsdemand", tab: "tds", label: "TDS demand / notice", what: "one line per default; a return processed with a default adds its line by itself", source: "records", codes: [], department: "TDS", portal: "traces", idLabel: "TAN", period: "none", periodLabel: "", refLabel: "Challan", addLabel: "Add TDS demand",
    statuses: { OPEN: { label: "Open", tone: "danger" }, JUSTIFICATION: { label: "Justification report downloaded", tone: "warn" }, CORRECTION: { label: "Correction filed", tone: "info" }, REVISED: { label: "Revised default received", tone: "warn" }, PAID: { label: "Paid", tone: "ok", closed: true }, CLOSED: { label: "Closed – nil", tone: "ok", closed: true } },
    fields: TDSD_FIELDS, columns: ["FY / quarter", "Form", "Default type", "Default amount", "Balance", "Next action"],
  },
  { key: "itr", tab: "itr", label: "ITR", what: "one line per assessee for the assessment year", source: "entries", codes: ITR_CODES, department: "Income Tax", portal: "incomeTax", idLabel: "PAN", period: "year", periodLabel: "Assessment year", refLabel: "Ack. no.", columns: ["Audit applicable", "Advance tax applicable", "Portal login", "E-verified on", "Open demand", "Fees"] },
  {
    key: "advtax", tab: "itr", label: "Advance tax", what: "only clients with “Advance tax applicable” = Yes", source: "clients", codes: ["ADVTAX"], department: "Income Tax", portal: "incomeTax", idLabel: "PAN", period: "year", periodLabel: "Financial year", refLabel: "",
    statuses: { MISSING: { label: "Estimate missing", tone: "warn", auto: true }, SHORTFALL: { label: "Shortfall", tone: "danger", auto: true }, OK: { label: "OK", tone: "ok", closed: true, auto: true } },
    fields: ADV_FIELDS, columns: ["Estimated tax", "15 Jun (15%)", "15 Sep (45%)", "15 Dec (75%)", "15 Mar (100%)", "Total paid", "Shortfall today", "Next instalment"],
  },
  {
    key: "itdemand", tab: "itr", label: "Income tax demand", what: "one line per demand", source: "records", codes: [], department: "Income Tax", portal: "incomeTax", idLabel: "PAN", period: "none", periodLabel: "", refLabel: "Challan", addLabel: "Add demand",
    statuses: { OPEN: { label: "Open – response pending", tone: "danger" }, RESPONDED: { label: "Response given on portal", tone: "info" }, RECTIFICATION: { label: "Rectification 154 filed", tone: "info" }, APPEAL: { label: "Appeal filed", tone: "warn" }, ADJUSTED: { label: "Adjusted u/s 245", tone: "ok", closed: true }, PAID: { label: "Paid", tone: "ok", closed: true }, CLOSED: { label: "Closed – demand nil", tone: "ok", closed: true } },
    fields: ITD_FIELDS, columns: ["AY", "Section", "Demand ref. (DIN)", "Demand", "Interest", "Total outstanding", "Response", "Days since order", "Next action"],
  },
  { key: "trust", tab: "itr", label: "Trust / NGO", what: "12AB and 80G registrations, and 10B / 10BB, ITR-7, 10BD / 10BE and 9A / 10 of the year", source: "entries", codes: TRUST_CODES, department: "Trust / NGO", portal: "incomeTax", idLabel: "PAN", period: "year", periodLabel: "Due in year", refLabel: "Ack. no.", columns: ["Form"] },
  { key: "audit", tab: "audit", label: "Tax audit", what: "the eight stages of every audit; audit due 30 September, ITR due 31 October", source: "entries", codes: ["TAR"], department: "Income Tax", portal: "incomeTax", idLabel: "PAN", period: "year", periodLabel: "Assessment year", refLabel: "3CD ack.", columns: [] },
  { key: "roc", tab: "roc", label: "ROC returns", what: "AOC-4, MGT-7, ADT-1, DPT-3, MSME-1, DIR-3 KYC, Form 11 and Form 8, one line per form", source: "entries", codes: ROC_CODES, department: "ROC", portal: "mca", idLabel: "PAN", period: "year", periodLabel: "Due in year", refLabel: "SRN", columns: ["Form", "Fee", "Filed by"] },
  {
    key: "iec", tab: "iec", label: "IEC (DGFT)", what: "yearly update between 1 April and 30 June", source: "clients", codes: ["IEC"], department: "Admin", portal: "dgft", idLabel: "PAN", period: "none", periodLabel: "", refLabel: "",
    statuses: { ACTIVE: { label: "Active", tone: "ok", closed: true, auto: true }, UPDATE_DUE: { label: "Update due", tone: "warn", auto: true }, RISK: { label: "Deactivation risk", tone: "danger", auto: true } },
    fields: IEC_FIELDS, columns: ["IEC no.", "Date of issue", "Registered email / mobile", "Last update", "Next update due"],
  },
];
export const registerOf = (key: string | null | undefined) => REGISTERS.find((r) => r.key === key) ?? null;
export const registersOfTab = (tab: string) => REGISTERS.filter((r) => r.tab === tab);
/** The register a compliance's row belongs to. */
export const registerOfCode = (code: string | null) => REGISTERS.find((r) => r.source === "entries" && !!code && r.codes.includes(code)) ?? null;

/**
 * The number a compliance gets when it is filed: ARN, Ack. no., Token no., SRN … Null when it has none (a TDS
 * payment, advance tax, holding the AGM). Without it a return cannot be marked Filed nor its task approved
 * (client, 26 Dec 2026: 950 returns stood as Filed with no number).
 */
export function referenceLabel(code: string | null | undefined): string | null {
  if (!code || code === "AGM") return null;
  if (code === "PMT06") return "Challan no. (CIN)";
  return registerOfCode(code)?.refLabel || null;
}
const JUNK = /^(na|n\.a\.?|nil|none|no|pending|test|done|filed|yes|ok|0+|x+|-+|\.+)$/i;
/** Why a typed filing number cannot be right, else null. The portals' numbers all carry digits. */
export function referenceProblem(label: string, v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  if (!s) return `Enter the ${label}.`;
  if (s.length < 5 || JUNK.test(s) || !/\d/.test(s)) return `“${s.slice(0, 20)}” is not a valid ${label}. Copy it from the portal's acknowledgement.`;
  return null;
}
/** First step that means "filed" (else "completed") of a workflow; 0 = none. */
export function filedStage(workflowCode: string | null | undefined): number {
  const st = workflowFor(workflowCode)?.stages ?? [];
  return st.findIndex((x) => x.status === "FILED") + 1 || st.findIndex((x) => x.status === "COMPLETED") + 1;
}

export const statusOf = (reg: RegisterDef, s: string): { label: string; tone: Tone } => (reg.statuses ? reg.statuses[s] : ENTRY_STATUSES[s as EntryStatus]) ?? { label: s, tone: "neutral" };

// ------------------------------------------------------------------ values

export const num = (v: unknown): number => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : 0; return Number.isFinite(n) ? n : 0; };
export const has = (v: unknown) => v !== null && v !== undefined && v !== "";
export const dayOf = (v: unknown): Date | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00.000Z`) : null);
export const valuesOf = (json: unknown): Values => (json && typeof json === "object" && !Array.isArray(json) ? (json as Values) : {});
const plus = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
const isoOf = (d: Date) => d.toISOString().slice(0, 10);
const plusMonths = (d: Date, n: number) => { const y = d.getUTCFullYear(), m = d.getUTCMonth() + n; return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate()))); };
export const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** A form's text values checked against the fields; an error message, or the clean values (blank = removed). */
export function cleanValues(fields: Field[], raw: Record<string, unknown>): { values: Values } | { error: string } {
  const values: Values = {};
  for (const x of fields) {
    if (!(x.key in raw)) continue;
    const t = String(raw[x.key] ?? "").trim();
    if (!t) { values[x.key] = null; continue; }
    if (x.type === "money" || x.type === "number") {
      const n = Number(t.replace(/[,₹\s]/g, ""));
      if (!Number.isFinite(n) || n < 0 || n > 1e13) return { error: `${x.label}: enter a number.` };
      values[x.key] = x.type === "number" ? Math.round(n) : Math.round(n * 100) / 100;
    } else if (x.type === "date") {
      const d = dayOf(t);
      if (!d || isoOf(d) !== t || d.getUTCFullYear() < 1950 || d.getUTCFullYear() > 2100) return { error: `${x.label}: enter a valid date.` };
      values[x.key] = t;
    } else if (x.type === "yesno") {
      if (t !== "Yes" && t !== "No") return { error: `${x.label}: choose Yes or No.` };
      values[x.key] = t;
    } else if (x.type === "select") {
      if (!x.options?.some((o) => o.value === t)) return { error: `${x.label}: choose from the list.` };
      values[x.key] = t;
    } else values[x.key] = t.slice(0, x.type === "longtext" ? 2000 : 200);
  }
  return { values };
}

/** Amounts the ERP works out from the ones typed: [label, amount, warn when not zero]. */
export function workedOut(code: string | null, v: Values): [string, number][] {
  switch (fieldSetOf(code)) {
    case "GSTR3B": return has(v.itc2b) || has(v.itcClaimed) ? [["ITC claimed less 2B", num(v.itcClaimed) - num(v.itc2b)]] : [];
    case "GSTR4": return has(v.taxDue) || has(v.paidCmp08) ? [["Tax still to pay", num(v.taxDue) - num(v.paidCmp08)]] : [];
    case "GSTR9": return [...(has(v.turnoverBooks) || has(v.turnoverReturns) ? [["Turnover: books less returns", num(v.turnoverBooks) - num(v.turnoverReturns)] as [string, number]] : []), ...(has(v.itcBooks) || has(v.itcReturns) ? [["ITC: books less 3B", num(v.itcBooks) - num(v.itcReturns)] as [string, number]] : [])];
    default: return [];
  }
}

// ------------------------------------------------------------------ refund claims (S.No. 213)

const REFUND_ORDER = ["PREPARING", "FILED", "DEFICIENCY", "ACKNOWLEDGED", "SCN", "REPLIED", "SANCTIONED", "REJECTED", "RECEIVED", "CLOSED"];
/** The status the dates of the claim have reached. */
export function refundStatus(v: Values): string {
  if (has(v.receivedOn)) return "RECEIVED";
  if (has(v.rfd06On)) return num(v.sanctioned) > 0 || !num(v.rejected) ? "SANCTIONED" : "REJECTED";
  if (has(v.rfd09On)) return "REPLIED";
  if (has(v.rfd08On)) return "SCN";
  const refiled = dayOf(v.refiledOn), memo = dayOf(v.rfd03On), ack = dayOf(v.rfd02On);
  if (ack && (!memo || ack >= memo)) return "ACKNOWLEDGED";
  if (memo && (!refiled || refiled < memo)) return "DEFICIENCY";
  return has(v.rfd01On) ? "FILED" : "PREPARING";
}
export const refundAhead = (a: string, b: string) => REFUND_ORDER.indexOf(a) > REFUND_ORDER.indexOf(b);

export type Alert = { key: string; text: string; due: Date; tone: Tone };
export function refundAlerts(v: Values, status: string, today: Date): Alert[] {
  if (status === "RECEIVED" || status === "CLOSED") return [];
  const out: Alert[] = [];
  const add = (key: string, due: Date, what: string, late: string, from = 3) => { const left = Math.round((due.getTime() - today.getTime()) / DAY); if (left <= from) out.push({ key, due, tone: left < 0 ? "danger" : "warn", text: left < 0 ? late : what }); };
  const filed = dayOf(v.refiledOn) ?? dayOf(v.rfd01On), ack = dayOf(v.rfd02On), memo = dayOf(v.rfd03On), order = dayOf(v.rfd06On), scn = dayOf(v.rfd08On);
  const answered = (ack && filed && ack >= filed) || (memo && filed && memo >= filed);
  if (filed && !answered && !order) add("ack15", plus(filed, 15), "RFD-02 / RFD-03 is due within 15 days of filing", "RFD-02 / RFD-03 not received within 15 days of filing");
  if (ack && !order) add("order60", plus(ack, 60), "Refund order is due within 60 days of RFD-02", "60 days over since RFD-02: interest is due on the refund", 7);
  if (scn && !has(v.rfd09On) && !order) add("scn15", plus(scn, 15), "Reply to the show-cause notice (RFD-09) is due in 15 days", "Reply to the show-cause notice is past its 15 days", 15);
  if (order && num(v.rejected) > 0) { const last = plusMonths(order, 3); if (today <= last) add("appeal3m", last, "Appeal against the rejection: last date 3 months from RFD-06", "", 30); }
  return out;
}

// ------------------------------------------------------------------ e-invoice check (S.No. 215)

export function einvoiceCheck(v: Values): { status: string; diffCount: number; diffValue: number } {
  const diffCount = num(v.invCount) - num(v.cancelled) - num(v.b2bCount), diffValue = Math.round((num(v.invValue) - num(v.b2bValue)) * 100) / 100;
  if (![v.invCount, v.invValue, v.b2bCount, v.b2bValue].some(has)) return { status: has(v.ewbGenerated) ? "MATCHED" : "NOT_CHECKED", diffCount: 0, diffValue: 0 };
  const counted = has(v.invCount) && has(v.b2bCount);
  const differs = Math.abs(diffValue) >= 1 || (counted && diffCount !== 0);
  return { status: !differs ? "MATCHED" : v.explained === "Yes" ? "CORRECTED" : "DIFFERENCE", diffCount: counted ? diffCount : 0, diffValue };
}

// ------------------------------------------------------------------ IEC (S.No. 216)

export function iecStatus(v: Values, today: Date): { status: string; nextDue: Date } {
  const last = dayOf(v.lastUpdateOn), y = today.getUTCFullYear();
  // The update of a year is made between 1 April and 30 June of that year.
  const updated = (yr: number) => !!last && last >= new Date(Date.UTC(yr, 3, 1));
  const cycle = today >= new Date(Date.UTC(y, 3, 1)) ? y : y - 1;
  if (updated(cycle)) return { status: "ACTIVE", nextDue: new Date(Date.UTC(cycle + 1, 5, 30)) };
  const due = new Date(Date.UTC(cycle, 5, 30));
  return { status: today <= due ? "UPDATE_DUE" : "RISK", nextDue: due };
}

// ------------------------------------------------------------------ advance tax (S.No. 225)

export type Instalment = { n: number; due: Date; percent: number; required: number; paid: number; paidOn: string | null; cin: string | null };
export function advanceTax(v: Values, fy: number, today: Date) {
  const estimate = num(v.estimate);
  const list: Instalment[] = INSTALMENTS.map((i) => ({
    n: i.n, percent: i.percent, due: new Date(Date.UTC(i.month >= 4 ? fy : fy + 1, i.month - 1, 15)), required: Math.round((estimate * i.percent) / 100),
    paid: num(v[`paid${i.n}`]), paidOn: (v[`paidOn${i.n}`] as string) || null, cin: (v[`cin${i.n}`] as string) || null,
  }));
  const total = list.reduce((s, i) => s + i.paid, 0);
  const passed = list.filter((i) => i.due < today).at(-1);
  const shortfall = Math.max(0, (passed?.required ?? 0) - total);
  const next = list.find((i) => i.due >= today) ?? null;
  return { estimate, list, total, shortfall, next: next ? { due: next.due, amount: Math.max(0, next.required - total) } : null, status: !has(v.estimate) ? "MISSING" : shortfall > 0 ? "SHORTFALL" : "OK" };
}

// ------------------------------------------------------------------ income tax / TDS demands (S.No. 218, 222)

export const itOutstanding = (v: Values, status: string) => (["PAID", "CLOSED"].includes(status) ? 0 : Math.max(0, num(v.demand) + num(v.interest) - num(v.paid) - num(v.adjusted)));
export const tdsOutstanding = (v: Values, status: string) => (["PAID", "CLOSED"].includes(status) ? 0 : Math.max(0, (has(v.revised) ? num(v.revised) : num(v.amount)) - num(v.paid)));

// ------------------------------------------------------------------ 12AB / 80G (S.No. 223)

export function trustReg(v: Values, today: Date): { label: string; tone: Tone; renewBy: Date | null; alertFrom: Date | null } {
  const exp = dayOf(v.expiryOn);
  if (!has(v.number) && !exp) return { label: "Not entered", tone: "neutral", renewBy: null, alertFrom: null };
  if (!exp) return { label: "Expiry date missing", tone: "warn", renewBy: null, alertFrom: null };
  const renewBy = plusMonths(exp, -6), alertFrom = plusMonths(exp, -7);
  return { label: exp < today ? "Expired" : today > renewBy ? "Renewal overdue" : today >= alertFrom ? "Renewal due" : v.kind === "Provisional" ? "Valid (provisional)" : "Valid", tone: exp < today || today > renewBy ? "danger" : today >= alertFrom ? "warn" : "ok", renewBy, alertFrom };
}

/** ITR filed but not e-verified: 30 days from filing (S.No. 217). */
export function eVerifyAlert(filedOn: Date | null, verifiedOn: unknown, today: Date): Alert | null {
  if (!filedOn || has(verifiedOn)) return null;
  const due = plus(filedOn, 30), left = Math.round((due.getTime() - today.getTime()) / DAY);
  return { key: "everify", due, tone: left < 0 ? "danger" : "warn", text: left < 0 ? "Not e-verified within 30 days of filing" : `E-verify within ${left} day${left === 1 ? "" : "s"}` };
}

// ------------------------------------------------------------------ periods

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fyOf = (d: Date) => (d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1);
export const yearText = (y: number) => `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
export const monthText = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]}-${m.slice(0, 4)}`;
/** Due dates of the period chosen: a month "2026-12", a financial year 2026, or a TDS quarter "2026-Q3" (April–June = Q1). */
export function dueRange(kind: PeriodKind, value: string): { from: Date; to: Date } | null {
  const month = /^(\d{4})-(\d{2})$/.exec(value), quarter = /^(\d{4})-Q([1-4])$/.exec(value), year = /^(\d{4})$/.exec(value);
  if (kind === "month" && month) return { from: new Date(Date.UTC(+month[1], +month[2] - 1, 1)), to: new Date(Date.UTC(+month[1], +month[2], 0)) };
  // The return of a quarter falls due in the three months after it (Q4: in May).
  if (kind === "quarter" && quarter) return { from: new Date(Date.UTC(+quarter[1], 3 + +quarter[2] * 3, 1)), to: new Date(Date.UTC(+quarter[1], 6 + +quarter[2] * 3, 0)) };
  if (kind === "year" && year) return { from: new Date(Date.UTC(+year[1], 3, 1)), to: new Date(Date.UTC(+year[1] + 1, 3, 0)) };
  return null;
}
/** The quarter whose return is the one to work on today. */
export function currentQuarter(today: Date): string {
  const y = fyOf(today), q = Math.floor(((today.getUTCMonth() + 9) % 12) / 3); // 0 = Apr–Jun
  return q === 0 ? `${y - 1}-Q4` : `${y}-Q${q}`;
}
