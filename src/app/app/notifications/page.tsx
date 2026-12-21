import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { actionContext, requireCapability } from "@/lib/session";
import { formatDateTime } from "@/lib/dates";
import { notificationTab, type NotificationTab } from "@/lib/domain/notification-kind";
import { ActionButton } from "@/components/action-button";
import { EmptyState, PageHeader, TabNav } from "@/components/ui";
import { Bell } from "lucide-react";
import { requestsWaitingCount } from "@/lib/services/requests-inbox";
import { RequestsTab } from "./requests-tab";
import { exceptionScope } from "@/lib/services/exception-reports";
import { ExceptionReport } from "../exceptions/report";

const LIMIT = 300;

async function markRead(tab: NotificationTab | "all") {
  "use server";
  const ctx = await actionContext(undefined, { read: true }); // one's own notices
  const unread = await prisma.notification.findMany({ where: { userId: ctx.user.id, organizationId: ctx.organization.id, readAt: null }, select: { id: true, type: true, title: true } });
  const ids = unread.filter((n) => tab === "all" || notificationTab(n) === tab).map((n) => n.id);
  if (ids.length) await prisma.notification.updateMany({ where: { id: { in: ids } }, data: { readAt: new Date() } });
  revalidatePath("/app", "layout");
}

/**
 * Notifications, in three tabs (tracker S.No. 108; Requests added 30 Nov 2026): "Notifications" (assigned, approved, decided, reminders …)
 * and "Observations & error reports" (client observations, missed plans / EOD reports, automatic absent marks,
 * missed mark-outs, overdue work, memos, corrections asked for).
 */
export default async function NotificationsPage({ searchParams }: PageProps<"/app/notifications">) {
  const ctx = await requireCapability("app.use"); // locked (awaiting approval) accounts cannot read notifications
  const sp = await searchParams;
  const tab: NotificationTab | "requests" = sp.tab === "observations" || sp.tab === "exceptions" || sp.tab === "requests" ? sp.tab : "notifications";
  const scope = tab === "exceptions" ? await exceptionScope(ctx).catch(() => null) : null;
  const waiting = await requestsWaitingCount(ctx);
  const all = await prisma.notification.findMany({
    where: { userId: ctx.user.id, organizationId: ctx.organization.id },
    orderBy: { createdAt: "desc" },
    take: LIMIT,
  });
  const unreadIn = (t: NotificationTab) => all.filter((n) => !n.readAt && notificationTab(n) === t).length;
  const items = tab === "requests" ? [] : all.filter((n) => notificationTab(n) === tab).slice(0, 150);
  const unread = items.some((n) => !n.readAt);
  return (
    <>
      <PageHeader icon={<Bell />} title="Notifications" actions={unread && tab !== "requests" && <ActionButton own action={markRead.bind(null, tab)}>Mark these as read</ActionButton>} />
      <TabNav
        current={tab}
        tabs={[
          { key: "notifications", label: "Notifications", href: "/app/notifications", ...(unreadIn("notifications") ? { count: unreadIn("notifications") } : {}) },
          { key: "exceptions", label: "Exception reports", href: "/app/notifications?tab=exceptions", ...(unreadIn("exceptions") ? { count: unreadIn("exceptions") } : {}) },
          { key: "observations", label: "Observations & error reports", href: "/app/notifications?tab=observations", ...(unreadIn("observations") ? { count: unreadIn("observations") } : {}) },
          { key: "requests", label: "Requests", href: "/app/notifications?tab=requests", ...(waiting ? { count: waiting } : {}) },
        ]}
      />
      {tab === "requests" && <RequestsTab ctx={ctx} />}
      {tab === "observations" && <p className="mb-3 text-sm text-muted">Things that went wrong or need correcting: client observations, an automatic absent mark, a missed mark-out, overdue work, memos and corrections asked for.</p>}
      {tab === "exceptions" && (scope
        ? <><ExceptionReport ctx={ctx} scope={scope} sp={sp} embedded /><h2 className="mb-2 mt-6 text-base font-semibold">Notices sent to you</h2></>
        : <p className="mb-3 text-sm text-muted">Notices about your own morning plan, EOD report and attendance location.</p>)}
      {tab === "requests" ? null : items.length === 0 ? <EmptyState kind="inbox" title={tab === "observations" ? "No observations or error reports" : tab === "exceptions" ? "No exception notices" : "No notifications yet"} /> : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {items.map((n) => (
            <li key={n.id} className={`flex gap-3 px-4 py-3 ${n.readAt ? "" : tab !== "notifications" ? "bg-warn-bg/60" : "bg-brand-50/50"}`}>
              <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${n.readAt ? "bg-transparent" : tab !== "notifications" ? "bg-warn" : "bg-brand-700"}`} />
              <div className="min-w-0 flex-1">
                {n.link ? <a href={`/api/notifications/${n.id}`} className="font-medium text-ink hover:underline">{n.title}</a> : <p className="font-medium">{n.title}</p>}
                {n.body && <p className="text-sm text-muted">{n.body}</p>}
                <p className="text-xs text-muted">{formatDateTime(n.createdAt)}{!n.readAt && <span className="sr-only"> (unread)</span>}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
