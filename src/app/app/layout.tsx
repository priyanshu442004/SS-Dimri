import Link from "next/link";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { can, ROLE_LABELS } from "@/lib/permissions";
import { NO_EMPLOYEE } from "@/lib/ids";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { isAwaitingApproval, requireContext } from "@/lib/session";
import { deliverDueReminders } from "@/lib/services/tasks";
import { formatDateTime } from "@/lib/dates";
import { syncCareersMailbox } from "@/lib/careers/mailbox";
import { generateIfDue } from "@/lib/services/compliance-autotasks";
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

export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const ctx = await requireContext();
  // Turn due task reminders into notifications (no scheduler needed).
  await deliverDueReminders(ctx.organization.id).catch(() => undefined);
  const unread = await prisma.notification.count({ where: { userId: ctx.user.id, organizationId: ctx.organization.id, readAt: null } });
  const awaiting = isAwaitingApproval(ctx);
  // Careers: any page load also reads candidates' replies (at most once a minute, after the page is sent).
  after(() => syncCareersMailbox({ minIntervalSeconds: 60 }).then(() => undefined, () => undefined));
  // Compliance tasks whose date has come: also without the cron (at most once a minute, after the page is sent).
  after(() => generateIfDue(ctx.organization.id, 60).then(() => undefined, () => undefined));
  const badges: Record<string, number> = awaiting ? {} : await navBadges(ctx);
  const bills = !awaiting && ctx.role !== "CLIENT" && (await hasBillAccess(ctx).catch(() => false));
  if (bills && ctx.employee) {
    const mine = await myBillsToday(ctx).catch(() => ({ toPay: [], toVerify: [] }));
    badges["/app/utility-bills"] = mine.toPay.length + mine.toVerify.length;
  }

  // Exception reports in the menu for Team Leads and administrators (8 Dec 2026).
  const lead = !awaiting && ctx.role !== "CLIENT" && !!(await exceptionScope(ctx).catch(() => null));

  // Administrators get a birthday pop-up once a day when someone's birthday is today (client, 4 Dec 2026).
  const birthdays = !awaiting && !ctx.viewOnly && can(ctx, "org.manage") ? await birthdaysToday(ctx).catch(() => []) : [];

  return (
    <AppShell
      nav={navFor(ctx, awaiting, !!ctx.employee, { bills, lead })}
      badges={badges}
      orgName={ctx.organization.tradeName}
      userName={ctx.employee ? `${ctx.employee.firstName} ${ctx.employee.lastName ?? ""}`.trim() : ctx.user.name}
      roleLabel={ctx.viewOnly ? `${ROLE_LABELS[ctx.role]} (view only)` : ROLE_LABELS[ctx.role]}
      unread={unread}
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
