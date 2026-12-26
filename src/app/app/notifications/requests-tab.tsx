import type { ReactNode } from "react";
import Link from "next/link";
import type { AppContext } from "@/lib/session";
import { formatDate, hhmmToMinutes, minutesOfDayInTz, todayDateOnly, toIsoDate } from "@/lib/dates";
import { humanize, Badge, Card, EmptyState, StatusBadge } from "@/components/ui";
import { ActionButton } from "@/components/action-button";
import { KIND_LABEL } from "@/lib/services/attendance-requests";
import { cutoffFor } from "@/lib/services/mark-requests";
import { myRequestsAll, requestsToDecideAll } from "@/lib/services/requests-inbox";
import { getPolicy } from "@/lib/services/office-rules";
import { LeaveCancelDecisionForm, LeaveDecisionForm, RequestDecisionForm } from "../attendance/forms";
import { ClientHolidayDecision } from "../attendance/client-holiday";
import { FollowingCard, RouteLine } from "../attendance/request-line";
import { decideClientHolidayAction, decideLeaveAction, decideLeaveCancelAction, decideMarkRequestAction, decideRequestAction, withdrawLeaveAction } from "../attendance/actions";
import { AdvanceDecisionForm } from "../payroll/forms";
import { monthLabel } from "@/lib/services/claims";
import { earliestDeductionMonth } from "@/lib/domain/advance";
import { decideAdvanceRequestAction } from "../payroll/actions";
import { DecideResignationForm } from "../resignation/forms";
import { decideResignationAction } from "../resignation/actions";
import { ESCALATION_STATUS, accepted, type EscalationStatus } from "@/lib/domain/task-escalation";
import { taskEmployeeOptions } from "@/lib/services/lookups";
import { withdrawEscalationAction } from "../tasks/actions";
import { EscalationDecision } from "../tasks/escalation";

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const range = (a: Date, b: Date) => (a.getTime() === b.getTime() ? formatDate(a) : `${formatDate(a)} – ${formatDate(b)}`);

function Section({ title, count, href, children }: { title: string; count: number; href: string; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <Card title={`${title} (${count})`} actions={<Link href={href} className="text-xs font-medium text-brand-700 hover:underline">Open the full page</Link>}>
      <ul className="space-y-3">{children}</ul>
    </Card>
  );
}
const Item = ({ children }: { children: ReactNode }) => <li className="rounded-md border border-line p-3 text-sm">{children}</li>;

/**
 * Notifications → Requests (tracker S.No. 108): every request waiting for this person's decision, in one
 * place with approve / reject, and the person's own requests with their status. The decisions are the
 * same ones as on Attendance and Payroll (same rules, same notifications).
 */
export async function RequestsTab({ ctx }: { ctx: AppContext }) {
  const tz = ctx.organization.timezone;
  const today = toIsoDate(todayDateOnly(tz));
  const [inbox, mine, policy] = await Promise.all([requestsToDecideAll(ctx), myRequestsAll(ctx), getPolicy(ctx.organization.id)]);
  const payDay = policy.row.salaryPayDay ?? 10;
  const nowMin = minutesOfDayInTz(new Date(), tz);
  const cutoffs = new Map(await Promise.all(inbox.marks.map(async (r) => [r.id, await cutoffFor(ctx, r.employeeId, r)] as const)));
  const [y, m] = today.slice(0, 7).split("-").map(Number);
  const nextMonth = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}`;
  const when = (d: Date) => (toIsoDate(d) === today ? "Today" : formatDate(d));
  const late = inbox.attendance.filter((r) => r.kind === "LATE_ARRIVAL");
  const permissions = inbox.attendance.filter((r) => r.kind !== "LATE_ARRIVAL");

  const people = inbox.escalations.length ? await taskEmployeeOptions(ctx) : [];

  const mineCount = mine ? mine.tasks.length + mine.att.length + mine.leave.length + mine.conv.length + mine.adv.length + mine.resign.length : 0;
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="min-w-0 space-y-6">
        <h2 className="text-sm font-semibold text-ink">Waiting for your decision ({inbox.total})</h2>
        {inbox.total === 0 && <EmptyState kind="inbox" title="Nothing waiting for you">Requests from your team (late / half-day, leave, weekly off, Sunday work, mark attendance, advance, resignation) and tasks they can&apos;t do appear here to approve or reject.</EmptyState>}

        <Section title="Tasks someone can't do" count={inbox.escalations.length} href="/app/tasks?scope=assigned">
          {inbox.escalations.map((e) => (
            <Item key={e.id}><EscalationDecision ctx={ctx} e={e} people={people} /></Item>
          ))}
        </Section>

        <Section title="Please mark attendance — today" count={inbox.marks.length} href="/app/attendance?tab=requests">
          {inbox.marks.map((r) => {
            const cut = cutoffs.get(r.id) ?? policy.row.autoAbsentAt;
            const tooLate = nowMin >= hhmmToMinutes(cut);
            return (
              <Item key={r.id}>
                <p className="font-medium">{nameOf(r.employee)} · reached {r.atTime}{r.escalatedAt && <> <Badge tone="info">Sent to admin</Badge></>}</p>
                <p className="mt-1">{r.reason}</p>
                {tooLate ? <p className="mt-1 text-xs text-danger">Past {cut}: it can no longer be marked.</p>
                  : <><p className="mt-1 text-xs text-muted">Mark before {cut}.</p><div className="mt-2"><RequestDecisionForm action={decideMarkRequestAction.bind(null, r.id)} late={false} approveLabel="Mark present" rejectLabel="Don't mark" /></div></>}
              </Item>
            );
          })}
        </Section>

        <Section title="Leave requests" count={inbox.leaves.length} href="/app/attendance?tab=leave">
          {inbox.leaves.map((l) => (
            <Item key={l.id}>
              <p className="font-medium">{nameOf(l.employee)} · {range(l.fromDate, l.toDate)} · {humanize(l.leaveType)}{l.isHalfDay && ` · half day${l.halfDaySession === "SECOND" ? " (second half)" : ""}`}</p>
              {l.reason && <p className="mt-1">{l.reason}</p>}
              {!l.withIntimation && <p className="mt-1 text-xs text-warn">Asked after the reporting time</p>}
              <RouteLine r={l} clientName={l.clientId ? inbox.clientNames.get(l.clientId) : undefined} />
              <div className="mt-2"><LeaveDecisionForm action={decideLeaveAction.bind(null, l.id)} /></div>
            </Item>
          ))}
        </Section>

        <Section title="Leave cancellations" count={inbox.cancels.length} href="/app/attendance?tab=leave">
          {inbox.cancels.map((l) => (
            <Item key={l.id}>
              <p className="font-medium">{nameOf(l.employee)} · cancel leave of {range(l.fromDate, l.toDate)}</p>
              <p className="mt-1">{l.cancelReason}</p>
              <div className="mt-2"><LeaveCancelDecisionForm action={decideLeaveCancelAction.bind(null, l.id)} pastDays={toIsoDate(l.fromDate) < today} /></div>
            </Item>
          ))}
        </Section>

        <Section title="Late / half-day, leave early, overtime, weekly off, client holiday, Sunday work" count={permissions.length + late.length} href="/app/attendance?tab=requests">
          {[...permissions, ...late].map((r) => (
            <Item key={r.id}>
              <p className="font-medium">{nameOf(r.employee)} · {r.kind === "LATE_ARRIVAL" ? "Late / half day" : KIND_LABEL[r.kind as keyof typeof KIND_LABEL]} · {when(r.requestDate)}{r.atTime && (r.kind === "OVERTIME" ? ` till ${r.atTime}` : ` at ${r.atTime}`)}</p>
              {r.kind === "OVERTIME" ? <p className="mt-1 text-xs"><strong>Task:</strong> {r.task} · <strong>Why it can&apos;t wait:</strong> {r.whyNotTomorrow}</p> : <p className="mt-1">{r.reason}</p>}
              <RouteLine r={r} />
              <div className="mt-2">{r.kind === "CLIENT_HOLIDAY" ? <ClientHolidayDecision action={decideClientHolidayAction.bind(null, r.id)} /> : <RequestDecisionForm action={decideRequestAction.bind(null, r.id)} late={r.kind === "LATE_ARRIVAL"} />}</div>
            </Item>
          ))}
        </Section>

        <Section title="Resignations" count={inbox.resignations.length} href="/app/resignation">
          {inbox.resignations.map((r) => (
            <Item key={r.id}>
              <p className="font-medium">{nameOf(r.employee)} · resigned on {formatDate(r.resignedOn)} · last working day asked {formatDate(r.lastWorkingDay)}</p>
              <p className="mt-1">{r.reason}</p>
              <div className="mt-2"><DecideResignationForm action={decideResignationAction.bind(null, r.id)} lastWorkingDay={toIsoDate(r.lastWorkingDay)} /></div>
            </Item>
          ))}
        </Section>

        <Section title="Advance requests" count={inbox.advances.length} href="/app/payroll?tab=advances">
          {inbox.advances.map((r) => (
            <Item key={r.id}>
              <p className="font-medium">{nameOf(r.employee)} · {inr(Number(r.amount))} · {inr(Number(r.monthlyDeduction))} a month{r.startMonth && ` · deduct from ${monthLabel(r.startMonth)} salary`}</p>
              <p className="text-xs text-muted">{formatDate(r.createdAt)} · {r.reason}</p>
              {r.policyProblems.length ? <p className="mt-2 rounded-md bg-warn-bg px-2 py-1 text-xs text-warn">Advance policy: {r.policyProblems.join(" ")}</p> : <p className="mt-2 text-xs text-ok">Meets the advance policy.</p>}
              <div className="mt-2"><AdvanceDecisionForm action={decideAdvanceRequestAction.bind(null, r.id)} amount={Number(r.amount)} emi={Number(r.monthlyDeduction)} startMonth={r.startMonth ?? nextMonth} minMonth={earliestDeductionMonth(today, payDay)} /></div>
            </Item>
          ))}
        </Section>
      </div>

      <div className="min-w-0 space-y-6">
        <FollowingCard rows={inbox.following} tz={tz} />
        <Card title="My requests (last 45 days)">
          <div hidden={ctx.viewOnly} className={ctx.viewOnly ? "hidden" : "mb-3 flex flex-wrap gap-2 text-xs"}>
            <Link href="/app/attendance?tab=requests" className="rounded-md border border-line px-2 py-1 font-medium hover:bg-subtle">+ Late / half day, leave early, overtime, weekly off, Sunday work</Link>
            <Link href="/app/attendance?tab=leave" className="rounded-md border border-line px-2 py-1 font-medium hover:bg-subtle">+ Leave</Link>
            <Link href="/app/payroll?tab=conveyance" className="rounded-md border border-line px-2 py-1 font-medium hover:bg-subtle">+ Conveyance</Link>
            <Link href="/app/payroll#advances" className="rounded-md border border-line px-2 py-1 font-medium hover:bg-subtle">+ Advance</Link>
            {ctx.role !== "OWNER" && <Link href="/app/resignation" className="rounded-md border border-line px-2 py-1 font-medium hover:bg-subtle">+ Resignation</Link>}
          </div>
          {!mine || mineCount === 0 ? <p className="text-sm text-muted">No request in the last 45 days.</p> : (
            <ul className="divide-y divide-line text-sm">
              {mine.tasks.map((e) => (
                <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <span className="min-w-0"><span className="font-medium">Can&apos;t do a task</span> · <Link href={`/app/tasks/${e.taskId}`} className="hover:underline">{e.task.title}</Link><span className="block text-xs text-muted">{e.decidedBy && e.status !== "WITHDRAWN" ? `${e.decidedBy.name}${e.decisionNote ? `: ${e.decisionNote}` : ""}` : e.reason}</span></span>
                  <span className="flex items-center gap-1"><Badge tone={e.status === "PENDING" ? "info" : accepted(e.status as EscalationStatus) ? "ok" : e.status === "KEPT" ? "warn" : "neutral"}>{ESCALATION_STATUS[e.status as EscalationStatus]}</Badge>{e.status === "PENDING" && <ActionButton variant="ghost" action={withdrawEscalationAction.bind(null, e.id)} confirm="Take this back and do the task yourself?">Take back</ActionButton>}</span>
                </li>
              ))}
              {mine.leave.map((l) => (
                <li key={l.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <span className="min-w-0"><span className="font-medium">Leave</span> · {range(l.fromDate, l.toDate)}{l.cancelStatus === "PENDING" && <> · <Badge tone="info">Cancellation waiting</Badge></>}<span className="block text-xs text-muted">{l.decidedBy ? `${l.decidedBy.name}${l.decisionNote ? `: ${l.decisionNote}` : ""}` : l.reason ?? ""}{(l.status === "PENDING" || l.cancelStatus === "PENDING") && <span className="block">With {l.approver ? nameOf(l.approver) : "the administrators"}</span>}</span></span>
                  <span className="flex items-center gap-1"><StatusBadge status={l.status} label={l.status === "CANCELLED" && l.cancelStatus === "APPROVED" ? "Cancelled (not taken)" : l.status === "CANCELLED" ? "Withdrawn" : undefined} />{l.status === "PENDING" && <ActionButton variant="ghost" action={withdrawLeaveAction.bind(null, l.id)} confirm="Withdraw this leave request?">Withdraw</ActionButton>}</span>
                </li>
              ))}
              {mine.att.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <span className="min-w-0"><span className="font-medium">{r.kind === "LATE_ARRIVAL" ? "Late / half day" : KIND_LABEL[r.kind as keyof typeof KIND_LABEL]}</span> · {when(r.requestDate)}{r.atTime ? ` · ${r.atTime}` : ""}<span className="block text-xs text-muted">{r.decidedBy ? `${r.decidedBy.name}${r.decisionNote ? `: ${r.decisionNote}` : ""}` : r.reason ?? r.task ?? ""}{r.status === "PENDING" && <span className="block">With {r.approver ? nameOf(r.approver) : "the administrators"}</span>}</span></span>
                  <StatusBadge status={r.status} label={r.kind === "LATE_ARRIVAL" ? (r.status === "REJECTED" ? "Not accepted" : r.status === "APPROVED" ? "Accepted" : r.status === "PENDING" ? "Informed" : undefined) : undefined} />
                </li>
              ))}
              {mine.conv.map((c) => (
                <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <span className="min-w-0"><span className="font-medium">Conveyance</span> · {formatDate(c.claimDate)} · {inr(Number(c.amount))}<span className="block text-xs text-muted">{[c.client?.tradeName, c.place].filter(Boolean).join(" · ")}</span></span>
                  <StatusBadge status={c.status} label={c.status === "APPROVED" ? "In payroll" : undefined} />
                </li>
              ))}
              {mine.resign.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <span className="min-w-0"><Link href="/app/resignation" className="font-medium hover:underline">Resignation</Link> · last working day {formatDate(r.lastWorkingDay)}<span className="block text-xs text-muted">{r.decidedBy ? `${r.decidedBy.name}${r.decisionNote ? `: ${r.decisionNote}` : ""}` : r.reason}</span></span>
                  <StatusBadge status={r.status} label={r.status === "APPROVED" ? "Accepted" : r.status === "REJECTED" ? "Not accepted" : undefined} />
                </li>
              ))}
              {mine.adv.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
                  <span className="min-w-0"><span className="font-medium">Advance</span> · {inr(Number(r.amount))} · {inr(Number(r.monthlyDeduction))} a month<span className="block text-xs text-muted">{r.decidedBy ? `${r.decidedBy.name}${r.decisionNote ? `: ${r.decisionNote}` : ""}` : r.reason}</span></span>
                  <StatusBadge status={r.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
