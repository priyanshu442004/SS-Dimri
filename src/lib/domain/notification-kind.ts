// Notifications are shown in tabs (tracker S.No. 108, 25 Nov 2026; Exception reports added 12 Dec 2026):
// - "Exception reports": what the Exception reports page lists — morning plans missing or not approved, EOD
//   reports missing, late or filed after check-out, escalations, attendance marked outside the range, and the
//   daily exception digest;
// - "Observations & error reports": something else went wrong or needs correcting (a client observation, an
//   automatic absent mark, a missed mark-out, an overdue task or compliance, a memo, a photo not accepted …);
// - "Notifications": everything else (assigned, approved, decided, reminders, letters …).
// Pure: the page and the menu badge use the same rule.

const EXCEPTION_TYPES = new Set([
  "daily_plan.missing",
  "daily_plan.missing_team",
  "daily_plan.eod_missing",
  "daily_plan.eod_missing_team",
  "daily_plan.eod_late",
  "daily_plan.eod_after_checkout",
  "daily_plan.escalated",
  "daily_plan.approval_pending",
  "attendance.out_of_range",
  "exception.digest",
]);

const OBSERVATION_TYPES = new Set([
  "observation.assigned",
  "client.observation",
  "attendance.auto_absent",
  "attendance.auto_absent_team",
  "attendance.missed_mark_out",
  "attendance.late_stay",
  "task.overdue",
  "compliance.escalated",
  "employee.memo",
  "utility.overdue",
  "debtor.promise_missed",
]);

export type NotificationTab = "notifications" | "observations" | "exceptions";
export const NOTIFICATION_TABS: NotificationTab[] = ["notifications", "exceptions", "observations"];

/** Some types carry both good and bad news: the title tells (e.g. "needs correction" vs "was reviewed"). */
const BAD_NEWS = /needs correction|marked absent|not accepted|rejected|returned|overdue|missed|not filed|fine/i;
const MIXED_TYPES = new Set(["timesheet.review", "attendance.photo_decided", "task.reviewed", "dayreport.reviewed"]);

export function notificationTab(n: { type: string; title: string }): NotificationTab {
  if (EXCEPTION_TYPES.has(n.type)) return "exceptions";
  if (OBSERVATION_TYPES.has(n.type)) return "observations";
  if (MIXED_TYPES.has(n.type) && BAD_NEWS.test(n.title)) return "observations";
  return "notifications";
}
