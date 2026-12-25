// Department-wise work steps (sheet "Workflow Stages" of the compliance rules workbook, Dec 2026).
// Each compliance is linked to one workflow; its task shows these steps in order, the person updates the
// step reached and saves the evidence, and the trackers show the step's status. Pure: shared by forms and server.

export const STAGE_STATUS_LABELS = {
  DATA_RECEIVED: "Data received",
  IN_PROGRESS: "In progress",
  UNDER_REVIEW: "Under review",
  WAITING_PAYMENT: "Waiting for payment",
  PAID: "Paid",
  FILED: "Filed",
  COMPLETED: "Completed",
} as const;
export type StageStatus = keyof typeof STAGE_STATUS_LABELS;

export type WorkflowStage = { name: string; doneBy: string; evidence: string; status: StageStatus };
export type Workflow = { code: string; label: string; usedFor: string; stages: WorkflowStage[] };

export const WORKFLOWS: Workflow[] = [
  {
    code: "WF_GST", label: "GST – returns with payment", usedFor: "GSTR-3B, CMP-08, PMT-06, GSTR-4, GSTR-6, GSTR-7",
    stages: [
      { name: "Client information / data received", doneBy: "Junior", evidence: "Sales, purchase, bank data saved", status: "DATA_RECEIVED" },
      { name: "Information entered in system", doneBy: "Junior", evidence: "Data entered / uploaded", status: "IN_PROGRESS" },
      { name: "Compliance summary prepared", doneBy: "Junior", evidence: "Tax summary (output, ITC, payable)", status: "IN_PROGRESS" },
      { name: "Summary reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Challan / payment details given to client", doneBy: "Junior", evidence: "Challan (CPIN) shared", status: "WAITING_PAYMENT" },
      { name: "Summary sent to backend team", doneBy: "Junior", evidence: "Summary forwarded", status: "IN_PROGRESS" },
      { name: "Backend confirms challan paid / received", doneBy: "Backend team", evidence: "CIN / payment proof saved", status: "PAID" },
      { name: "Return filed on portal", doneBy: "Junior", evidence: "ARN saved", status: "FILED" },
      { name: "Return completed", doneBy: "Mid-level / TL", evidence: "Ack sent to client – closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_GSTR1", label: "GST – returns without payment", usedFor: "GSTR-1 (monthly / QRMP), IFF",
    stages: [
      { name: "Client information / data received", doneBy: "Junior", evidence: "Sales register / invoices saved", status: "DATA_RECEIVED" },
      { name: "Information entered in system", doneBy: "Junior", evidence: "Invoices uploaded / e-invoice matched", status: "IN_PROGRESS" },
      { name: "Summary prepared (B2B, B2C, HSN, docs)", doneBy: "Junior", evidence: "GSTR-1 summary", status: "IN_PROGRESS" },
      { name: "Summary reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Summary shared with client for approval", doneBy: "Junior", evidence: "Client OK on WhatsApp / mail", status: "UNDER_REVIEW" },
      { name: "Return filed on portal", doneBy: "Junior", evidence: "ARN saved", status: "FILED" },
      { name: "Return completed", doneBy: "Mid-level / TL", evidence: "Ack sent to client – closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_GSTANNUAL", label: "GST – annual return", usedFor: "GSTR-9, GSTR-9C",
    stages: [
      { name: "Books / financials received", doneBy: "Junior", evidence: "Trial balance, ledgers saved", status: "DATA_RECEIVED" },
      { name: "Data entered in system", doneBy: "Junior", evidence: "Books vs GSTR-1 / 3B / 2B entered", status: "IN_PROGRESS" },
      { name: "Reconciliation & draft GSTR-9 prepared", doneBy: "Junior", evidence: "Reco sheet + draft", status: "IN_PROGRESS" },
      { name: "Draft reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Differences discussed with client", doneBy: "Mid-level / TL", evidence: "Client confirmation", status: "IN_PROGRESS" },
      { name: "DRC-03 challan details given to client (if tax payable)", doneBy: "Junior", evidence: "Challan shared / N.A.", status: "WAITING_PAYMENT" },
      { name: "Backend confirms challan paid", doneBy: "Backend team", evidence: "CIN saved / N.A.", status: "PAID" },
      { name: "GSTR-9 filed on portal", doneBy: "Junior", evidence: "ARN saved", status: "FILED" },
      { name: "GSTR-9C certified & filed (if applicable)", doneBy: "HOD", evidence: "ARN saved / N.A.", status: "FILED" },
      { name: "Return completed", doneBy: "Mid-level / TL", evidence: "Ack sent – closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_TDSPAY", label: "TDS / TCS – monthly payment", usedFor: "TDS payment, TCS payment",
    stages: [
      { name: "Deduction data received from client", doneBy: "Junior", evidence: "Payments / salary data saved", status: "DATA_RECEIVED" },
      { name: "Information entered in system", doneBy: "Junior", evidence: "Deductee-wise entries", status: "IN_PROGRESS" },
      { name: "TDS summary prepared (section-wise)", doneBy: "Junior", evidence: "Section-wise TDS summary", status: "IN_PROGRESS" },
      { name: "Summary reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Challan / payment details given to client", doneBy: "Junior", evidence: "Challan details shared", status: "WAITING_PAYMENT" },
      { name: "Summary sent to backend team", doneBy: "Junior", evidence: "Summary forwarded", status: "IN_PROGRESS" },
      { name: "Backend confirms challan paid", doneBy: "Backend team", evidence: "CIN / BSR saved", status: "PAID" },
      { name: "Payment completed", doneBy: "Mid-level / TL", evidence: "Closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_TDSRET", label: "TDS / TCS – quarterly return", usedFor: "Form 138 / 140 / 144, TCS return, Form 130 / 131",
    stages: [
      { name: "Quarter data & challans received", doneBy: "Junior", evidence: "Data + challans saved", status: "WAITING_PAYMENT" },
      { name: "Information entered in software", doneBy: "Junior", evidence: "Deductee entries done", status: "IN_PROGRESS" },
      { name: "Challan–deduction reconciliation & PAN check", doneBy: "Junior", evidence: "Reco done, PAN verified", status: "WAITING_PAYMENT" },
      { name: "Return summary reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Short payment / interest challan given to client (if any)", doneBy: "Junior", evidence: "Challan shared / N.A.", status: "WAITING_PAYMENT" },
      { name: "Backend confirms challan paid", doneBy: "Backend team", evidence: "CIN saved / N.A.", status: "PAID" },
      { name: "Return filed (FVU uploaded)", doneBy: "Junior", evidence: "Token / RRR no. saved", status: "FILED" },
      { name: "Certificates (Form 130 / 131) downloaded & sent", doneBy: "Junior", evidence: "Certificates sent to client", status: "IN_PROGRESS" },
      { name: "Return completed", doneBy: "Mid-level / TL", evidence: "Closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_ADVTAX", label: "Income tax – advance tax", usedFor: "Advance tax instalments",
    stages: [
      { name: "Client information / data received", doneBy: "Junior", evidence: "Income data till date", status: "DATA_RECEIVED" },
      { name: "Estimate entered in system", doneBy: "Junior", evidence: "Estimated income for the year", status: "IN_PROGRESS" },
      { name: "Advance tax computed", doneBy: "Junior", evidence: "Instalment computation", status: "IN_PROGRESS" },
      { name: "Computation reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Challan / payment details given to client", doneBy: "Junior", evidence: "Challan details shared", status: "WAITING_PAYMENT" },
      { name: "Backend confirms challan paid", doneBy: "Backend team", evidence: "CIN saved", status: "PAID" },
      { name: "Instalment completed", doneBy: "Mid-level / TL", evidence: "Closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_ITR", label: "Income tax – ITR", usedFor: "ITR-1 to ITR-7, belated / revised",
    stages: [
      { name: "Client information / documents received", doneBy: "Junior", evidence: "Docs checklist complete", status: "DATA_RECEIVED" },
      { name: "AIS / 26AS / TIS downloaded", doneBy: "Junior", evidence: "Statements saved", status: "IN_PROGRESS" },
      { name: "Information entered in system", doneBy: "Junior", evidence: "Data entered", status: "IN_PROGRESS" },
      { name: "Computation prepared (regime compared)", doneBy: "Junior", evidence: "Computation", status: "IN_PROGRESS" },
      { name: "Computation reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Tax / challan details given to client (if payable)", doneBy: "Junior", evidence: "Challan shared / N.A.", status: "WAITING_PAYMENT" },
      { name: "Backend confirms challan paid", doneBy: "Backend team", evidence: "CIN saved / N.A.", status: "PAID" },
      { name: "Client approval received", doneBy: "Junior", evidence: "Approval saved", status: "UNDER_REVIEW" },
      { name: "Return filed on portal", doneBy: "Junior", evidence: "Ack no. saved", status: "FILED" },
      { name: "Return e-verified", doneBy: "Junior", evidence: "E-verification done", status: "FILED" },
      { name: "Return completed", doneBy: "Mid-level / TL", evidence: "ITR-V & computation sent – closed", status: "COMPLETED" },
    ],
  },
  {
    // The client's own eight steps (tracker S.No. 219, 25 Dec 2026). Audits already closed keep WF_AUDIT.
    code: "WF_TAXAUDIT", label: "Tax audit", usedFor: "Tax audit report (3CA / 3CB-3CD) and its ITR",
    stages: [
      { name: "Client meeting", doneBy: "Coordinator", evidence: "Data list agreed / books received", status: "DATA_RECEIVED" },
      { name: "Typing", doneBy: "Junior", evidence: "Financials typed", status: "IN_PROGRESS" },
      { name: "3CD draft", doneBy: "Junior", evidence: "Draft 3CD prepared", status: "IN_PROGRESS" },
      { name: "Client sign", doneBy: "Client", evidence: "Signed financials received", status: "UNDER_REVIEW" },
      { name: "CA sign", doneBy: "CA", evidence: "Signed by the auditor, UDIN", status: "UNDER_REVIEW" },
      { name: "Webtel feeding", doneBy: "Junior", evidence: "Data fed in Webtel", status: "IN_PROGRESS" },
      { name: "3CD upload", doneBy: "Backend team", evidence: "3CD acknowledgement no.", status: "FILED" },
      { name: "ITR upload", doneBy: "Backend team", evidence: "ITR acknowledgement no.", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_AUDIT", label: "Income tax – tax audit", usedFor: "Tax audit report (3CA / 3CB-3CD)",
    stages: [
      { name: "Books / data received", doneBy: "Junior", evidence: "Books, bank, GST, TDS data", status: "DATA_RECEIVED" },
      { name: "Books checked / vouching done", doneBy: "Junior", evidence: "Query list", status: "IN_PROGRESS" },
      { name: "GST & TDS reconciliation", doneBy: "Junior", evidence: "Reco sheets", status: "IN_PROGRESS" },
      { name: "3CD draft prepared", doneBy: "Junior", evidence: "Draft 3CD", status: "IN_PROGRESS" },
      { name: "Draft reviewed by HOD / CA", doneBy: "HOD", evidence: "Review notes cleared", status: "UNDER_REVIEW" },
      { name: "Client & CA signatures done", doneBy: "Mid-level / TL", evidence: "Signed financials", status: "IN_PROGRESS" },
      { name: "3CD uploaded on portal", doneBy: "Junior", evidence: "Ack no. saved", status: "FILED" },
      { name: "Client accepted on portal", doneBy: "Client", evidence: "Acceptance done", status: "UNDER_REVIEW" },
      { name: "Audit completed", doneBy: "HOD", evidence: "Closed – move to ITR", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_ROC", label: "ROC / MCA – forms", usedFor: "AOC-4, MGT-7, DPT-3, ADT-1, MSME-1, LLP 8 / 11",
    stages: [
      { name: "Signed financials / information received", doneBy: "Junior", evidence: "Documents saved", status: "DATA_RECEIVED" },
      { name: "Information entered / form prepared", doneBy: "Junior", evidence: "Draft form", status: "IN_PROGRESS" },
      { name: "Board / AGM documents prepared", doneBy: "Junior", evidence: "Notice, minutes, resolutions", status: "IN_PROGRESS" },
      { name: "Form reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "MCA fee / challan details given to client", doneBy: "Junior", evidence: "Fee amount shared", status: "WAITING_PAYMENT" },
      { name: "DSC signing (director & professional)", doneBy: "Mid-level / TL", evidence: "Form signed", status: "IN_PROGRESS" },
      { name: "Form filed on MCA", doneBy: "Junior", evidence: "SRN saved", status: "FILED" },
      { name: "MCA approval received", doneBy: "Junior", evidence: "Approval / challan saved", status: "UNDER_REVIEW" },
      { name: "Form completed", doneBy: "Mid-level / TL", evidence: "Closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_KYC", label: "ROC – director KYC", usedFor: "DIR-3 KYC",
    stages: [
      { name: "Director details & OTP received", doneBy: "Junior", evidence: "Mobile / email verified", status: "DATA_RECEIVED" },
      { name: "Form prepared", doneBy: "Junior", evidence: "Draft form", status: "IN_PROGRESS" },
      { name: "DSC signing", doneBy: "Mid-level / TL", evidence: "Form signed", status: "IN_PROGRESS" },
      { name: "Form filed on MCA", doneBy: "Junior", evidence: "SRN saved", status: "FILED" },
      { name: "KYC completed", doneBy: "Mid-level / TL", evidence: "Closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_PAYROLL", label: "Payroll – PF / ESI", usedFor: "PF, ESI",
    stages: [
      { name: "Salary / attendance data received", doneBy: "Junior", evidence: "Salary sheet saved", status: "DATA_RECEIVED" },
      { name: "Information entered in system", doneBy: "Junior", evidence: "Employee-wise wages", status: "IN_PROGRESS" },
      { name: "Contribution summary prepared", doneBy: "Junior", evidence: "PF / ESI summary", status: "IN_PROGRESS" },
      { name: "Summary reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Challan / payment details given to client", doneBy: "Junior", evidence: "Challan / TRRN shared", status: "WAITING_PAYMENT" },
      { name: "Backend confirms challan paid", doneBy: "Backend team", evidence: "Payment proof saved", status: "PAID" },
      { name: "Return / ECR filed", doneBy: "Junior", evidence: "ECR / ack saved", status: "FILED" },
      { name: "Completed", doneBy: "Mid-level / TL", evidence: "Closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_NOTICE", label: "Notices – GST / Income tax", usedFor: "GST notice, IT notice / demand",
    stages: [
      { name: "Notice received & logged", doneBy: "Junior", evidence: "Notice PDF + reply date", status: "DATA_RECEIVED" },
      { name: "Assigned & documents requested from client", doneBy: "Mid-level / TL", evidence: "Document list sent", status: "IN_PROGRESS" },
      { name: "Documents received", doneBy: "Junior", evidence: "Docs saved", status: "DATA_RECEIVED" },
      { name: "Draft reply prepared", doneBy: "Junior", evidence: "Draft reply", status: "IN_PROGRESS" },
      { name: "Draft reviewed by HOD", doneBy: "HOD", evidence: "Review done", status: "UNDER_REVIEW" },
      { name: "Client approval received", doneBy: "Mid-level / TL", evidence: "Approval saved", status: "UNDER_REVIEW" },
      { name: "Reply filed on portal", doneBy: "Junior", evidence: "Ack saved", status: "FILED" },
      { name: "Hearing attended (if any)", doneBy: "HOD", evidence: "Hearing notes / N.A.", status: "IN_PROGRESS" },
      { name: "Order received", doneBy: "Junior", evidence: "Order saved", status: "DATA_RECEIVED" },
      { name: "Closed / appeal decision", doneBy: "HOD", evidence: "Closed or moved to Appeal", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_APPEAL", label: "Appeals – GST", usedFor: "GST appeal (APL-01)",
    stages: [
      { name: "Order received & limitation checked", doneBy: "Junior", evidence: "Order + last date", status: "DATA_RECEIVED" },
      { name: "Appeal decision taken with client", doneBy: "HOD", evidence: "Go / no-go", status: "UNDER_REVIEW" },
      { name: "Pre-deposit challan details given to client", doneBy: "Junior", evidence: "Challan shared", status: "WAITING_PAYMENT" },
      { name: "Backend confirms pre-deposit paid", doneBy: "Backend team", evidence: "CIN saved", status: "PAID" },
      { name: "Grounds of appeal drafted", doneBy: "Junior", evidence: "Draft appeal", status: "IN_PROGRESS" },
      { name: "Draft reviewed by HOD", doneBy: "HOD", evidence: "Review done", status: "UNDER_REVIEW" },
      { name: "APL-01 filed", doneBy: "Junior", evidence: "Ack / APL-02 saved", status: "FILED" },
      { name: "Hearing attended", doneBy: "HOD", evidence: "Hearing notes", status: "IN_PROGRESS" },
      { name: "Appeal order received", doneBy: "Junior", evidence: "Order saved", status: "DATA_RECEIVED" },
      { name: "Appeal closed", doneBy: "HOD", evidence: "Closed", status: "IN_PROGRESS" },
    ],
  },
  {
    code: "WF_REFUND", label: "GST – refund", usedFor: "GST refund (export, inverted duty, excess cash etc.)",
    stages: [
      { name: "Refund data / documents received", doneBy: "Junior", evidence: "Invoices, shipping bills, BRC, statements saved", status: "DATA_RECEIVED" },
      { name: "Refund type & period decided", doneBy: "Mid-level / TL", evidence: "Type + period noted", status: "IN_PROGRESS" },
      { name: "Eligibility & amount computed", doneBy: "Junior", evidence: "Refund working", status: "IN_PROGRESS" },
      { name: "Statement / annexure prepared", doneBy: "Junior", evidence: "Statement + declarations", status: "IN_PROGRESS" },
      { name: "Working reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Client approval received", doneBy: "Junior", evidence: "Approval saved", status: "UNDER_REVIEW" },
      { name: "RFD-01 filed on portal", doneBy: "Junior", evidence: "ARN saved", status: "FILED" },
      { name: "Acknowledgement (RFD-02) / deficiency memo (RFD-03)", doneBy: "Junior", evidence: "Saved", status: "IN_PROGRESS" },
      { name: "Reply to show-cause / query filed (RFD-09)", doneBy: "Junior", evidence: "Ack saved / N.A.", status: "FILED" },
      { name: "Refund order received (RFD-06)", doneBy: "Junior", evidence: "Order saved", status: "DATA_RECEIVED" },
      { name: "Amount credited – refund completed", doneBy: "Accounts", evidence: "Bank credit confirmed – closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_GSTREG", label: "GST – new registration", usedFor: "New GST registration",
    stages: [
      { name: "Client documents received", doneBy: "Junior", evidence: "PAN, Aadhaar, photo, address proof, rent agreement / NOC, bank proof", status: "DATA_RECEIVED" },
      { name: "Details entered in system", doneBy: "Junior", evidence: "Client master draft", status: "IN_PROGRESS" },
      { name: "REG-01 Part A filed (TRN generated)", doneBy: "Junior", evidence: "TRN saved", status: "FILED" },
      { name: "Part B filled & reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Application submitted & Aadhaar authentication done", doneBy: "Junior", evidence: "ARN saved", status: "IN_PROGRESS" },
      { name: "Query (REG-03) reply filed (if any)", doneBy: "Junior", evidence: "REG-04 ack saved / N.A.", status: "FILED" },
      { name: "Physical verification (if any)", doneBy: "Mid-level / TL", evidence: "Done / N.A.", status: "IN_PROGRESS" },
      { name: "Registration approved (REG-06)", doneBy: "Junior", evidence: "GSTIN + certificate saved", status: "IN_PROGRESS" },
      { name: "Certificate sent & client master updated", doneBy: "Mid-level / TL", evidence: "Closed – GSTIN added in ERP", status: "IN_PROGRESS" },
    ],
  },
  {
    code: "WF_GSTAMD", label: "GST – amendment", usedFor: "Core / non-core amendment, add / remove place, cancellation",
    stages: [
      { name: "Amendment request & documents received", doneBy: "Junior", evidence: "Request + proof saved", status: "DATA_RECEIVED" },
      { name: "Core / non-core field identified", doneBy: "Mid-level / TL", evidence: "Type noted", status: "IN_PROGRESS" },
      { name: "Amendment application prepared", doneBy: "Junior", evidence: "Draft", status: "IN_PROGRESS" },
      { name: "Application reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "REG-14 filed on portal", doneBy: "Junior", evidence: "ARN saved", status: "FILED" },
      { name: "Query (REG-03) reply filed (if any)", doneBy: "Junior", evidence: "Ack saved / N.A.", status: "FILED" },
      { name: "Amendment approved (REG-15)", doneBy: "Junior", evidence: "Order saved", status: "IN_PROGRESS" },
      { name: "Updated certificate sent & client master updated", doneBy: "Mid-level / TL", evidence: "Closed", status: "IN_PROGRESS" },
    ],
  },
  {
    code: "WF_PAN", label: "PAN application", usedFor: "New PAN / correction (Form 49A / 49AA)",
    stages: [
      { name: "Applicant details & documents received", doneBy: "Junior", evidence: "ID, address, DOB proof, photo, signature", status: "DATA_RECEIVED" },
      { name: "Form 49A / 49AA prepared (NSDL / UTIITSL)", doneBy: "Junior", evidence: "Draft form", status: "IN_PROGRESS" },
      { name: "Form reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Fee paid", doneBy: "Backend team", evidence: "Payment receipt saved", status: "WAITING_PAYMENT" },
      { name: "Application submitted", doneBy: "Junior", evidence: "Acknowledgement no. saved", status: "IN_PROGRESS" },
      { name: "e-KYC / e-sign done or documents sent", doneBy: "Junior", evidence: "Done", status: "IN_PROGRESS" },
      { name: "PAN allotted (e-PAN received)", doneBy: "Junior", evidence: "PAN + e-PAN saved", status: "IN_PROGRESS" },
      { name: "e-PAN sent to client & master updated", doneBy: "Mid-level / TL", evidence: "Closed – PAN added in ERP", status: "IN_PROGRESS" },
    ],
  },
  {
    code: "WF_TAN", label: "TAN application", usedFor: "New TAN / correction (Form 49B)",
    stages: [
      { name: "Deductor details & documents received", doneBy: "Junior", evidence: "Name, address, PAN, authorised person", status: "DATA_RECEIVED" },
      { name: "Form 49B prepared", doneBy: "Junior", evidence: "Draft form", status: "IN_PROGRESS" },
      { name: "Form reviewed", doneBy: "Mid-level / TL", evidence: "Reviewer sign-off", status: "UNDER_REVIEW" },
      { name: "Fee paid", doneBy: "Backend team", evidence: "Payment receipt saved", status: "WAITING_PAYMENT" },
      { name: "Application submitted", doneBy: "Junior", evidence: "Acknowledgement no. saved", status: "IN_PROGRESS" },
      { name: "Signed acknowledgement / documents sent (if required)", doneBy: "Junior", evidence: "Done / N.A.", status: "IN_PROGRESS" },
      { name: "TAN allotted", doneBy: "Junior", evidence: "TAN letter saved", status: "IN_PROGRESS" },
      { name: "TAN letter sent to client & master updated", doneBy: "Mid-level / TL", evidence: "Closed – TAN added in ERP", status: "IN_PROGRESS" },
    ],
  },
  {
    code: "WF_ADMIN", label: "Admin – renewals", usedFor: "DSC, IEC, LUT",
    stages: [
      { name: "Expiry / request alert", doneBy: "Junior", evidence: "Due date noted", status: "IN_PROGRESS" },
      { name: "Documents collected", doneBy: "Junior", evidence: "Docs saved", status: "IN_PROGRESS" },
      { name: "Application / form filed", doneBy: "Junior", evidence: "Ack saved", status: "FILED" },
      { name: "Approval received", doneBy: "Junior", evidence: "Certificate / ARN saved", status: "UNDER_REVIEW" },
      { name: "Delivered to client – completed", doneBy: "Mid-level / TL", evidence: "Closed", status: "COMPLETED" },
    ],
  },
  {
    code: "WF_UTILITY", label: "Office – utility bills", usedFor: "Electricity, phone, internet, gas, cards",
    stages: [
      { name: "Bill received", doneBy: "Accounts", evidence: "Bill saved", status: "DATA_RECEIVED" },
      { name: "Bill entered", doneBy: "Accounts", evidence: "Amount & due date", status: "IN_PROGRESS" },
      { name: "Approved", doneBy: "Admin", evidence: "Approval", status: "IN_PROGRESS" },
      { name: "Payment done", doneBy: "Accounts", evidence: "UTR saved", status: "PAID" },
      { name: "Receipt saved – completed", doneBy: "Accounts", evidence: "Closed", status: "COMPLETED" },
    ],
  },
];

const BY_CODE = new Map(WORKFLOWS.map((w) => [w.code, w]));
export const WORKFLOW_CODES = WORKFLOWS.map((w) => w.code);

export function workflowFor(code: string | null | undefined): Workflow | null {
  return code ? BY_CODE.get(code) ?? null : null;
}

/** Step reached (1-based; 0 = not started) as "Step 3 of 9", with % complete and the tracker status. */
export function stageProgress(code: string | null | undefined, stageNo: number | null | undefined) {
  const w = workflowFor(code);
  if (!w) return null;
  const total = w.stages.length;
  const n = Math.max(0, Math.min(total, stageNo ?? 0));
  const stage = n > 0 ? w.stages[n - 1] : null;
  return { workflow: w, stageNo: n, total, percent: Math.round((n / total) * 100), stage, status: stage ? stage.status : null, label: stage ? `Step ${n} of ${total}: ${stage.name}` : `Not started (${total} steps)` };
}
