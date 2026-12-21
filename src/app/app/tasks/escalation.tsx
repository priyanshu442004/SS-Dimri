import Link from "next/link";
import { dateTimeLocalInTz, formatDateTime } from "@/lib/dates";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { mayCallOff, type EscalationRow } from "@/lib/services/task-escalations";
import { Badge } from "@/components/ui";
import { decideEscalationAction } from "./actions";
import { EscalationDecisionForm } from "./escalation-forms";

type Option = { value: string; label: string; level?: string | null };
const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

/**
 * One escalated task as its decider sees it (client, 21 Dec 2026): who, which task, the reason, the person
 * suggested, and what to do about it. The same block is on the task and in Notifications → Requests.
 */
export function EscalationDecision({ ctx, e, people, onTask = false }: { ctx: AppContext; e: EscalationRow; people: Option[]; onTask?: boolean }) {
  const tz = ctx.organization.timezone;
  return (
    <div className="text-sm">
      <p className="font-medium">
        {nameOf(e.employee)} can&apos;t do {onTask ? "this task" : <Link href={`/app/tasks/${e.taskId}`} className="text-brand-700 hover:underline">{e.task.title}</Link>}
      </p>
      <p className="mt-0.5 text-xs text-muted">
        {[e.task.client?.tradeName, e.task.dueAt && `due ${formatDateTime(e.task.dueAt, tz)}`, `sent ${formatDateTime(e.createdAt, tz)}`].filter(Boolean).join(" · ")}
        {e.sentTo && e.sentTo.id !== ctx.user.id && ` · to ${e.sentTo.name}`}
        {e.task.isAsap && <span className="ml-1.5"><Badge tone="danger">Urgent</Badge></span>}
      </p>
      <p className="mt-2 whitespace-pre-wrap rounded-md border-l-4 border-warn bg-warn-bg px-3 py-2"><span className="block text-xs font-medium text-muted">Reason</span>{e.reason}</p>
      {e.suggested && <p className="mt-2">Suggests <strong>{nameOf(e.suggested)}</strong> instead.</p>}
      <div className="mt-3">
        <EscalationDecisionForm
          action={decideEscalationAction.bind(null, e.id)}
          people={people.filter((p) => p.value !== e.employeeId)}
          raiser={e.employee.firstName}
          suggested={e.suggested ? { id: e.suggested.id, name: nameOf(e.suggested) } : null}
          now={dateTimeLocalInTz(new Date(), tz)}
          mayCallOff={mayCallOff(ctx, e.task)}
          orderLink={can(ctx, "tasks.review") ? `/app/tasks?scope=order&person=${e.employeeId}` : null}
        />
      </div>
    </div>
  );
}
