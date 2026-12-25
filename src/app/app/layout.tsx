import Link from "next/link";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { can, isAttendanceOnly, ROLE_LABELS } from "@/lib/permissions";
import { NO_EMPLOYEE } from "@/lib/ids";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { isAwaitingApproval, requireContext } from "@/lib/session";
import { deliverDueReminders } from "@/lib/services/tasks";
import { formatDateTime } from "@/lib/dates";
import { syncCareersMailbox } from "@/lib/careers/mailbox";
import { generateIfDue } from "@/lib/services/compliance-autotasks";
import { hasDebtorAccess } from "@/lib/services/debtors";
import { hasBillAccess, myBillsToday } from "@/lib/services/utility-bills";
import { AccessWatcher } from "@/components/access-watcher";
import { ViewOnlyProvider } from "@/components/view-only";
import { BirthdayPopup } from "@/components/birthday-popup";
import { birthdaysToday } from "@/lib/services/birthdays";
import { isoDateInTz } from "@/lib/dates";
import { sendBirthdayWishAction } from "./birthday-actions";
import { signOutAction } from "./account-actions";
import { navFor } from "./nav";
import { AppShell } from "./shell";
import { exceptionScope } from "@/lib/services/exception-reports";

/** Last time each firm's due reminders were turned into notifications by a page load (per server process). */
const remindersRunAt = new Map<string, number>();
const REMINDER_INTERVAL_MS = 20_000;
function remindersDue(orgId: string) {
  const now = Date.now();
  if (now - (remindersRunAt.get(orgId) ?? 0) <= REMINDER_INTERVAL_MS) return false;
  remindersRunAt.set(orgId, now);
  return true;
}

export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const ctx = await requireContext();
  // Turn due task reminders into notifications (no scheduler needed). After the page is sent and at most every
  // 20 s per firm: it took 3+ database round trips (~42 ms each) before every page could start (22 Dec 2026).
  const orgId = ctx.organization.id;
  if (remindersDue(orgId)) {
    after(() => deliverDueReminders(orgId).then(() => undefined, () => undefined));
  }
  const awaiting = isAwaitingApproval(ctx);
  // Careers: any page load also reads candidates' replies (at most once a minute, after the page is sent).
  after(() => syncCareersMailbox({ minIntervalSeconds: 60 }).then(() => undefined, () => undefined));
  // Compliance tasks whose date has come: also without the cron (at most once a minute, after the page is sent).
  after(() => generateIfDue(orgId, 60).then(() => undefined, () => undefined));

  // Everything the menu needs, read at the same time rather than one after another (each read is a round trip).
  const staffSide = !awaiting && ctx.role !== "CLIENT";
  const [unread, badges, bills, mine, lead, birthdays, debtors] = await Promise.all([
    prisma.notification.count({ where: { userId: ctx.user.id, organizationId: orgId, readAt: null } }),
    awaiting ? ({} as Record<string, number>) : navBadges(ctx),
    staffSide ? hasBillAccess(ctx).catch(() => false) : false,
    staffSide && ctx.employee ? myBillsToday(ctx).catch(() => ({ toPay: [], toVerify: [] })) : null,
    // Exception reports in the menu for Team Leads and administrators (8 Dec 2026).
    staffSide ? exceptionScope(ctx).then((s) => !!s, () => false) : false,
    // Administrators get a birthday pop-up once a day when someone's birthday is today (client, 4 Dec 2026).
    !awaiting && !ctx.viewOnly && can(ctx, "org.manage") ? birthdaysToday(ctx).catch(() => []) : [],
    staffSide ? hasDebtorAccess(ctx).catch(() => false) : false,
  ]);
  if (bills && mine) badges["/app/trackers"] = mine.toPay.length + mine.toVerify.length;

  return (
    <AppShell
      nav={navFor(ctx, awaiting, !!ctx.employee, { bills, lead, debtors })}
      badges={badges}
      orgName={ctx.organization.tradeName}
      userName={ctx.employee ? `${ctx.employee.firstName} ${ctx.employee.lastName ?? ""}`.trim() : ctx.user.name}
      roleLabel={ctx.viewOnly ? `${ROLE_LABELS[ctx.role]} (view only)` : ROLE_LABELS[ctx.role]}
      unread={isAttendanceOnly(ctx) ? null : unread}
      signOut={signOutAction}
    >
      <AccessWatcher initial={ctx.access.state} />
      {birthdays.length > 0 && <BirthdayPopup people={birthdays} day={isoDateInTz(new Date(), ctx.organization.timezone)} userId={ctx.user.id} wish={sendBirthdayWishAction} />}
      {ctx.access.state === "grace" && ctx.access.graceEndsAt && (
        <p role="status" className="mb-4 rounded-md border border-warn/30 bg-warn-bg px-3 py-2 text-sm text-warn">
          Your account is awaiting administrator approval. You have full access until <strong>{formatDateTime(ctx.access.graceEndsAt)}</strong>; after that you will be signed out until it is approved.
          {ctx.employee && <> <Link href="/app/onboarding" className="font-medium underline">Complete or check your onboarding details</Link>.</>}
        </p>
      )}
      <ViewOnlyProvider value={!!ctx.viewOnly}>{ctx.viewOnly ? <div data-view-only>{children}</div> : children}</ViewOnlyProvider>
    </AppShell>
  );
}

/** Actionable counts shown next to navigation items (all scoped to the user's role). */
async function navBadges(ctx: Awaited<ReturnType<typeof requireContext>>): Promise<Record<string, number>> {
  const org = ctx.organization.id;
  const me = ctx.employee?.id ?? NO_EMPLOYEE;
  const [clients, onboarding, reviews, overdue, pending] = await Promise.all([
    can(ctx, "clients.approve") ? prisma.client.count({ where: { organizationId: org, status: "PENDING_APPROVAL" } }) : 0,
    can(ctx, "employees.approve")
      ? prisma.employee.count({ where: { organizationId: org, approvalStatus: { in: ["PENDING", "UNDER_REVIEW"] }, onboardingSubmittedAt: { not: null } } })
      : 0,
    can(ctx, "tasks.use") ? prisma.task.count({ where: { organizationId: org, status: "PENDING_REVIEW", checkerEmployeeId: me } }) : 0,
    prisma.task.count({ where: { organizationId: org, status: { in: OPEN_STATUSES }, dueAt: { lt: new Date() }, assignments: { some: { employeeId: me, removedAt: null } } } }),
    prisma.pendingItem.count({ where: { organizationId: org, status: { not: "CLOSED" }, pendingWithEmployeeId: me } }),
  ]);
  return { "/app/clients": clients, "/app/employees": onboarding, "/app/tasks": reviews + overdue, "/app/pending": pending };
}
