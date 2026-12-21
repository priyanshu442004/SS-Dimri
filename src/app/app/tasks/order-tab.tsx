import Link from "next/link";
import { ArrowDown, ArrowUp, ChevronsUp } from "lucide-react";
import { formatDateTime } from "@/lib/dates";
import { isTaskOverdue } from "@/lib/domain/derived";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { lineIds } from "@/lib/hierarchy";
import type { AppContext } from "@/lib/session";
import { escalatedTaskIds } from "@/lib/services/task-escalations";
import { ordersFor } from "@/lib/services/task-order";
import { ActionButton } from "@/components/action-button";
import { AutoSubmitSelect } from "@/components/auto-submit";
import { Badge, Card, EmptyState, LinkButton, StatusBadge } from "@/components/ui";
import { moveTaskAction } from "./actions";
import { PBadge } from "./p-badge";

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

/** Tasks → Order of work (client, 21 Dec 2026): what each person does first, second, third … set by their lead. */
export async function OrderTab({ ctx, person }: { ctx: AppContext; person: string }) {
  const admin = can(ctx, "org.manage");
  const line = admin ? null : await lineIds(ctx);
  const staff = await prisma.employee.findMany({
    where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" }, ...(line ? { id: { in: line } } : {}), ...(ctx.hiddenEmployeeIds?.length ? { NOT: { id: { in: ctx.hiddenEmployeeIds } } } : {}) },
    orderBy: { firstName: "asc" },
    select: { id: true, firstName: true, lastName: true },
  });
  const orders = await ordersFor(ctx.organization.id, staff.map((s) => s.id));
  const chosen = staff.filter((s) => (person ? s.id === person : orders.has(s.id)));
  const shown = person ? chosen : chosen.slice(0, 12);
  const escalated = await escalatedTaskIds(shown.flatMap((s) => (orders.get(s.id) ?? []).map((t) => t.taskId)));

  return (
    <div className="space-y-5">
      <form className="flex flex-wrap items-center gap-3">
        <input type="hidden" name="scope" value="order" />
        <label className="text-sm font-medium" htmlFor="order-person">Person</label>
        <AutoSubmitSelect id="order-person" name="person" defaultValue={person} className="h-10 min-w-56 rounded-md border border-line bg-surface px-2 text-sm">
          <option value="">Everyone with open tasks</option>
          {staff.map((s) => <option key={s.id} value={s.id}>{nameOf(s)}{orders.has(s.id) ? ` (${orders.get(s.id)!.length})` : ""}</option>)}
        </AutoSubmitSelect>
        <p className="text-sm text-muted">P1 is done first, then P2, P3 … When a task is finished, the next one moves up by itself. The person sees the same order in My tasks and in their to-do list.</p>
      </form>
      {shown.length === 0 ? (
        <EmptyState kind="tasks" title={person ? "Not found" : "No open tasks"}>{person ? "This person is not in your team." : "Nobody in your team has an open task."}</EmptyState>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {shown.map((s) => {
            const list = orders.get(s.id) ?? [];
            return (
              <Card key={s.id} title={`${nameOf(s)} (${list.length})`} padded={false}
                actions={!ctx.viewOnly && <LinkButton href={`/app/tasks/new?person=${s.id}`} variant="secondary">New task</LinkButton>}>
                {list.length === 0 ? <p className="p-4 text-sm text-muted">No open task.</p> : (
                  <ol className="divide-y divide-line">
                    {list.map((t, i) => (
                      <li key={t.taskId} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm">
                        <PBadge n={i + 1} />
                        <span className="min-w-0 flex-1 basis-48">
                          <Link href={`/app/tasks/${t.taskId}`} className="font-medium text-brand-700 hover:underline">{t.title}</Link>
                          <span className="block text-xs text-muted">{[t.client ?? "Internal", t.dueAt && `due ${formatDateTime(t.dueAt, ctx.organization.timezone)}`].filter(Boolean).join(" · ")}</span>
                        </span>
                        <span className="flex flex-wrap gap-1">{t.isAsap && <Badge tone="danger">Urgent</Badge>}{isTaskOverdue(t) && <StatusBadge status="OVERDUE" />}{escalated.has(t.taskId) && <Badge tone="warn">Escalated</Badge>}{t.status !== "ASSIGNED" && <StatusBadge status={t.status} />}</span>
                        <span className="flex gap-1">
                          {i > 1 && <ActionButton variant="ghost" action={moveTaskAction.bind(null, s.id, t.taskId, 1)}><ChevronsUp className="size-4" aria-hidden /><span className="sr-only">Do {t.title} first</span></ActionButton>}
                          {i > 0 && <ActionButton variant="ghost" action={moveTaskAction.bind(null, s.id, t.taskId, i)}><ArrowUp className="size-4" aria-hidden /><span className="sr-only">Move {t.title} up</span></ActionButton>}
                          {i < list.length - 1 && <ActionButton variant="ghost" action={moveTaskAction.bind(null, s.id, t.taskId, i + 2)}><ArrowDown className="size-4" aria-hidden /><span className="sr-only">Move {t.title} down</span></ActionButton>}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </Card>
            );
          })}
        </div>
      )}
      {!person && chosen.length > shown.length && <p className="text-sm text-muted">The first {shown.length} of {chosen.length} people are shown: choose a person above for the others.</p>}
    </div>
  );
}
