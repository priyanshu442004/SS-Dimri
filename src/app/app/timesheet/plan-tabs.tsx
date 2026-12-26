import Link from "next/link";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { addDays, dateOnly, formatDate, formatDateTime, formatTime, isoDateInTz, minutesToHhmm, toIsoDate } from "@/lib/dates";
import { ownWorkClientOptions, visibleClientOptions } from "@/lib/services/lookups";
import { dayView, finesForMonth, teamPlans, toEscalate, type PlanWithItems } from "@/lib/services/daily-plans";
import { penaltiesHref } from "@/lib/domain/penalties";
import { getPolicy, leadNamesOf, leadsOf, plansApplyTo, reporteeIds } from "@/lib/services/office-rules";
import { PLAN_PRIORITIES, sortByPriority, type EodState, type PlanPriority } from "@/lib/domain/daily-plan";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, EmptyState, Notice, Stat, Table, Td, Th } from "@/components/ui";
import { approvePlanAction, escalateAction, finishTodosAction, leadPlanAction, progressAction, saveEodAction, savePlanAction, startTodoAction, stopTodoAction } from "./plan-actions";
import { syncAssignedTasks } from "@/lib/services/plan-timer";
import { Elapsed } from "./todo-timer";
import { PlanEditor, type EditorLine } from "./plan-editor";
import { BillsToday } from "../utility-bills/bills-today";
import { PayForm } from "../utility-bills/forms";
import { payBillAction } from "../utility-bills/actions";
import { setTaskStageAction } from "../tasks/actions";
import { filedStage, referenceLabel } from "@/lib/domain/tracker-registers";
import { PlanStepForm } from "./plan-line-forms";
import { byRank } from "@/lib/domain/task-order";
import { REVIEW_LABEL, type ReviewOutcome } from "@/lib/domain/midday-review";
import { myMiddayReview } from "@/lib/services/midday-review";
import { escalatedTaskIds } from "@/lib/services/task-escalations";
import { mayOrder, ordersFor, rankOfLine, taskRanks } from "@/lib/services/task-order";
import { checksOf, checkTimes, type CheckRow } from "@/lib/services/plan-checks";
import { CHECK_LABEL, PLAN_CHECKS_FROM, type CheckState } from "@/lib/domain/plan-checks";
import { OrderList } from "../tasks/order-list";
import { ProgressForm } from "./progress-form";
import { PBadge } from "../tasks/p-badge";
import { stageProgress } from "@/lib/domain/compliance-workflows";
import { AlarmClock, CheckCheck, ChevronDown, ClipboardCheck, FileWarning, IndianRupee, ListTodo, Pause, Play, Send, Check } from "lucide-react";

type SP = Record<string, string | string[] | undefined>;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
const STATUS_LABEL = { DONE: "Done", PENDING: "Pending", CARRIED_FORWARD: "Carried forward" } as const;

function PriorityBadge({ p }: { p: string | null }) {
  const k = (p ?? "MEDIUM") as PlanPriority;
  return <Badge tone={k === "URGENT" ? "danger" : k === "HIGH" ? "warn" : "neutral"}>{PLAN_PRIORITIES[k] ?? "Medium"}</Badge>;
}

function EodBadge({ state }: { state: EodState }) {
  return state === "FILED" ? <Badge tone="ok">EOD filed</Badge>
    : state === "FILED_LATE" ? <Badge tone="danger">Filed late · fined</Badge>
    : state === "MISSED" ? <Badge tone="danger">Not filed · fined</Badge>
    : state === "DUE" ? <Badge tone="warn">EOD due</Badge>
    : <Badge tone="neutral">Not needed</Badge>;
}

/** To-do lines of one compliance (same return, many clients) under one heading; anything else alone. */
function todoGroups<T extends PlanWithItems["items"][number]>(items: T[]) {
  const groups = new Map<string, T[]>();
  for (const i of items) {
    const k = i.linkedTask?.complianceEntry ? `c|${i.task}` : `i|${i.id}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  return [...groups].map(([key, list]) => ({
    key, items: list, title: list[0].task,
    done: list.filter(isDone).length,
    open: list.filter((i) => !isDone(i) && !i.startedAt).map((i) => i.id),
    due: list.map((i) => i.expectedBy).filter((d): d is Date => !!d).sort((x, y) => x.getTime() - y.getTime())[0] ?? null,
  }));
}

const FINISHED_TASK = ["PENDING_REVIEW", "COMPLETED"];

/** Lines of the editor. In the EOD report, automatic lines come pre-answered: a task sent for review is Done; one due later is carried forward. */
const toLines = (plan: PlanWithItems | null, eodOf?: string, me?: string, rankOf?: (i: PlanWithItems["items"][number]) => number | undefined): EditorLine[] =>
  (plan?.items ?? []).map((i) => {
    const line: EditorLine = {
      id: i.id, clientId: i.clientId, clientName: i.clientName, task: i.task, expectedBy: i.expectedBy ? toIsoDate(i.expectedBy) : null, priority: i.priority,
      origin: i.origin, carriedFromId: i.carriedFromId, status: i.status, reason: i.reason, pendingWith: i.pendingWith === "CLIENT" || i.pendingWith === "TEAM" ? i.pendingWith : null, auto: !!i.taskId || !!i.utilityBillId || !!i.debtorId, rank: isDone(i) ? undefined : rankOf?.(i),
    };
    if (!eodOf || i.status || !line.auto) return line;
    if (i.linkedTask && FINISHED_TASK.includes(i.linkedTask.status)) return { ...line, status: "DONE" };
    const due = i.linkedTask?.complianceEntry?.dueDate ?? i.expectedBy;
    if (due && toIsoDate(due) > eodOf) return { ...line, status: "CARRIED_FORWARD", reason: `Not due yet: due ${formatDate(due)}` };
    // Waiting for the client, or another person's work on a client we share: said for them, and still changeable.
    if (i.linkedTask?.status === "AWAITING_CLIENT") return { ...line, status: "PENDING", reason: "Data awaited from client", pendingWith: "CLIENT" };
    if (me && i.linkedTask?.maker && i.linkedTask.makerEmployeeId !== me) return { ...line, status: "PENDING", reason: `With a colleague: ${i.linkedTask.maker.firstName}`, pendingWith: "TEAM" };
    return line;
  });

/** Finished for everyone who has it: this line is answered Done, or the shared task itself is with the checker or complete. */
const isDone = (i: PlanWithItems["items"][number]) => i.status === "DONE" || (!!i.linkedTask && FINISHED_TASK.includes(i.linkedTask.status));

function ItemsTable({ plan, withStatus }: { plan: PlanWithItems; withStatus: boolean }) {
  return (
    <Table minWidth={620}>
      <thead><tr><Th>#</Th><Th>Client</Th><Th>Task</Th><Th>Priority</Th><Th>Expected</Th>{withStatus && <><Th>Status</Th><Th>Reason</Th></>}</tr></thead>
      <tbody>
        {sortByPriority(plan.items).map((i, n) => (
          <tr key={i.id}>
            <Td className="text-xs text-muted">{n + 1}</Td>
            <Td className="font-medium">{i.clientName ?? "Internal"}{i.origin === "CARRIED" && <div><Badge tone="info">Old work</Badge></div>}{i.origin === "NEW" && <div><Badge tone="brand">New work</Badge></div>}</Td>
            <Td className="max-w-sm">{i.task}</Td>
            <Td><PriorityBadge p={i.priority} /></Td>
            <Td className="whitespace-nowrap text-xs">{i.expectedBy ? formatDate(i.expectedBy) : "—"}</Td>
            {withStatus && <><Td>{i.status ? <Badge tone={i.status === "DONE" ? "ok" : "warn"}>{STATUS_LABEL[i.status]}</Badge> : "—"}</Td><Td className="max-w-xs text-xs">{i.status && i.status !== "DONE" && i.pendingWith && <Badge tone={i.pendingWith === "CLIENT" ? "warn" : "neutral"}>{i.pendingWith === "CLIENT" ? "With the client" : "With our team"}</Badge>} {i.reason ?? ""}</Td></>}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

const CHECK_TONE: Record<CheckState, "ok" | "warn" | "danger" | "neutral"> = { SENT: "ok", LATE: "warn", MISSING: "danger", WAITING: "neutral", NOT_NEEDED: "neutral" };
function CheckBadge({ s, at }: { s: CheckState; at?: string | null }) {
  return s === "NOT_NEEDED" ? <span className="text-xs text-muted">—</span> : <Badge tone={CHECK_TONE[s]}>{CHECK_LABEL[s]}{at ? ` · ${at}` : ""}</Badge>;
}

/** Names of who has not updated first, then who has. */
function CheckList({ title, rows, which }: { title: string; rows: CheckRow[]; which: "morning" | "progress" }) {
  const of = (...s: CheckState[]) => rows.filter((r) => s.includes(r[which])).map((r) => r.name);
  const no = of("MISSING");
  const yes = of("SENT", "LATE");
  const waiting = of("WAITING");
  return (
    <section aria-label={title} className="text-sm">
      <h3 className="mb-1.5 font-medium">{title}</h3>
      {no.length > 0 && <p><Badge tone="danger">Not updated · {no.length}</Badge> {no.join(", ")}</p>}
      {waiting.length > 0 && <p className="mt-1"><Badge tone="neutral">Not yet · {waiting.length}</Badge> {waiting.join(", ")}</p>}
      {yes.length > 0 && <p className="mt-1"><Badge tone="ok">Updated · {yes.length}</Badge> {yes.join(", ")}</p>}
      {!no.length && !yes.length && !waiting.length && <p className="text-muted">Nobody at work.</p>}
    </section>
  );
}

/** The person's own day: morning plan by 10:30, then the EOD report. */
export async function MyPlanTab({ ctx, sp }: { ctx: AppContext; sp: SP }) {
  if (!ctx.employee || !plansApplyTo(ctx)) {
    return <EmptyState kind="people" title="No daily plan for you">The morning plan and EOD report are for staff who fill the timesheet{ctx.role === "OWNER" ? "; the firm owner is not asked for them" : ""}.</EmptyState>;
  }
  const tz = ctx.organization.timezone;
  const today = isoDateInTz(new Date(), tz);
  const iso = typeof sp.date === "string" && ISO.test(sp.date) ? sp.date : today;
  const me = ctx.employee.id;
  // Open tasks given to the person join today's plan by themselves (to-do list with Start / Stop).
  if (iso === today) await syncAssignedTasks(ctx);
  const [v, clients, leads, logged] = await Promise.all([
    dayView(ctx, me, iso),
    ownWorkClientOptions(ctx, dateOnly(iso)),
    leadsOf([me]),
    prisma.timesheetEntry.aggregate({ where: { employeeId: me, workDate: dateOnly(iso) }, _count: true, _sum: { approxMinutes: true } }),
  ]);
  const leadNames = (await prisma.employee.findMany({ where: { id: { in: leads.get(me) ?? [] } }, select: { firstName: true, lastName: true } })).map(nameOf);
  const now = new Date();
  const plan = v.plan;
  // Order of work from the lead (P1, P2 …), escalated tasks and the post-lunch review (client, 21 Dec 2026).
  const [ranks, escalated, midday] = await Promise.all([taskRanks(ctx.organization.id, [me]), escalatedTaskIds((plan?.items ?? []).flatMap((i) => (i.taskId ? [i.taskId] : []))), myMiddayReview(me, iso)]);
  const rankOf = (i: { id: string; taskId: string | null }) => (iso === today ? rankOfLine(ranks, me, i) : undefined);
  const lines = (eodOf?: string) => toLines(plan, eodOf, eodOf ? me : undefined, rankOf);
  const eodFiled = !!plan?.eodSubmittedAt;
  // The 2 pm progress update (client, 23 Dec 2026, S.No. 208).
  const times = iso === today && iso >= PLAN_CHECKS_FROM ? await checkTimes(ctx.organization.id, tz, iso) : null;
  const askProgress = !!times && now >= times.progressOpens && !eodFiled && !!plan?.items.length;
  const submitted = !!plan?.planSubmittedAt;
  const future = iso > today;
  const dayHref = (d: string) => `/app/timesheet?tab=plan&date=${d}`;
  const carryLines: EditorLine[] = v.carry.map((c) => ({ ...c, note: `From ${formatDate(dateOnly(c.from))}${c.lastStatus ? ` · ${STATUS_LABEL[c.lastStatus]}` : " · not reported"}${c.lastReason ? `: ${c.lastReason}` : ""}` }));
  const planLines = [...carryLines, ...lines()];

  type Item = NonNullable<typeof plan>["items"][number];
  /** The number of a group: its first open line. */
  const firstRank = (items: Item[]) => items.filter((i) => !isDone(i)).map(rankOf).filter((n): n is number => !!n).sort((a, b) => a - b)[0];
  const row = (i: Item) => {
              // Compliance task: its work step can be moved from here (it feeds the Trackers). Bill: mark it paid here.
              const steps = i.linkedTask ? stageProgress(i.linkedTask.workflowCode, i.linkedTask.stageNo) : null;
              const stepOpen = !!steps && ["ASSIGNED", "IN_PROGRESS", "CHANGES_REQUESTED", "ON_HOLD", "PENDING_REVIEW", "AWAITING_CLIENT", "AWAITING_TEAM_MEMBER", "PENDING"].includes(i.linkedTask!.status);
              const compliance = !!i.linkedTask?.complianceEntry || !!steps;
              const bill = i.utilityBillId ? i.utilityBill : null;
              const billPaid = !!i.utilityBillId && (i.status === "DONE" || !bill || !i.billDueDate || bill.nextDueDate?.getTime() !== i.billDueDate.getTime());
              return (
              <li key={i.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 ${i.startedAt || isDone(i) ? "bg-ok-bg/60" : ""}`}>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {!isDone(i) && rankOf(i) && <span className="mr-1.5 align-middle"><PBadge n={rankOf(i)} /></span>}
                    {i.taskId ? <Link href={`/app/tasks/${i.taskId}`} className="hover:underline">{i.task}</Link> : i.utilityBillId ? <Link href={`/app/trackers/utility-bills/${i.utilityBillId}`} className="hover:underline">{i.task}</Link> : i.debtor ? <Link href={`/app/dues/${i.debtor.clientId}`} className="hover:underline">{i.task}</Link> : i.task}
                    {i.taskId && <span className="ml-1.5 align-middle"><Badge tone={compliance ? "info" : "brand"}>{compliance ? "Compliance" : "Task"}</Badge></span>}
                    {i.utilityBillId && <span className="ml-1.5 align-middle"><Badge tone="info">Utility bill</Badge></span>}
                    {i.debtorId && <span className="ml-1.5 align-middle"><Badge tone="info">Debtor</Badge></span>}
                    {i.priority && i.priority !== "MEDIUM" && <span className="ml-1.5 align-middle"><PriorityBadge p={i.priority} /></span>}
                    {isDone(i) && <span className="ml-1.5 align-middle"><Badge tone="ok">{i.utilityBillId ? "Paid" : "Done"}</Badge></span>}
                  </p>
                  <p className="text-xs text-muted">
                    {i.utilityBillId ? (i.billDueDate ? `Last date ${formatDate(i.billDueDate)}` : "Utility bill") : (i.clientName ?? "Office / Other")}
                    {!i.utilityBillId && i.expectedBy ? ` · expected ${formatDate(i.expectedBy)}` : ""}
                    {steps && <> · <span className="text-ink">{steps.label}</span></>}
                    {compliance && i.linkedTask?.maker && i.linkedTask.makerEmployeeId !== me && <> · maker {i.linkedTask.maker.firstName}</>}
                    {i.linkedTask?.status === "PENDING_REVIEW" && i.linkedTask.checkerEmployeeId === me && <> · <Link href="/app/tasks?scope=review&state=all" className="font-medium text-brand-700 hover:underline">waiting for your review</Link></>}
                    {i.taskId && !isDone(i) && i.linkedTask?.status !== "PENDING_REVIEW" && (escalated.has(i.taskId) ? <> · <Link href={`/app/tasks/${i.taskId}#escalate`} className="font-medium text-warn hover:underline">Escalated, waiting for a decision</Link></> : !compliance && !ctx.viewOnly && <> · <Link href={`/app/tasks/${i.taskId}?escalate=1#escalate`} className="font-medium text-brand-700 hover:underline">Can&apos;t do it?</Link></>)}
                  </p>
                  {i.debtor && !isDone(i) && <Link href={`/app/dues/${i.debtor.clientId}`} className="mt-1.5 inline-block text-xs font-medium text-brand-700 hover:underline">Log the client&apos;s answer and the next date: that closes this line</Link>}
                  {steps && stepOpen && !isDone(i) && (
                    <details className="mt-1.5">
                      <summary className="cursor-pointer text-xs font-medium text-brand-700">Update status (work step)</summary>
                      <div className="mt-2 rounded-md border border-line bg-paper p-3"><PlanStepForm action={setTaskStageAction.bind(null, i.taskId!)} stages={steps.workflow.stages} current={steps.stageNo} needs={i.linkedTask?.complianceEntry && !i.linkedTask.complianceEntry.filingReference ? referenceLabel(i.linkedTask.complianceEntry.item?.code) : null} filedAt={filedStage(i.linkedTask?.workflowCode)} /></div>
                    </details>
                  )}
                  {bill && !billPaid && (
                    <details className="mt-1.5">
                      <summary className="cursor-pointer text-xs font-medium text-brand-700">Mark paid</summary>
                      <div className="mt-2 rounded-md border border-line bg-paper p-3"><PayForm action={payBillAction} billId={i.utilityBillId!} today={today} amount={bill.usualAmount != null ? String(Number(bill.usualAmount)) : undefined} compact /></div>
                    </details>
                  )}
                </div>
                <span className={`text-sm ${i.startedAt ? "font-semibold text-ok" : "text-muted"}`}>
                  {i.startedAt ? "● " : ""}<Elapsed since={i.startedAt ? i.startedAt.toISOString() : null} base={i.workedMinutes} />
                </span>
                <span className="flex gap-1.5">
                  {i.startedAt ? (
                    <>
                      <ActionButton action={stopTodoAction.bind(null, i.id, false)}><Pause className="size-3.5" aria-hidden /> Pause</ActionButton>
                      {!i.utilityBillId && !i.debtorId && <ActionButton variant="primary" action={stopTodoAction.bind(null, i.id, true)}><Check className="size-3.5" aria-hidden /> Done</ActionButton>}
                    </>
                  ) : !isDone(i) && !(i.utilityBillId && billPaid) ? (
                    <>
                      <ActionButton variant="primary" action={startTodoAction.bind(null, i.id)}><Play className="size-3.5" aria-hidden /> {i.workedMinutes > 0 ? "Resume" : "Start"}</ActionButton>
                      {i.workedMinutes > 0 && !i.utilityBillId && !i.debtorId && <ActionButton action={stopTodoAction.bind(null, i.id, true)}><Check className="size-3.5" aria-hidden /> Done</ActionButton>}
                    </>
                  ) : null}
                </span>
              </li>
              );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Link href={dayHref(toIsoDate(addDays(dateOnly(iso), -1)))} className="rounded border border-line px-2 py-1 hover:bg-subtle">← Previous day</Link>
        <strong>{formatDate(dateOnly(iso))}{iso === today && " · today"}</strong>
        <Link href={dayHref(toIsoDate(addDays(dateOnly(iso), 1)))} className="rounded border border-line px-2 py-1 hover:bg-subtle">Next day →</Link>
        <span className="ml-auto text-muted">Your Team Lead: <strong className="text-ink">{leadNames.length ? leadNames.join(", ") : "the administrators"}</strong></span>
      </div>
      {/* Short user guide (tracker S.No. 91): open by default until the plan is sent. */}
      <details open={!submitted && iso === today} className="rounded-xl border border-info/30 bg-info-bg/40 px-4 py-3 text-sm">
        <summary className="cursor-pointer font-semibold text-ink">How the morning plan works: 6 steps</summary>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-ink/90">
          <li><strong>Every morning, by {v.morningPlanBy}:</strong> under &ldquo;Morning plan&rdquo; below, add each piece of work you will do today — the client, what will be done, and when you expect to finish it. Work not finished yesterday is already carried over at the top. Tasks given to you — the compliance tasks of every client you are on the team of, and utility bills you have to pay are added by themselves; a compliance one of you finishes turns green for the whole team.</li>
          <li><strong>Press &ldquo;Send plan to my Team Lead&rdquo;.</strong> Your Team Lead sees it, may edit it and approves it. A plan sent after {v.morningPlanBy} is marked late.</li>
          <li><strong>During the day, use the To-do list:</strong> press <strong>Start</strong> on a line when you begin, <strong>Pause</strong> for a break and <strong>Resume</strong> to carry on. The time goes to your Timesheet by itself — one entry per task for the day — so you do not type it again. <strong>Done</strong> finishes the line (and sends a task for review).</li>
          <li><strong>At 2 pm: send the progress update.</strong> After lunch you are asked how the day is going: what is done, what is pending and why. Your Team Lead sees who has and has not updated.</li>
          <li><strong>Before you leave: file the EOD report.</strong> Mark each line Done or Pending with the real reason (&ldquo;pending&rdquo; is not a reason), and add any work that was not in the plan. Pending lines come back in tomorrow&apos;s plan.</li>
          <li><strong>Fines (office rule 2):</strong> an EOD not filed the same day may still be filed the next working morning within 1 hour of marking in; after that it costs ₹{v.penalty}; a Team Lead who does not escalate a missing EOD the same day is fined too.</li>
        </ol>
        <p className="mt-2 text-xs text-muted">Full rules: <Link href="/app/rules" className="underline">Office rules</Link>.</p>
      </details>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={`Morning plan (by ${v.morningPlanBy})`} value={submitted ? formatTime(plan!.planSubmittedAt, tz) : "Not sent"} hint={submitted ? (v.planLate ? "Sent late" : "On time") : now > v.planDueBy && !future ? "Overdue: your Team Lead is told" : "Send it to your Team Lead"} icon={<Send />} tone={submitted ? (v.planLate ? "warn" : "ok") : now > v.planDueBy && !future ? "danger" : "warn"} />
        <Stat label="Team Lead" value={plan?.approvedAt ? "Approved" : submitted ? "Waiting" : "—"} hint={plan?.approvedBy ? `by ${plan.approvedBy.name}${plan.leadEditedAt ? " (with changes)" : ""}` : plan?.leadEditedAt ? "Edited by your Team Lead" : undefined} icon={<ClipboardCheck />} tone={plan?.approvedAt ? "ok" : "neutral"} />
        <Stat label="EOD report" value={eodFiled ? "Filed" : v.state === "MISSED" ? "Not filed" : v.state === "NOT_NEEDED" ? "Not needed" : "Due"} hint={eodFiled ? formatDateTime(plan!.eodSubmittedAt, tz) : v.state === "NOT_NEEDED" ? "No work day recorded" : v.deadlines.openUntil > v.deadlines.fileBy ? "Today, or within 1 h of marking in next morning" : `File by ${formatDateTime(v.deadlines.fileBy, tz)}`} icon={<AlarmClock />} tone={eodFiled ? (v.state === "FILED_LATE" ? "danger" : "ok") : v.state === "MISSED" ? "danger" : "warn"} />
        <Stat label="Daily log (detail)" value={minutesToHhmm(logged._sum.approxMinutes ?? 0)} hint={`${logged._count} entries · open the Daily Log`} href={`/app/timesheet?tab=daily&date=${iso}`} />
      </div>
      {v.fined && <Notice tone="danger">The EOD report for this day was not filed by {formatDateTime(v.deadlines.fileBy, tz)}: a fine of ₹{v.penalty} applies (office rule 2).{!eodFiled && " File it anyway so your Team Lead has the record."}</Notice>}
      {plan?.escalatedAt && <Notice tone="warn">Your Team Lead escalated this missing EOD on {formatDateTime(plan.escalatedAt, tz)}.</Notice>}
      {plan?.leadEditedAt && !eodFiled && <Notice tone="info">Your Team Lead edited this plan on {formatDateTime(plan.leadEditedAt, tz)}. The list below shows their version.</Notice>}

      {midday && <Notice tone={midday.outcome === "ATTENTION" ? "warn" : "info"}><strong>Post-lunch review: {REVIEW_LABEL[midday.outcome as ReviewOutcome].toLowerCase()}</strong> · {midday.by ?? "your Team Lead"}, {formatTime(midday.reviewedAt, tz)}{midday.remark && <>: {midday.remark}</>}</Notice>}
      {askProgress && (
        <Card title={`Progress update (${times!.label.progress} check)`} icon={<ClipboardCheck />} className="scroll-mt-24" actions={plan!.progressAt ? <Badge tone="ok">Sent {formatTime(plan!.progressAt, tz)}</Badge> : now >= times!.progress ? <Badge tone="danger">Not sent yet</Badge> : null}>
          <div id="progress" className="space-y-3 text-sm">
            <p><strong>{plan!.items.filter(isDone).length} of {plan!.items.length}</strong> done{plan!.items.some((i) => !isDone(i) && (i.startedAt || i.workedMinutes > 0)) && <> · {plan!.items.filter((i) => !isDone(i) && (i.startedAt || i.workedMinutes > 0)).length} being worked on</>}. Bring the to-do list below up to date, then send this to your Team Lead.</p>
            <ProgressForm action={progressAction} note={plan!.progressNote ?? ""} sent={!!plan!.progressAt} />
          </div>
        </Card>
      )}
      {/* Utility bills due / overdue (client, 3 Dec 2026): in the plan every morning until paid. */}
      {iso === today && <BillsToday ctx={ctx} />}
      {iso === today && !eodFiled && plan && plan.items.length > 0 && (
        <Card title="To-do list" icon={<ListTodo />} padded={false}>
          <p className="border-b border-line px-4 py-3 text-sm text-muted">
            Every line has its priority number: do <strong className="text-ink">P1</strong> first, then <strong className="text-ink">P2</strong>, <strong className="text-ink">P3</strong> … Your Team Lead can change the order. Press <strong className="text-ink">Start</strong> when you begin a task, <strong className="text-ink">Pause</strong> for a break and <strong className="text-ink">Resume</strong> to carry on: the time goes to your timesheet by itself, as one entry per task for the day with its total time (each start–pause is kept in its details) — no need to enter it again. Tasks given to you, bills to pay and yesterday&apos;s unfinished work are added here automatically. Lines of the same <strong className="text-ink">compliance</strong> for many clients are grouped: open the group to work client by client, or mark them all done at once. <strong className="text-ink">Done</strong> stops the timer, marks the line done and sends a task for review. For a <strong className="text-ink">compliance</strong> task, use &ldquo;Update status&rdquo; to record the step reached — the Trackers follow it. For a <strong className="text-ink">utility bill</strong>, &ldquo;Mark paid&rdquo; records the payment (₹0 for a nil bill).
          </p>
          <ul className="divide-y divide-line">
            {todoGroups(byRank(sortByPriority(plan.items), rankOf)).map((g) => g.items.length === 1 ? row(g.items[0]) : (
              <li key={g.key}>
                <details className="group">
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-paper">
                    <ChevronDown className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" aria-hidden />
                    <span className="min-w-0 flex-1 text-sm">
                      {firstRank(g.items) && <span className="mr-1.5 align-middle"><PBadge n={firstRank(g.items)} /></span>}<span className="font-medium">{g.title}</span> <span className="ml-1 align-middle"><Badge tone="info">Compliance · {g.items.length} clients</Badge></span>
                      <span className="block text-xs text-muted">{g.done} of {g.items.length} done{g.due ? ` · expected ${formatDate(g.due)}` : ""} · open to work client by client</span>
                    </span>
                    {g.open.length > 0 && <ActionButton action={finishTodosAction.bind(null, g.open)} confirm={`Mark all ${g.open.length} open "${g.title}" lines done and send the tasks for review?`}><CheckCheck className="size-3.5" aria-hidden /> Mark all {g.open.length} done</ActionButton>}
                  </summary>
                  <ul className="divide-y divide-line border-t border-line bg-paper/50 pl-4">{g.items.map(row)}</ul>
                </details>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {!eodFiled && (iso >= today || !submitted) && (
        <details open={!submitted} className="rounded-xl border border-line bg-surface">
          <summary className="flex cursor-pointer items-center gap-2 px-4 py-3 text-sm font-semibold">
            <Send className="size-4 text-muted" aria-hidden />
            {submitted ? `Morning plan sent at ${formatTime(plan!.planSubmittedAt, tz)} (${plan!.items.length} tasks) · change it` : future ? `Plan for ${formatDate(dateOnly(iso))}` : "Morning plan"}
          </summary>
          <div className="border-t border-line p-4">
            <p className="mb-3 text-sm text-muted">
              {submitted ? "Sending a changed plan asks your Team Lead to approve it again." : <>Enter the day&apos;s tasks — client, task and expected completion — by <strong className="text-ink">{v.morningPlanBy}</strong>. Your Team Lead can approve or edit it.</>}
              {!submitted && carryLines.length > 0 && " Work not finished on your last day is already listed as old work: keep, change or remove it."}
            </p>
            {iso < today ? <p className="text-sm text-muted">The morning plan is for today or a later day. Fill the EOD report below.</p> : (
              <PlanEditor action={savePlanAction.bind(null, iso)} mode="plan" lines={submitted ? lines() : planLines} clients={clients} today={iso}
                submitLabel={submitted ? "Send updated plan" : "Send plan to my Team Lead"} draftLabel={submitted ? undefined : "Save draft"} />
            )}
          </div>
        </details>
      )}

      {!future && (eodFiled ? (
        <Card title={`EOD report · filed ${formatDateTime(plan!.eodSubmittedAt, tz)}`} padded={false}>
          <ItemsTable plan={plan!} withStatus />
          {plan!.eodNote && <p className="border-t border-line p-3 text-sm"><span className="text-muted">Note: </span>{plan!.eodNote}</p>}
        </Card>
      ) : (iso < today || submitted || iso === today) && (
        <Card title="EOD report (your timesheet)" icon={<AlarmClock />}>
          <p className="mb-3 text-sm text-muted">
            Mark every line <strong className="text-ink">Done</strong>, <strong className="text-ink">Pending</strong> or <strong className="text-ink">Carried forward</strong>, with the reason for each one not done (your Team Lead sees it, and it is in the Exception report), and add new work you did.
            File it today, or at the latest {v.deadlines.openUntil > v.deadlines.fileBy
              ? <>the next working morning (<strong className="text-ink">{formatDate(dateOnly(v.deadlines.nextDay))}</strong>) within <strong className="text-ink">1 hour of marking in</strong></>
              : <>before <strong className="text-ink">{formatDateTime(v.deadlines.fileBy, tz)}</strong> (1 hour after you marked in)</>}; after that a ₹{v.penalty} fine applies.
          </p>
          <PlanEditor action={saveEodAction.bind(null, iso)} mode="eod" lines={submitted || plan?.items.length ? lines(iso) : planLines.map((l) => ({ ...l, status: null }))} clients={clients} today={iso} submitLabel="File EOD report" draftLabel="Save draft" note={plan?.eodNote} />
        </Card>
      ))}
    </div>
  );
}

/** The Team Lead's day: who sent a plan, approve or edit it, who filed the EOD, and what to escalate. */
export async function TeamPlansTab({ ctx, sp }: { ctx: AppContext; sp: SP }) {
  const tz = ctx.organization.timezone;
  const today = isoDateInTz(new Date(), tz);
  const iso = typeof sp.date === "string" && ISO.test(sp.date) ? sp.date : today;
  const admin = can(ctx, "org.manage");
  const mine = (await reporteeIds(ctx)).length > 0;
  const onlyMine = mine && (!admin || sp.scope !== "all");
  const [rows, escalate, policy, clients, fines] = await Promise.all([
    teamPlans(ctx, iso, onlyMine),
    toEscalate(ctx),
    getPolicy(ctx.organization.id),
    visibleClientOptions(ctx),
    finesForMonth(ctx.organization.id, tz, iso.slice(0, 7)),
  ]);
  if (!rows.length && !escalate.length && !admin) {
    return <EmptyState kind="people" title="Nobody reports to you">Plans and EOD reports appear here for the people who report to you (set on each employee&apos;s record).</EmptyState>;
  }
  const open = typeof sp.open === "string" ? rows.find((r) => r.plan?.id === sp.open) : undefined;
  // Each person's Team Lead / Manager by name (tracker S.No. 192: the column showed "—" when no plan was sent).
  const leadNames = await leadNamesOf(rows.map((r) => r.employee.id));
  const base = `/app/timesheet?tab=team-plans${onlyMine ? "" : "&scope=all"}`;
  const dayHref = (d: string) => `${base}&date=${d}`;
  const sent = rows.filter((r) => r.plan?.planSubmittedAt).length;
  const waiting = rows.filter((r) => r.plan?.planSubmittedAt && !r.plan.approvedAt).length;
  const atWork = rows.filter((r) => r.worked).length;
  const myFine = ctx.employee ? fines.get(ctx.employee.id) : undefined;
  // Who has and who has not updated at the two checks of the day (client, 23 Dec 2026, S.No. 208).
  const [checks, times] = await Promise.all([checksOf(ctx.organization.id, tz, rows.map((r) => r.employee.id), iso), checkTimes(ctx.organization.id, tz, iso)]);
  const orderOf = open && iso === today ? { list: (await ordersFor(ctx.organization.id, [open.employee.id])).get(open.employee.id) ?? [], may: !ctx.viewOnly && (await mayOrder(ctx, open.employee.id)) } : null;
  const orderEscalated = orderOf ? await escalatedTaskIds(orderOf.list.map((t) => t.taskId)) : new Set<string>();
  const ranks = new Map((orderOf?.list ?? []).map((t, i) => [t.taskId, i + 1]));
  const memberFines = rows.map((r) => ({ name: nameOf(r.employee), f: fines.get(r.employee.id) })).filter((x) => x.f?.eodMissed.length);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Link href={dayHref(toIsoDate(addDays(dateOnly(iso), -1)))} className="rounded border border-line px-2 py-1 hover:bg-subtle">← Previous day</Link>
        <strong>{formatDate(dateOnly(iso))}{iso === today && " · today"}</strong>
        {iso < today && <Link href={dayHref(toIsoDate(addDays(dateOnly(iso), 1)))} className="rounded border border-line px-2 py-1 hover:bg-subtle">Next day →</Link>}
        {admin && mine && (
          <span className="ml-auto flex gap-1 rounded-lg border border-line p-0.5 text-xs">
            <Link href={`/app/timesheet?tab=team-plans&date=${iso}`} className={`rounded-md px-2 py-1 ${onlyMine ? "bg-ink text-paper" : "hover:bg-subtle"}`}>My team</Link>
            <Link href={`/app/timesheet?tab=team-plans&scope=all&date=${iso}`} className={`rounded-md px-2 py-1 ${!onlyMine ? "bg-ink text-paper" : "hover:bg-subtle"}`}>Everyone</Link>
          </span>
        )}
      </div>

      {escalate.length > 0 && (
        <Card title={`Escalate today (${escalate.length})`} icon={<FileWarning />}>
          <p className="mb-3 text-sm text-muted">These EOD reports were not filed by the reporting time. Tell the person to update the timesheet and escalate it the same day — otherwise a ₹{policy.row.leadPenaltyRupees} fine applies to you (office rule 2).</p>
          <ul className="divide-y divide-line text-sm">
            {escalate.map((r) => (
              <li key={`${r.employee.id}|${r.date}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span><strong>{nameOf(r.employee)}</strong> · EOD for {formatDate(dateOnly(r.date))} <span className="text-xs text-muted">· escalate by {formatDateTime(r.escalateBy, tz)}</span></span>
                <ActionButton action={escalateAction.bind(null, r.employee.id, r.date)} confirm={`Escalate ${nameOf(r.employee)}'s missing EOD? They are told to update it and the administrators are informed.`}>Escalate</ActionButton>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="At work" value={atWork} hint={`of ${rows.length} in the team`} />
        <Stat label="Plans sent" value={`${sent} / ${atWork || rows.length}`} hint={`Due by ${policy.row.morningPlanBy}`} tone={sent < atWork ? "warn" : "ok"} />
        <Stat label="Waiting for your approval" value={waiting} tone={waiting ? "info" : "neutral"} href={`/app/exceptions?tab=plans&from=${iso}&to=${iso}`} />
        <Stat label="Your fines this month" value={`₹${myFine?.leadMissed.length ? myFine.leadMissed.length * policy.row.leadPenaltyRupees : 0}`} hint={myFine?.leadMissed.length ? `${myFine.leadMissed.length} missing EOD not escalated` : "Nothing missed"} icon={<IndianRupee />} tone={myFine?.leadMissed.length ? "danger" : "ok"} href={penaltiesHref({ from: `${iso.slice(0, 7)}-01`, to: iso < today ? iso : today, employee: ctx.employee?.id })} />
      </div>

      {checks.size > 0 && (
        <Card title="Checked twice a day: who has updated" icon={<ClipboardCheck />} className="scroll-mt-24">
          <div id="checks" className="grid gap-4 sm:grid-cols-2">
            <CheckList title={`${times.label.morning} · morning plan sent`} rows={[...checks.values()]} which="morning" />
            <CheckList title={`${times.label.progress} · progress updated`} rows={[...checks.values()]} which="progress" />
          </div>
        </Card>
      )}

      {open?.plan && (
        <Card title={`${nameOf(open.employee)} · plan for ${formatDate(dateOnly(iso))}`} actions={<Link href={dayHref(iso)} className="text-xs text-muted hover:text-ink">Close</Link>}>
          {open.plan.eodSubmittedAt ? (
            <><p className="mb-3 text-sm text-muted">EOD filed {formatDateTime(open.plan.eodSubmittedAt, tz)}.</p>{open.plan.planSubmittedAt && !open.plan.approvedAt && <div className="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-line bg-paper px-3 py-2 text-sm"><span>The morning plan of this day was not approved.</span><ActionButton action={approvePlanAction.bind(null, open.plan.id)}>Approve plan</ActionButton></div>}<ItemsTable plan={open.plan} withStatus />{open.plan.eodNote && <p className="mt-3 text-sm"><span className="text-muted">Note: </span>{open.plan.eodNote}</p>}</>
          ) : (
            <>
              <p className="mb-3 text-sm text-muted">Sent {formatDateTime(open.plan.planSubmittedAt, tz)}{open.planLate ? " (late)" : ""}. Change any line and approve, or approve it as it is. The team member is notified.</p>
              <PlanEditor action={leadPlanAction.bind(null, open.plan.id)} mode="lead" lines={toLines(open.plan, undefined, undefined, (i) => ranks.get(i.taskId ?? `l:${i.id}`))} clients={clients} today={iso} submitLabel="Save changes & approve"
                extraButtons={[{ intent: "approve", label: "Approve as sent" }, { intent: "edit", label: "Save changes only", variant: "ghost" }]} />
              {orderOf && orderOf.list.length > 0 && (
                <section aria-label="Order of work" className="mt-6 overflow-hidden rounded-lg border border-line">
                  <p className="border-b border-line bg-paper px-4 py-2.5 text-sm"><strong>Order of work of {open.employee.firstName}</strong> <span className="text-muted">· type a priority number or use the arrows</span></p>
                  <OrderList list={orderOf.list} employeeId={open.employee.id} tz={tz} escalated={orderEscalated} readOnly={!orderOf.may} />
                </section>
              )}
            </>
          )}
        </Card>
      )}

      <Card title="Plans & EOD reports" padded={false}>
        {rows.length === 0 ? <p className="p-4 text-sm text-muted">Nobody in this view.</p> : (
          <Table minWidth={980}>
            <thead><tr><Th>Team member</Th><Th>Team Lead / Manager</Th><Th>Attendance</Th><Th>Morning plan</Th><Th>Plan approval</Th><Th>{times.label.progress} update</Th><Th>EOD report</Th><Th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.employee.id}>
                  <Td className="font-medium">{nameOf(r.employee)}</Td>
                  <Td className="text-xs">{leadNames.get(r.employee.id) || <span className="text-warn">Not set</span>}</Td>
                  <Td className="text-xs">{r.attendance ? r.attendance.replace("_", " ").toLowerCase() : "not marked"}</Td>
                  <Td>{r.plan?.planSubmittedAt ? <><Badge tone={r.planLate ? "warn" : "ok"}>{r.planLate ? "Late" : "On time"} · {formatTime(r.plan.planSubmittedAt, tz)}</Badge><div className="text-xs text-muted">{r.plan.items.length} tasks</div></> : r.worked ? <Badge tone="danger">Missing</Badge> : <span className="text-xs text-muted">—</span>}</Td>
                  <Td>
                    {r.plan?.approvedAt ? <Badge tone="ok">Approved</Badge> : r.plan?.planSubmittedAt ? (
                      <ActionButton action={approvePlanAction.bind(null, r.plan.id)}>Approve</ActionButton>
                    ) : <span className="text-xs text-muted">No plan sent</span>}
                  </Td>
                  <Td><CheckBadge s={checks.get(r.employee.id)?.progress ?? "NOT_NEEDED"} at={checks.get(r.employee.id)?.progressAt ? formatTime(checks.get(r.employee.id)!.progressAt, tz) : null} />{checks.get(r.employee.id)?.note && <div className="mt-1 max-w-56 text-xs text-muted">{checks.get(r.employee.id)!.note}</div>}</Td>
                  <Td><EodBadge state={r.state} />{r.state === "DUE" && <div className="text-xs text-muted">{r.openUntil > r.fileBy ? "within 1 h of next mark-in" : `by ${formatDateTime(r.fileBy, tz)}`}</div>}{r.plan?.escalatedAt && <div className="text-xs text-muted">Escalated {formatDateTime(r.plan.escalatedAt, tz)}</div>}</Td>
                  <Td>{r.plan?.items.length ? <Link href={`${dayHref(iso)}&open=${r.plan.id}`} className="whitespace-nowrap text-sm font-medium text-brand-700 hover:underline">{r.plan.eodSubmittedAt ? "View EOD" : "Open plan"}</Link> : null}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {memberFines.length > 0 && (
        <Card title={`EOD fines this month (₹${policy.row.eodPenaltyRupees} each)`} padded={false} actions={<Link href={penaltiesHref({ from: `${iso.slice(0, 7)}-01`, to: today, kind: "EOD" })} className="text-xs font-medium text-brand-700 hover:underline">All penalties</Link>}>
          <Table minWidth={480}>
            <thead><tr><Th>Team member</Th><Th>Days not filed in time</Th><Th>Fine</Th></tr></thead>
            <tbody>
              {memberFines.map((m) => (
                <tr key={m.name}><Td className="font-medium">{m.name}</Td><Td className="text-xs">{m.f!.eodMissed.map((d) => formatDate(dateOnly(d))).join(", ")}</Td><Td>₹{m.f!.eodMissed.length * policy.row.eodPenaltyRupees}</Td></tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}
