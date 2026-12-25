import "server-only";
import { sweepAllocations } from "./allocation-reminders";
import { prisma } from "@/lib/db";
import { serverEnv } from "@/lib/env";
import { addDays, formatDate, formatTime, minutesOfDayInTz, toIsoDate, todayDateOnly } from "@/lib/dates";
import { markOutReminderDue } from "@/lib/domain/attendance-extras";
import { attendanceOnlyPeople } from "./attendance-only";
import { getPolicy, sweepAutoAbsent } from "./attendance";
import { expireTemporaryRights } from "./access-rights";
import { sweepPlanFlags } from "./daily-plans";
import { scheduleOf } from "./office-rules";
import { immediateSeniors } from "./request-routing";
import { hhmm } from "@/lib/domain/attendance-policy";
import { sendMail } from "./mailer";
import { notifyEmployees, notifyRoles, notifyUsers } from "./notifications";

// Mark-out reminders (client feedback 12 Nov 2026: if someone forgets to mark out, salary
// cannot be worked out exactly). Two one-time notices per attendance record, each claimed
// with a conditional update so concurrent page loads or the scheduled call never send twice:
//   1. from the policy's reminder time, the person still marked in is reminded (in the app and by email);
//   2. on a later day, a missed time out is reported to the person and to whoever can correct it.
// It runs from the scheduled /api/cron/attendance call (server crontab, every 15 minutes),
// never inside a page request, so page loads are not slowed down by it.

const THROTTLE_MS = 5 * 60_000;
const lastRun = new Map<string, number>();
const LOOK_BACK_DAYS = 7;

type Mail = { organizationId: string; to: string; userId: string; name: string; firm: string; time: string; url: string };

/** Sends any reminders that are due for one firm. Returns the emails to send (the caller decides when). */
export async function sweepAttendanceReminders(organizationId: string, opts: { force?: boolean } = {}): Promise<Mail[]> {
  const now = Date.now();
  if (!opts.force && now - (lastRun.get(organizationId) ?? 0) < THROTTLE_MS) return [];
  lastRun.set(organizationId, now);

  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true, tradeName: true, status: true } });
  if (!org || org.status !== "ACTIVE") return [];
  const tz = org.timezone;
  const { row } = await getPolicy(organizationId);
  const today = todayDateOnly(tz);
  const mails: Mail[] = [];
  const quiet = [...(await attendanceOnlyPeople(organizationId)).employeeIds];
  const base = baseUrl();

  // 1. Still marked in after the reminder time.
  if (markOutReminderDue(new Date(), row.markOutReminderAt, tz)) {
    const open = await prisma.attendanceRecord.findMany({
      where: { organizationId, attendanceDate: today, timeIn: { not: null }, timeOut: null, employeeId: { notIn: quiet }, markOutReminderSentAt: null, status: { in: ["PRESENT", "HALF_DAY"] } },
      take: 200,
      select: { id: true, timeIn: true, employeeId: true, employee: { select: { firstName: true } } },
    });
    for (const r of open) {
      const claimed = await prisma.attendanceRecord.updateMany({ where: { id: r.id, markOutReminderSentAt: null }, data: { markOutReminderSentAt: new Date() } });
      if (claimed.count !== 1) continue;
      const member = await prisma.organizationMembership.findFirst({
        where: { organizationId, employeeId: r.employeeId, status: "ACTIVE" },
        select: { userId: true, user: { select: { email: true } } },
      });
      if (!member) continue;
      const time = formatTime(r.timeIn, tz);
      await prisma.$transaction((tx) =>
        notifyUsers(tx, organizationId, [member.userId], {
          type: "attendance.mark_out_reminder",
          title: "You have not marked out yet",
          body: `You marked in at ${time}. Mark out when you leave, so your hours and salary are worked out correctly.`,
          link: "/app/attendance",
        }),
      );
      if (member.user.email) mails.push({ organizationId, to: member.user.email, userId: member.userId, name: r.employee.firstName, firm: org.tradeName, time, url: `${base}/app/attendance` });
    }
  }

  // 2. Missed time outs on earlier days.
  const missed = await prisma.attendanceRecord.findMany({
    where: {
      organizationId,
      attendanceDate: { lt: today, gte: addDays(today, -LOOK_BACK_DAYS) },
      timeIn: { not: null },
      timeOut: null,
      missedMarkOutNotifiedAt: null,
      employeeId: { notIn: quiet },
      status: { in: ["PRESENT", "HALF_DAY"] },
    },
    take: 200,
    orderBy: { attendanceDate: "asc" },
    select: { id: true, attendanceDate: true, employeeId: true, employee: { select: { firstName: true, lastName: true, reportsTo: { select: { managerId: true } } } } },
  });
  const claimedMissed: typeof missed = [];
  for (const r of missed) {
    const c = await prisma.attendanceRecord.updateMany({ where: { id: r.id, missedMarkOutNotifiedAt: null }, data: { missedMarkOutNotifiedAt: new Date() } });
    if (c.count === 1) claimedMissed.push(r);
  }
  if (claimedMissed.length) {
    const memberships = await prisma.organizationMembership.findMany({
      where: { organizationId, status: "ACTIVE" },
      select: { userId: true, role: true, employeeId: true, grantedCapabilities: true, moduleRestricted: true, allowedModules: true },
    });
    const userOf = new Map(memberships.filter((m) => m.employeeId).map((m) => [m.employeeId!, m.userId]));
    // Nobody can enter the time out by hand any more (office rule 1): seniors and administrators are told, so it is not repeated.
    const correctors = memberships.filter((m) => m.role === "OWNER" || m.role === "ADMIN").map((m) => m.userId);
    const first = toIsoDate(claimedMissed[0].attendanceDate);
    const last = toIsoDate(claimedMissed[claimedMissed.length - 1].attendanceDate);
    const link = `/app/attendance?tab=team&status=NO_OUT&from=${first}&to=${last}`;
    const label = (r: (typeof claimedMissed)[number]) => `${r.employee.firstName} ${r.employee.lastName ?? ""}`.trim() + ` (${formatDate(r.attendanceDate)})`;
    // One notice per person who missed, and one summary per person who can fix it (their seniors and the administrators).
    const perReviewer = new Map<string, string[]>();
    for (const r of claimedMissed) {
      const self = userOf.get(r.employeeId);
      if (self) {
        await prisma.$transaction((tx) =>
          notifyUsers(tx, organizationId, [self], {
            type: "attendance.missed_mark_out",
            title: `You did not mark out on ${formatDate(r.attendanceDate)}`,
            body: "Attendance cannot be changed by hand, so your hours and any overtime for that day cannot be counted. Always mark out before you leave.",
            link: "/app/attendance",
          }),
        );
      }
      const managers = r.employee.reportsTo.map((m) => userOf.get(m.managerId)).filter((u): u is string => !!u);
      for (const u of new Set([...correctors, ...managers])) {
        if (u === self) continue;
        perReviewer.set(u, [...(perReviewer.get(u) ?? []), label(r)]);
      }
    }
    for (const [userId, names] of perReviewer) {
      await prisma.$transaction((tx) =>
        notifyUsers(tx, organizationId, [userId], {
          type: "attendance.missed_mark_out",
          title: names.length === 1 ? `No time out: ${names[0]}` : `${names.length} attendance days without a time out`,
          body: names.length === 1 ? "Hours and overtime for that day cannot be counted. Remind them to mark out every day." : names.slice(0, 8).join(", ") + (names.length > 8 ? "…" : ""),
          link,
        }),
      );
    }
  }
  await flagLateStays(organizationId, tz);
  return mails;
}

/**
 * Office rule 8: staying after 18:45 needs the Team Lead's prior permission, and the manager is
 * answerable for anyone working late. Once a person is still in past their overtime start without
 * approved overtime, their Team Lead (or the administrators) is told, once.
 */
async function flagLateStays(organizationId: string, tz: string) {
  const today = todayDateOnly(tz);
  const nowMin = minutesOfDayInTz(new Date(), tz);
  const policy = await getPolicy(organizationId);
  const open = await prisma.attendanceRecord.findMany({
    where: { organizationId, attendanceDate: today, timeIn: { not: null }, timeOut: null, employeeId: { notIn: [...(await attendanceOnlyPeople(organizationId)).employeeIds] }, lateStayFlaggedAt: null, status: { in: ["PRESENT", "HALF_DAY"] } },
    select: { id: true, employeeId: true, scheduledStart: true, scheduledEnd: true, employee: { select: { firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true, siteDayMinutes: true } } },
    take: 200,
  });
  // Drivers' overtime needs no approval (driver policy, 3 Dec 2026): it is counted from their check-out.
  const due = open.filter((r) => r.employee.attendanceProfile !== "DRIVER" && nowMin > scheduleOf(policy, r.employee, r).overtimeAfter);
  if (!due.length) return;
  const approved = new Set((await prisma.attendanceRequest.findMany({ where: { organizationId, requestDate: today, kind: "OVERTIME", status: "APPROVED", employeeId: { in: due.map((r) => r.employeeId) } }, select: { employeeId: true } })).map((r) => r.employeeId));
  const leads = await immediateSeniors(organizationId, due.map((r) => r.employeeId));
  for (const r of due) {
    const claimed = await prisma.attendanceRecord.updateMany({ where: { id: r.id, lateStayFlaggedAt: null }, data: { lateStayFlaggedAt: new Date() } });
    if (claimed.count !== 1 || approved.has(r.employeeId)) continue;
    const name = `${r.employee.firstName} ${r.employee.lastName ?? ""}`.trim();
    const note = {
      type: "attendance.late_stay",
      title: `${name} is still in after ${hhmm(scheduleOf(policy, r.employee, r).overtimeAfter)} without approved overtime`,
      body: "Staying late needs your prior permission, and you are answerable for team members working late (office rule 8). Overtime without approval is not counted.",
      link: "/app/attendance?tab=team&status=STAYING",
    };
    const l = leads.get(r.employeeId);
    await prisma.$transaction((tx) => (l?.length ? notifyEmployees(tx, organizationId, l, note) : notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], note)));
  }
}

/** Email the "still marked in" reminders. Failures are recorded in the email log, never thrown. */
export async function sendReminderMails(mails: Mail[]) {
  for (const m of mails) {
    const subject = `Reminder: mark out for today – ${m.firm}`;
    const text = `Hello ${m.name},\n\nYou marked in at ${m.time} today and have not marked out yet. Please mark out when you leave, so your hours and salary are worked out correctly.\n\nMark out: ${m.url}`;
    const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1b1f24;font-size:15px;line-height:1.55">
<p>Hello ${esc(m.name)},</p><p>You marked in at <strong>${esc(m.time)}</strong> today and have not marked out yet. Please mark out when you leave, so your hours and salary are worked out correctly.</p>
<p><a href="${esc(m.url)}" style="background:#1e3a5f;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;display:inline-block">Mark out</a></p>
<p style="font-size:12px;color:#5d6470">Automated reminder from the ${esc(m.firm)} portal.</p></body></html>`;
    await sendMail({ organizationId: m.organizationId, to: m.to, template: "attendance-mark-out", subject, text, html, relatedUserId: m.userId }).catch(() => undefined);
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function baseUrl() {
  try {
    return serverEnv().BETTER_AUTH_URL.replace(/\/$/, "");
  } catch {
    return "";
  }
}

/** Every active firm (the scheduled call). */
export async function sweepAllFirms() {
  const orgs = await prisma.organization.findMany({ where: { status: "ACTIVE" }, select: { id: true, timezone: true } });
  let mails = 0;
  let visitReminders = 0;
  let absent = 0;
  let flags = 0;
  for (const o of orgs) {
    // Yearly fixed holidays of the coming years (25 Dec 2026), before anyone is marked absent.
    await import("./holidays").then((m) => m.sweepFixedHolidays(o.id, o.timezone)).catch((e) => console.error("fixed holidays failed", e instanceof Error ? e.message : e));
    // Office rules: absent at the cut-off, then the morning-plan / EOD flags to Team Leads.
    absent += (await sweepAutoAbsent(o.id, o.timezone).catch((e) => (console.error("auto-absent failed", e instanceof Error ? e.message : e), { marked: 0 }))).marked;
    flags += await sweepPlanFlags(o.id, o.timezone).then((r) => r.plans + r.eods, (e) => (console.error("plan flags failed", e instanceof Error ? e.message : e), 0));
    // The two plan checks of the day, 10:00 and 2 pm: reminders to the member and the Team Lead (23 Dec 2026).
    await import("./plan-checks").then((m) => m.sweepPlanChecks(o.id, o.timezone)).catch((e) => console.error("plan checks failed", e instanceof Error ? e.message : e));
    const m = await sweepAttendanceReminders(o.id, { force: true }).catch(() => [] as Mail[]);
    await sendReminderMails(m);
    mails += m.length;
    // Temporary rights whose last day has passed are removed (the person and the administrators are told).
    await expireTemporaryRights(o.id, o.timezone).catch((e) => console.error("rights expiry failed", e instanceof Error ? e.message : e));
    // Team allocation: end lapsed allocations and remind people of tomorrow's visits.
    // Temporary handovers (tracker S.No. 128): start on the first day, give everything back after the last.
    await import("./handovers").then((m) => m.sweepHandovers(o.id, o.timezone)).catch((e) => console.error("handover sweep failed", e instanceof Error ? e.message : e));
    // Utility bills (3 Dec 2026): daily reminder to Maker + Checker from the internal due date, Owner too from the last date.
    await import("./utility-bills").then((m) => m.sweepBillReminders(o.id, o.timezone)).catch((e) => console.error("utility bill reminders failed", e instanceof Error ? e.message : e));
    // Yesterday's Exception reports, summed up once a day for administrators and Team Leads (12 Dec 2026).
    await import("./exception-digest").then((m) => m.sendExceptionDigest(o.id, o.timezone)).catch((e) => console.error("exception digest failed", e instanceof Error ? e.message : e));
    // Debtors (23 Dec 2026): today's follow-ups, missed promises, approved reminders to clients; before the lists are filled.
    await import("./debtors").then((m) => m.sweepDebtors(o.id, o.timezone)).catch((e) => console.error("debtor sweep failed", e instanceof Error ? e.message : e));
    // Requests and missing timesheets not acted on in time move one level up (25 Dec 2026, S.No. 230, 231, 233).
    await import("./request-routing").then(async (m) => { await m.sweepRequestLevels(o.id, o.timezone); await m.sweepEodLevels(o.id, o.timezone); }).catch((e) => console.error("request escalation failed", e instanceof Error ? e.message : e));
    // Tracker alerts: refunds, e-verification, advance tax, trust renewals, LUT (25 Dec 2026).
    await import("./tracker-alerts").then((m) => m.sweepTrackerAlerts(o.id, o.timezone)).catch((e) => console.error("tracker alerts failed", e instanceof Error ? e.message : e));
    // To-do lists of everyone at work: new tasks, bills to pay and the last day's unfinished lines (12 Dec 2026).
    await import("./plan-timer").then((m) => m.syncTodosOfFirm(o.id, o.timezone)).catch((e) => console.error("to-do sync failed", e instanceof Error ? e.message : e));
    // Post-lunch review (21 Dec 2026): when lunch ends, once a day, to each Team Lead with people at work (after the lists are filled).
    await import("./midday-review").then((m) => m.notifyMiddayReviews(o.id, o.timezone)).catch((e) => console.error("post-lunch review notice failed", e instanceof Error ? e.message : e));
    visitReminders += (await sweepAllocations(o.id, o.timezone).catch(() => ({ reminders: 0 }))).reminders;
  }
  // Safety net for the 18:00 IST reports: if the evening call was missed, the next sweep makes them and
  // mails the AI Powered Daily Report.
  void import("./ai-report").then((m) => m.runEveningReports()).catch((e) => console.error("evening AI report check failed", e instanceof Error ? e.message : e))
    .then(() => import("@/lib/perf/report2")).then((m) => m.runPerf2Reports()).catch((e) => console.error("AI Powered Daily Report check failed", e instanceof Error ? e.message : e));
  return { firms: orgs.length, mails, visitReminders, absent, flags };
}
