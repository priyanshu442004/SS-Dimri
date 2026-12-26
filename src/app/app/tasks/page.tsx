import { NO_EMPLOYEE } from "@/lib/ids";
import { seesFirm } from "@/lib/hierarchy";
import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { formatDate, formatDateTime, isoDateInTz } from "@/lib/dates";
import { stageProgress } from "@/lib/domain/compliance-workflows";
import { isTaskOverdue } from "@/lib/domain/derived";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { referenceLabel } from "@/lib/domain/tracker-registers";
import { BulkReviewBar, BulkTick, ReviewRow } from "./review-row";
import { NotAllocatedTab } from "./not-allocated-tab";
import { assignedByMe, awaitingReviewWhere, mayEditTask, mayReview, notAllocatedWhere, taskScope } from "@/lib/services/tasks";
import { MonthCalendar } from "@/components/month-calendar";
import { Badge, EmptyState, LinkButton, PageHeader, Pagination, StatusBadge, TabNav, Table, Td, Th } from "@/components/ui";
import { ListChecks, Mic } from "lucide-react";
import { byRank } from "@/lib/domain/task-order";
import { escalatedTaskIds } from "@/lib/services/task-escalations";
import { mayOrderSomeone, taskRanks } from "@/lib/services/task-order";
import { OrderTab } from "./order-tab";
import { PBadge } from "./p-badge";

const LIST_SIZE = 15, REVIEW_SIZE = 50;

const BOARD: { title: string; statuses: string[] }[] = [
  { title: "To do", statuses: ["PENDING", "ASSIGNED"] },
  { title: "In progress", statuses: ["IN_PROGRESS", "CHANGES_REQUESTED"] },
  { title: "Waiting", statuses: ["AWAITING_CLIENT", "AWAITING_TEAM_MEMBER", "ON_HOLD"] },
  { title: "In review", statuses: ["PENDING_REVIEW"] },
  { title: "Done", statuses: ["COMPLETED"] },
];

/** Timestamp bounds of a calendar month ("YYYY-MM") in IST. */
function istMonthBounds(month: string) {
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return { gte: new Date(`${month}-01T00:00:00+05:30`), lt: new Date(`${next}-01T00:00:00+05:30`) };
}

export default async function TasksPage({ searchParams }: PageProps<"/app/tasks">) {
  const ctx = await requireCapability("tasks.use");
  const sp = await searchParams;
  const view = sp.view === "calendar" ? "calendar" : sp.view === "board" ? "board" : "list";
  const me = ctx.employee?.id ?? NO_EMPLOYEE;
  // Tasks open on "My tasks" for everyone (tracker S.No. 77). The other tabs show only to those who use them:
  // "Assigned by me" to people who have given tasks, "Awaiting my review" to reviewers, "All tasks" to leads.
  const [givenCount, reviewCount, waitingCount, orders] = await Promise.all([
    prisma.task.count({ where: { AND: [taskScope(ctx), assignedByMe(ctx)] } }),
    prisma.task.count({ where: awaitingReviewWhere(ctx) }),
    can(ctx, "tasks.review") ? prisma.task.count({ where: notAllocatedWhere(ctx) }) : 0,
    mayOrderSomeone(ctx),
  ]);
  const tabs = {
    assigned: givenCount > 0 || can(ctx, "tasks.view_all"),
    review: can(ctx, "tasks.review") || reviewCount > 0,
    all: can(ctx, "tasks.view_all"),
    order: orders,
    unallocated: can(ctx, "tasks.review"),
  };
  const asked = typeof sp.scope === "string" ? sp.scope : "mine";
  const scope = asked === "mine" || (asked in tabs && tabs[asked as keyof typeof tabs]) ? asked : "mine";
  // The review list is worked through many at a time (approve / send back ticked).
  const PAGE_SIZE = scope === "review" ? REVIEW_SIZE : LIST_SIZE;
  const state = typeof sp.state === "string" ? sp.state : "open";
  const clientId = typeof sp.client === "string" && /^[0-9a-f-]{36}$/i.test(sp.client) ? sp.client : "";
  const priority = sp.priority === "ASAP" || sp.priority === "HIGH" || sp.priority === "MEDIUM" || sp.priority === "LOW" ? sp.priority : "";
  // Default (tracker S.No. 129): Urgent (ASAP) first, then High → Medium → Low, then the nearest due date.
  const sort = sp.sort === "newest" || sp.sort === "title" || sp.sort === "updated" || sp.sort === "due" ? sp.sort : "priority";
  const orderBy: Prisma.TaskOrderByWithRelationInput[] =
    sort === "newest" ? [{ createdAt: "desc" }] : sort === "title" ? [{ title: "asc" }] : sort === "updated" ? [{ updatedAt: "desc" }]
      : sort === "due" ? [{ isAsap: "desc" }, { dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }]
      : [{ isAsap: "desc" }, { priority: "asc" }, { dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }];
  const page = Math.max(1, Number(sp.page) || 1);
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : today.slice(0, 7);

  const where: Prisma.TaskWhereInput = {
    AND: [
      taskScope(ctx),
      scope === "mine" ? { OR: [{ assignments: { some: { employeeId: me, removedAt: null } } }, { makerEmployeeId: me }] } : {},
      scope === "assigned" ? assignedByMe(ctx) : {},
      scope === "review" ? awaitingReviewWhere(ctx) : {},
      state === "open" ? { status: { in: OPEN_STATUSES } } : state === "overdue" ? { status: { in: OPEN_STATUSES }, dueAt: { lt: new Date() } } : state === "done" ? { status: { in: ["COMPLETED", "CANCELLED"] } } : {},
      clientId ? { clientId } : {},
      priority === "ASAP" ? { isAsap: true } : priority ? { priority } : {},
      view === "calendar" ? { dueAt: istMonthBounds(month) } : {},
    ],
  };

  const filterClient = clientId ? await prisma.client.findFirst({ where: { id: clientId, organizationId: ctx.organization.id }, select: { tradeName: true } }) : null;
  // My tasks open in the order of work my lead gave me: P1, P2 … first (client, 21 Dec 2026), then the rest.
  const inMyOrder = scope === "mine" && sort === "priority" && view !== "calendar" && !!ctx.employee;
  const myRanks = inMyOrder ? await taskRanks(ctx.organization.id, [me]) : new Map<string, number>();
  const pageIds = inMyOrder && myRanks.size
    ? byRank(await prisma.task.findMany({ where, orderBy, select: { id: true } }), (t) => myRanks.get(`${me}|${t.id}`)).map((t) => t.id).slice(view === "list" ? (page - 1) * PAGE_SIZE : 0, view === "list" ? page * PAGE_SIZE : 500)
    : null;
  const [found, total] = await Promise.all([
    prisma.task.findMany({
      where: pageIds ? { id: { in: pageIds } } : where,
      orderBy,
      skip: view === "list" && !pageIds ? (page - 1) * PAGE_SIZE : 0, // board and calendar show up to 500
      take: view === "list" ? PAGE_SIZE : 500,
      select: {
        id: true, title: true, status: true, priority: true, isAsap: true, dueAt: true, makerStatus: true, checkerStatus: true, createdById: true, workflowCode: true, stageNo: true, makerEmployeeId: true, checkerEmployeeId: true, reviewerEmployeeId: true,
        _count: { select: { attachments: { where: { kind: "AUDIO" } } } },
        client: { select: { tradeName: true } },
        cancelReason: true,
        maker: { select: { firstName: true } },
        complianceEntry: { select: { dueDate: true, filingReference: true, unallocated: true, item: { select: { code: true } } } },
        assignments: { where: { removedAt: null }, select: { assignedById: true, employeeId: true, employee: { select: { firstName: true } } } },
      },
    }),
    prisma.task.count({ where }),
  ]);
  const tasks = pageIds ? pageIds.map((id) => found.find((t) => t.id === id)).filter((t) => !!t) : found;
  const [rankOf, escalated] = await Promise.all([
    taskRanks(ctx.organization.id, tasks.flatMap((t) => t.assignments.map((a) => a.employeeId))),
    escalatedTaskIds(tasks.map((t) => t.id)),
  ]);
  /** The P number: my own in My tasks, else of the only person on it (several people: each name carries its own). */
  const rank = (t: (typeof tasks)[number]) => {
    const who = scope === "mine" ? me : t.assignments.length === 1 ? t.assignments[0].employeeId : null;
    return who ? rankOf.get(`${who}|${t.id}`) : undefined;
  };
  const people = (t: (typeof tasks)[number]) => t.assignments.map((a) => `${a.employee.firstName}${t.assignments.length > 1 && rankOf.get(`${a.employeeId}|${t.id}`) ? ` (P${rankOf.get(`${a.employeeId}|${t.id}`)})` : ""}`).join(", ");

  const params = (extra: Record<string, string | number>) => {
    const p = new URLSearchParams({ scope, state, view, ...(clientId && { client: clientId }), ...(priority && { priority }), ...(sort !== "priority" && { sort }) });
    for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    return `/app/tasks?${p}`;
  };

  return (
    <>
      <PageHeader icon={<ListChecks />}
        title="Tasks"
        description="Create tasks, depute people, update status and add remarks or voice notes."
        actions={can(ctx, "tasks.create") && <LinkButton href="/app/tasks/new">New task</LinkButton>}
      />
      <TabNav
        current={scope}
        tabs={[
          { key: "mine", label: "My tasks", href: params({ scope: "mine", page: 1 }) },
          ...(tabs.assigned ? [{ key: "assigned", label: "Assigned by me", href: params({ scope: "assigned", state: "all", page: 1 }) }] : []),
          ...(tabs.review ? [{ key: "review", label: `Awaiting my review${reviewCount ? ` (${reviewCount})` : ""}`, href: params({ scope: "review", state: "all", page: 1 }) }] : []),
          ...(tabs.all ? [{ key: "all", label: seesFirm(ctx, "tasks.view_all") ? "All tasks" : "Team tasks (my line)", href: params({ scope: "all", page: 1 }) }] : []),
          ...(tabs.unallocated ? [{ key: "unallocated", label: `Not allocated${waitingCount ? ` (${waitingCount})` : ""}`, href: "/app/tasks?scope=unallocated" }] : []),
          ...(tabs.order ? [{ key: "order", label: "Order of work", href: "/app/tasks?scope=order" }] : []),
        ]}
      />
      {scope === "unallocated" ? <NotAllocatedTab ctx={ctx} q={typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : ""} page={page} /> : scope === "order" ? <OrderTab ctx={ctx} person={typeof sp.person === "string" && /^[0-9a-f-]{36}$/i.test(sp.person) ? sp.person : ""} /> : <>
      <form className="mb-4 flex flex-wrap items-center gap-2" aria-label="Filters">
        <input type="hidden" name="scope" value={scope} />
        <input type="hidden" name="view" value={view} />
        {clientId && <input type="hidden" name="client" value={clientId} />}
        <select name="state" defaultValue={state} aria-label="Status" className="h-9 rounded-md border border-line bg-surface px-2 text-sm">
          <option value="open">Open</option>
          <option value="overdue">Overdue</option>
          <option value="done">Completed / cancelled</option>
          <option value="all">All</option>
        </select>
        <select name="priority" defaultValue={priority} aria-label="Priority" className="h-9 rounded-md border border-line bg-surface px-2 text-sm">
          <option value="">Any priority</option>
          <option value="ASAP">Urgent (ASAP)</option>
          <option value="HIGH">High</option>
          <option value="MEDIUM">Medium</option>
          <option value="LOW">Low</option>
        </select>
        {view === "list" && (
          <select name="sort" defaultValue={sort} aria-label="Sort" className="h-9 rounded-md border border-line bg-surface px-2 text-sm">
            <option value="priority">{scope === "mine" ? "Order of work (P1, P2 …)" : "Priority, then due date"}</option>
            <option value="due">Due date (urgent first)</option>
            <option value="newest">Newest first</option>
            <option value="updated">Recently updated</option>
            <option value="title">Title A–Z</option>
          </select>
        )}
        <button className="h-9 rounded-md border border-line bg-surface px-3 text-sm hover:bg-subtle">Apply</button>
        {clientId && (
          <span className="inline-flex h-9 items-center gap-2 rounded-md border border-brand-200 bg-brand-50 px-3 text-sm text-brand-700">
            Client: <strong>{filterClient?.tradeName ?? "—"}</strong>
            <Link href={`/app/tasks?${new URLSearchParams({ scope, state, view })}`} className="font-medium underline-offset-2 hover:underline" aria-label="Show tasks of every client">Clear</Link>
          </span>
        )}
        <span className="ml-auto flex gap-1 text-sm">
          <Link href={params({ view: "list" })} aria-current={view === "list" ? "page" : undefined} className={`rounded px-2 py-1 ${view === "list" ? "bg-brand-50 text-brand-700" : "text-muted hover:bg-subtle"}`}>List</Link>
          <Link href={params({ view: "board" })} aria-current={view === "board" ? "page" : undefined} className={`rounded px-2 py-1 ${view === "board" ? "bg-brand-50 text-brand-700" : "text-muted hover:bg-subtle"}`}>Board</Link>
          <Link href={params({ view: "calendar" })} aria-current={view === "calendar" ? "page" : undefined} className={`rounded px-2 py-1 ${view === "calendar" ? "bg-brand-50 text-brand-700" : "text-muted hover:bg-subtle"}`}>Calendar</Link>
        </span>
      </form>

      {view === "calendar" ? (
        <MonthCalendar
          month={month}
          today={today}
          hrefForMonth={(m) => params({ month: m })}
          events={tasks.filter((t) => t.dueAt).map((t) => ({
            date: isoDateInTz(t.dueAt!, ctx.organization.timezone),
            label: `${t.isAsap ? "ASAP · " : ""}${t.title}`,
            href: `/app/tasks/${t.id}`,
            tone: isTaskOverdue(t) ? "danger" : t.status === "COMPLETED" ? "ok" : t.status === "PENDING_REVIEW" ? "info" : "warn",
          }))}
        />
      ) : view === "board" ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
          {BOARD.map((col) => {
            const items = tasks.filter((t) => col.statuses.includes(t.status));
            return (
              <section key={col.title} aria-label={col.title} className="min-w-0 rounded-lg border border-line bg-subtle/40">
                <h2 className="flex items-center justify-between border-b border-line px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted">{col.title}<span>{items.length}</span></h2>
                <ul className="space-y-2 p-2">
                  {items.map((t) => (
                    <li key={t.id}>
                      <Link href={`/app/tasks/${t.id}`} className="block rounded-md border border-line bg-surface p-2.5 text-sm hover:border-brand-200">
                        <PBadge n={rank(t)} /> <span className="font-medium">{t.title}</span>
                        <span className="mt-1 block truncate text-xs text-muted">{t.client?.tradeName ?? "Internal"} · {people(t) || "Unassigned"}</span>
                        <span className="mt-1.5 flex flex-wrap gap-1">{t.isAsap && <Badge tone="danger">Urgent</Badge>}<StatusBadge status={t.priority} />{isTaskOverdue(t) && <StatusBadge status="OVERDUE" />}{escalated.has(t.id) && <Badge tone="warn">Escalated</Badge>}{col.title === "Waiting" && <StatusBadge status={t.status} />}</span>
                      </Link>
                    </li>
                  ))}
                  {items.length === 0 && <li className="px-1 py-2 text-xs text-muted">None</li>}
                </ul>
              </section>
            );
          })}
        </div>
      ) : tasks.length === 0 ? (
        <EmptyState kind="tasks" title="No tasks here" action={can(ctx, "tasks.create") && <LinkButton href="/app/tasks/new">Create a task</LinkButton>}>
          Change the filters to see other tasks.
        </EmptyState>
      ) : (
        <>
          {scope === "review" && <BulkReviewBar mayCancel={can(ctx, "tasks.cancel")} />}
          <Pagination top page={page} pageSize={PAGE_SIZE} total={total} hrefFor={(p) => params({ page: p })} />
          {/* Phones: compact rows instead of a squeezed table */}
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface md:hidden">
            {tasks.map((t) => (
              <li key={t.id}>
                <Link href={`/app/tasks/${t.id}`} className="block px-4 py-3">
                  <span className="flex items-start justify-between gap-2"><span className="font-medium text-brand-700"><PBadge n={rank(t)} /> {t.title}</span><StatusBadge status={t.status} /></span>
                  <span className="mt-1 block text-xs text-muted">{t.client?.tradeName ?? "Internal"} · {people(t) || "Unassigned"}</span>
                  <StepLine code={t.workflowCode} n={t.stageNo} />
                  <span className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted">{t.isAsap && <Badge tone="danger">Urgent</Badge>}<StatusBadge status={t.priority} />{isTaskOverdue(t) && <StatusBadge status="OVERDUE" />}{escalated.has(t.id) && <Badge tone="warn">Escalated</Badge>}{t.dueAt && <span>Due {formatDateTime(t.dueAt)}</span>}{t.complianceEntry && <span>· statutory {formatDate(t.complianceEntry.dueDate)}</span>}</span>
                </Link>
                {scope === "review" && mayReview(ctx, t) && <div className="flex items-start gap-3 px-4 pb-3"><span className="pt-2"><BulkTick id={t.id} title={t.title} /></span><ReviewRow id={t.id} title={t.title} needs={needs(t)} /></div>}
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
          <Table minWidth={860} paginate={false}>
            <thead><tr>{scope === "review" && <Th><span className="sr-only">Tick</span></Th>}<Th>Task</Th><Th>Client</Th><Th>Assigned to</Th><Th>Priority</Th><Th>Due</Th><Th>Status</Th><Th>Maker / checker</Th>{scope === "review" && <Th>Your review</Th>}</tr></thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id} className="hover:bg-subtle/50">
                  {scope === "review" && <Td>{mayReview(ctx, t) && <BulkTick id={t.id} title={t.title} />}</Td>}
                  <Td>
                    <PBadge n={rank(t)} /> <Link href={`/app/tasks/${t.id}`} className="font-medium text-brand-700 hover:underline">{t.title}</Link>
                    {t._count.attachments > 0 && <Mic className="ml-1.5 inline size-3.5 text-muted" role="img" aria-label="Has a voice note" />}
                    <StepLine code={t.workflowCode} n={t.stageNo} />
                  </Td>
                  <Td>{t.client?.tradeName ?? "—"}</Td>
                  <Td className="text-xs">{people(t) || (t.maker?.firstName ?? <Badge tone="warn">Not allocated</Badge>)}</Td>
                  <Td><span className="flex gap-1">{t.isAsap && <Badge tone="danger">Urgent</Badge>}<StatusBadge status={t.priority} /></span></Td>
                  <Td className="text-xs">{formatDateTime(t.dueAt)}{t.complianceEntry && <div className="text-muted">Statutory {formatDate(t.complianceEntry.dueDate)}</div>} {isTaskOverdue(t) && <div><StatusBadge status="OVERDUE" /></div>}</Td>
                  <Td><StatusBadge status={t.status} />{escalated.has(t.id) && <div className="mt-1"><Badge tone="warn">Escalated</Badge></div>}</Td>
                  <Td className="text-xs text-muted">
                    {t.makerStatus.replaceAll("_", " ").toLowerCase()} / {t.checkerStatus.replaceAll("_", " ").toLowerCase()}
                    {mayEditTask(ctx, t) && <Link href={`/app/tasks/${t.id}?edit=1#edit`} className="ml-2 font-medium text-brand-700 hover:underline">Edit</Link>}
                    {scope === "mine" && !ctx.viewOnly && !escalated.has(t.id) && OPEN_STATUSES.includes(t.status) && t.status !== "PENDING_REVIEW" && <Link href={`/app/tasks/${t.id}?escalate=1#escalate`} className="ml-2 font-medium text-brand-700 hover:underline">Can&apos;t do it?</Link>}
                  </Td>
                  {scope === "review" && <Td>{mayReview(ctx, t) ? <ReviewRow id={t.id} title={t.title} needs={needs(t)} /> : <span className="text-xs text-muted">Open the task</span>}</Td>}
                </tr>
              ))}
            </tbody>
          </Table>
          </div>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} hrefFor={(p) => params({ page: p })} />
        </>
      )}
      </>}
    </>
  );
}

/** The number a return still needs before it can be approved ("ARN"), else null. */
const needs = (t: { complianceEntry: { filingReference: string | null; item: { code: string | null } | null } | null }) => (t.complianceEntry && !t.complianceEntry.filingReference ? referenceLabel(t.complianceEntry.item?.code) : null);

/** "Step 3 of 9 · Compliance summary prepared" under a compliance task's title. */
function StepLine({ code, n }: { code: string | null; n: number }) {
  const p = stageProgress(code, n);
  if (!p) return null;
  return <span className="mt-0.5 block text-xs text-muted">{p.stageNo ? `Step ${p.stageNo} of ${p.total} · ${p.stage!.name}` : `Not started · ${p.total} steps`}</span>;
}
