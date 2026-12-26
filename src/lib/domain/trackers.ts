// Trackers menu (tracker S.No. 133, 30 Nov 2026): every client's returns and compliances with their step-wise
// status in one place. Nothing is typed in here: the status comes from the task's work steps (S.No. 135)
// and whether the task is closed or overdue. Pure: the page, the Excel export and the tests share it.

import { workflowFor, type Workflow } from "./compliance-workflows";

/** Every compliance workflow (the returns and filings the rules create tasks for). */
const COMPLIANCE_WORKFLOWS = [
  "WF_GST", "WF_GSTR1", "WF_GSTANNUAL", "WF_TDSPAY", "WF_TDSRET", "WF_ITR", "WF_ADVTAX", "WF_TAXAUDIT", "WF_AUDIT", "WF_ROC", "WF_KYC",
  "WF_REFUND", "WF_GSTAMD", "WF_GSTREG", "WF_PAYROLL", "WF_PAN", "WF_TAN", "WF_ADMIN",
];

export const TRACKER_TABS = [
  // All compliance tasks in one category (client, 8 Dec 2026): what the rules created, whatever the return.
  { key: "compliance", label: "Compliance", workflows: COMPLIANCE_WORKFLOWS },
  // Second, so it is in sight on any screen: the page of its own went away (client, 21 Dec 2026).
  { key: "utility", label: "Utility bills", workflows: [] as string[] },
  { key: "gst", label: "GST returns", workflows: ["WF_GST", "WF_GSTR1", "WF_GSTANNUAL"] },
  { key: "tds", label: "TDS", workflows: ["WF_TDSPAY", "WF_TDSRET"] },
  { key: "itr", label: "Income tax", workflows: ["WF_ITR", "WF_ADVTAX"] },
  { key: "audit", label: "Audit", workflows: ["WF_TAXAUDIT", "WF_AUDIT"] },
  { key: "roc", label: "ROC", workflows: ["WF_ROC", "WF_KYC"] },
  // One register only (S.No. 216): the yearly update tasks themselves are under renewals.
  { key: "iec", label: "IEC (DGFT)", workflows: [] as string[] },
  { key: "notices", label: "Notices", workflows: ["WF_NOTICE"] },
  { key: "appeals", label: "GST appeals", workflows: ["WF_APPEAL"] },
  { key: "refunds", label: "Refunds & amendments", workflows: ["WF_REFUND", "WF_GSTAMD", "WF_GSTREG"] },
  { key: "others", label: "PF / ESI, PAN, TAN, renewals", workflows: ["WF_PAYROLL", "WF_PAN", "WF_TAN", "WF_ADMIN"] },
] as const;
export type TrackerTabKey = (typeof TRACKER_TABS)[number]["key"];

/**
 * done     Filed / done: the task is completed, or a "Filed" / "Completed" step is reached
 * waiting  With department / client: filed and waiting for an order or hearing, or waiting for the client's payment
 * overdue  Overdue / stuck: past its due date, or no step moved for 7 days
 * working  In progress: a step is reached
 * not_started  Not started: no step yet
 */
export type TrackerStatus = "done" | "waiting" | "overdue" | "working" | "not_started";
export const TRACKER_STATUS_LABELS: Record<TrackerStatus, string> = {
  done: "Filed / done", working: "In progress", not_started: "Not started", overdue: "Overdue / stuck", waiting: "With department / client",
};
export const TRACKER_STATUS_ORDER: TrackerStatus[] = ["done", "working", "not_started", "overdue", "waiting"];

/** One cell of the client × step matrix. */
export type CellState = "done" | "working" | "overdue" | "todo" | "na";

export type TrackerTaskInput = {
  workflowCode: string | null;
  stageNo: number;
  stageUpdatedAt: Date | null;
  createdAt: Date;
  status: string;
  dueAt: Date | null;
  internalDue?: Date | null;
};

const STUCK_DAYS = 7;
const OPEN = new Set(["PENDING", "ASSIGNED", "IN_PROGRESS", "ON_HOLD", "PENDING_REVIEW", "CHANGES_REQUESTED", "AWAITING_CLIENT", "AWAITING_TEAM_MEMBER"]);

export function trackerStatus(t: TrackerTaskInput, now: Date): TrackerStatus {
  const wf = workflowFor(t.workflowCode);
  const n = Math.max(0, Math.min(t.stageNo, wf?.stages.length ?? 0));
  if (t.status === "COMPLETED") return "done";
  const stage = wf && n > 0 ? wf.stages[n - 1] : null;
  if (stage?.status === "COMPLETED") return "done";
  const filedAt = wf ? wf.stages.findIndex((s) => s.status === "FILED") + 1 : 0;
  const due = t.internalDue ?? t.dueAt;
  // A filing whose return is on the portal counts as filed; notices / appeals then wait for the department.
  if (stage?.status === "FILED" && filedAt === n && !isProceeding(t.workflowCode)) return "done";
  if (filedAt > 0 && n >= filedAt && isProceeding(t.workflowCode)) return "waiting";
  if (due && due < now && OPEN.has(t.status)) return "overdue";
  const lastMove = t.stageUpdatedAt ?? t.createdAt;
  if (n > 0 && now.getTime() - lastMove.getTime() > STUCK_DAYS * 86_400_000) return "overdue";
  if (stage?.status === "WAITING_PAYMENT" || t.status === "AWAITING_CLIENT") return "waiting";
  return n > 0 || t.status === "IN_PROGRESS" ? "working" : "not_started";
}

/** Notices, appeals and refunds go on after filing (hearing, order): they wait "with the department". */
const isProceeding = (code: string | null) => code === "WF_NOTICE" || code === "WF_APPEAL" || code === "WF_REFUND";

/** The matrix row of a task: steps before the one reached are done; the next is being worked on (or overdue). */
export function stepCells(t: TrackerTaskInput, now: Date): CellState[] {
  const wf = workflowFor(t.workflowCode);
  if (!wf) return [];
  const status = trackerStatus(t, now);
  const n = Math.max(0, Math.min(t.stageNo, wf.stages.length));
  return wf.stages.map((s, i) => {
    if (t.status === "COMPLETED" || i < n) return "done";
    if (/\bN\.A\.?$/i.test(s.evidence) && status === "done") return "na";
    if (i === n && t.status !== "COMPLETED") return status === "overdue" ? "overdue" : n > 0 || t.status === "IN_PROGRESS" ? "working" : "todo";
    return "todo";
  });
}

export const CELL_LABELS: Record<CellState, string> = { done: "Done", working: "Working", overdue: "Overdue", todo: "Not started", na: "N.A." };

/** Tabs whose work falls due month by month: they open on the current month (client, 26 Dec 2026). Notices, appeals, refunds: all open ones. */
export const opensOnMonth = (tab: string | undefined) => !["notices", "appeals", "refunds", "utility", "iec"].includes(tabOf(tab).key);

export function tabOf(key: string | undefined): (typeof TRACKER_TABS)[number] {
  return TRACKER_TABS.find((t) => t.key === key) ?? TRACKER_TABS[0];
}

export const workflowsOfTab = (key: string | undefined): Workflow[] => tabOf(key).workflows.map((c) => workflowFor(c)).filter((w): w is Workflow => !!w);

/** "ARN AA0711…" from a step note "Step 8 of 9: Return filed on portal — ARN AA0711…". */
export function evidenceOf(note: string | null | undefined): string | null {
  if (!note) return null;
  const i = note.indexOf(" — ");
  return i >= 0 ? note.slice(i + 3).trim() || null : null;
}

/** First day of the month "2026-12" and of the next one, as dates without a time (due dates are stored so). */
export function monthDays(month: string): { gte: Date; lt: Date } {
  const [y, m] = month.split("-").map(Number);
  return { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
}

/** "2026-12" → "December 2026". */
export const monthName = (month: string) => monthDays(month).gte.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** "Nov-2026" / "Oct-2026, Nov-2026 and 2 more": the periods of the rows shown. */
export function periodsText(periods: (string | null)[]): string {
  const all = [...new Set(periods.filter((p): p is string => !!p))];
  return all.length > 3 ? `${all.slice(0, 3).join(", ")} and ${all.length - 3} more` : all.join(", ");
}
