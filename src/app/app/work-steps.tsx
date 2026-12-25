import { billsHref } from "@/lib/domain/utility-bills";
import Link from "next/link";
import { ArrowRight, Building2, CalendarPlus, ClipboardList, IndianRupee, MapPin, Receipt, Route, Siren, UserPlus, Wallet, Workflow } from "lucide-react";
import clsx from "clsx";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { workflowFor } from "@/lib/domain/compliance-workflows";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { taskScope } from "@/lib/services/tasks";
import { billCounts, hasBillAccess } from "@/lib/services/utility-bills";
import { Card } from "@/components/ui";

// Home screen in "work steps" format (tracker S.No. 132): the steps of each kind of work as a flow of buttons,
// each with the number of clients waiting at that step (opens the list in Trackers), quick actions, recent
// clients, and the office address at the foot of the page. Counts follow the hierarchy rule (taskScope).

const FLOWS = [
  { key: "gst", label: "GST returns", code: "WF_GST", tab: "gst" },
  { key: "gstr1", label: "GSTR-1", code: "WF_GSTR1", tab: "gst" },
  { key: "itr", label: "ITR", code: "WF_ITR", tab: "itr" },
  { key: "audit", label: "Audit", code: "WF_TAXAUDIT", tab: "audit" },
  { key: "roc", label: "ROC", code: "WF_ROC", tab: "roc" },
  { key: "notices", label: "Notices", code: "WF_NOTICE", tab: "notices" },
  { key: "appeals", label: "GST appeal", code: "WF_APPEAL", tab: "appeals" },
  { key: "utility", label: "Utility bills", code: "", tab: "utility" },
] as const;

export async function WorkSteps({ ctx, flow, hrefFor }: { ctx: AppContext; flow?: string; hrefFor: (flow: string) => string }) {
  if (!can(ctx, "tasks.use")) return null;
  const bills = await hasBillAccess(ctx);
  const flows = FLOWS.filter((f) => f.key !== "utility" || bills);
  const current = flows.find((f) => f.key === flow) ?? flows[0];
  const quick = await quickActions(ctx);
  const recent = await recentClients(ctx);

  let body: React.ReactNode;
  if (current.key === "utility") {
    const c = await billCounts(ctx);
    const steps = [
      { label: "Scheduled", n: c.total - c.overdue - c.dueNow - c.upcoming - c.noDate, href: billsHref() },
      { label: "Coming up (7 days)", n: c.upcoming, href: billsHref({ show: "UPCOMING" }) },
      { label: "Pay now (Maker)", n: c.dueNow, href: billsHref({ show: "action" }), warn: c.dueNow > 0 },
      { label: "Overdue (Owner told)", n: c.overdue, href: billsHref({ show: "OVERDUE" }), danger: c.overdue > 0 },
      { label: "Paid — Checker verifies", n: c.unverified, href: billsHref({ sub: "payments", show: "unverified" }) },
    ];
    body = <Flow steps={steps} />;
  } else {
    const wf = workflowFor(current.code)!;
    const grouped = await prisma.task.groupBy({
      by: ["stageNo"],
      where: { AND: [taskScope(ctx), { workflowCode: wf.code, status: { in: OPEN_STATUSES } }] },
      _count: { _all: true },
    });
    const at = new Map(grouped.map((g) => [g.stageNo, g._count._all]));
    // Waiting at step k = the open tasks whose step k − 1 is done.
    const steps = wf.stages.map((s, i) => ({
      label: s.name, n: at.get(i) ?? 0, by: s.doneBy,
      href: `/app/trackers?tab=${current.tab}&workflow=${wf.code}&step=${i + 1}`,
    }));
    body = <Flow steps={steps} numbered />;
  }

  return (
    <section aria-labelledby="work-steps" className="mb-6 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]">
      <Card title="Work steps" icon={<Workflow />} actions={<Link href={`/app/trackers?tab=${current.tab}`} className="text-xs font-medium text-brand-700 hover:underline">Open in Trackers →</Link>}>
        <h2 id="work-steps" className="sr-only">Work steps</h2>
        <nav className="-mt-1 mb-3 flex flex-wrap gap-1.5" aria-label="Kind of work">
          {flows.map((f) => (
            <Link key={f.key} href={hrefFor(f.key)} scroll={false} aria-current={f.key === current.key ? "page" : undefined}
              className={clsx("rounded-full border px-3 py-1 text-xs font-medium", f.key === current.key ? "border-ink bg-ink text-paper" : "border-line text-ink/80 hover:bg-subtle")}>{f.label}</Link>
          ))}
        </nav>
        <p className="mb-3 text-xs text-muted">Each step shows how many clients are waiting at it. Click a step to see them.</p>
        {body}
      </Card>
      <div className="space-y-4">
        <Card title="Quick actions">
          <div className="grid grid-cols-2 gap-2">
            {quick.map((q) => (
              <Link key={q.label} href={q.href} className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-2 text-xs font-medium text-ink hover:border-brand-700/40 hover:bg-subtle">
                <span className="text-brand-700 [&>svg]:size-4" aria-hidden>{q.icon}</span>{q.label}
              </Link>
            ))}
          </div>
        </Card>
        {recent.length > 0 && (
          <Card title="Recent clients" icon={<Building2 />}>
            <ul className="space-y-1 text-sm">
              {recent.map((c) => <li key={c.id}><Link href={`/app/clients/${c.id}`} className="block truncate text-ink hover:underline">{c.tradeName}</Link></li>)}
            </ul>
          </Card>
        )}
      </div>
    </section>
  );
}

function Flow({ steps, numbered = false }: { steps: { label: string; n: number; href: string; by?: string; warn?: boolean; danger?: boolean }[]; numbered?: boolean }) {
  return (
    <ol className="flex flex-wrap items-stretch gap-y-2">
      {steps.map((s, i) => (
        <li key={i} className="flex items-center">
          <Link href={s.href} title={s.by ? `Done by: ${s.by}` : undefined}
            className={clsx(
              "flex w-36 flex-col rounded-lg border px-2.5 py-2 text-left hover:shadow-sm",
              s.danger ? "border-danger/40 bg-danger/5" : s.warn ? "border-warn/40 bg-warn-bg/60" : s.n ? "border-brand-700/30 bg-brand-50/40" : "border-line bg-surface",
            )}>
            <span className="flex items-baseline justify-between gap-1">
              {numbered && <span className="text-[10px] font-semibold text-muted">STEP {i + 1}</span>}
              <span className={clsx("ml-auto text-lg font-semibold tabular-nums", s.danger ? "text-danger" : s.n ? "text-ink" : "text-muted")}>{s.n}</span>
            </span>
            <span className="line-clamp-2 text-xs leading-snug text-ink/90">{s.label}</span>
          </Link>
          {i < steps.length - 1 && <ArrowRight className="mx-1 size-3.5 shrink-0 text-muted" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

async function quickActions(ctx: AppContext) {
  const bills = await hasBillAccess(ctx);
  const items: { label: string; href: string; icon: React.ReactNode; show: boolean }[] = [
    { label: "Quick registration", href: "/app/clients/new/quick", icon: <UserPlus />, show: can(ctx, "clients.register") },
    { label: "Morning plan", href: "/app/timesheet?tab=plan", icon: <ClipboardList />, show: can(ctx, "timesheet.fill_own") && !!ctx.employee },
    { label: "Check-in at client", href: "/app/attendance", icon: <MapPin />, show: can(ctx, "attendance.mark_own") && !!ctx.employee },
    { label: "Conveyance", href: "/app/payroll?tab=conveyance", icon: <Route />, show: can(ctx, "payroll.view_own") && !!ctx.employee },
    { label: "Leave", href: "/app/attendance?tab=leave", icon: <CalendarPlus />, show: can(ctx, "attendance.mark_own") && !!ctx.employee },
    { label: "Advance", href: "/app/payroll#advances", icon: <Wallet />, show: can(ctx, "payroll.view_own") && !!ctx.employee },
    { label: "Add notice", href: "/app/reminders?tab=notices", icon: <Siren />, show: !ctx.viewOnly && can(ctx, "compliance.use") },
    { label: "Pay bill", href: billsHref({ show: "action" }), icon: <Receipt />, show: bills },
    { label: "Download ack / RC", href: "/app/clients", icon: <Building2 />, show: can(ctx, "clients.use") },
    { label: "Raise invoice", href: "/app/dues", icon: <IndianRupee />, show: can(ctx, "dues.manage") },
  ];
  return items.filter((i) => i.show);
}

/** Clients the person worked on lately: their latest timesheet lines and tasks. */
async function recentClients(ctx: AppContext) {
  const me = ctx.employee?.id;
  const [logged, tasks] = await Promise.all([
    me ? prisma.timesheetEntry.findMany({ where: { employeeId: me, clientId: { not: null } }, orderBy: { createdAt: "desc" }, take: 40, select: { client: { select: { id: true, tradeName: true } } } }) : [],
    prisma.task.findMany({ where: { AND: [taskScope(ctx), { clientId: { not: null } }] }, orderBy: { updatedAt: "desc" }, take: 40, select: { client: { select: { id: true, tradeName: true } } } }),
  ]);
  const seen = new Map<string, { id: string; tradeName: string }>();
  for (const r of [...logged, ...tasks]) if (r.client && !seen.has(r.client.id)) seen.set(r.client.id, r.client);
  return [...seen.values()].slice(0, 8);
}

/** Office address at the foot of the home screen (from Settings → letterhead). */
export async function OfficeFooter({ ctx }: { ctx: AppContext }) {
  const org = await prisma.organization.findUnique({
    where: { id: ctx.organization.id },
    select: { tradeName: true, letterheadAddress: true, letterheadPhone: true, letterheadWebsite: true },
  });
  if (!org) return null;
  const bits = [org.letterheadAddress, org.letterheadPhone && `Ph. ${org.letterheadPhone}`, org.letterheadWebsite].filter(Boolean);
  return (
    <footer className="mt-8 border-t border-line pt-4 text-center text-xs text-muted">
      <strong className="text-ink/80">{org.tradeName}</strong>{bits.length ? ` · ${bits.join(" · ")}` : ""}
    </footer>
  );
}
