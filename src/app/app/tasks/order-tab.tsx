import { can } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { lineIds } from "@/lib/hierarchy";
import type { AppContext } from "@/lib/session";
import { escalatedTaskIds } from "@/lib/services/task-escalations";
import { ordersFor } from "@/lib/services/task-order";
import { AutoSubmitSelect } from "@/components/auto-submit";
import { Card, EmptyState, LinkButton } from "@/components/ui";
import { OrderList } from "./order-list";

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
          <option value="">Everyone with open work</option>
          {staff.map((s) => <option key={s.id} value={s.id}>{nameOf(s)}{orders.has(s.id) ? ` (${orders.get(s.id)!.length})` : ""}</option>)}
        </AutoSubmitSelect>
        <p className="text-sm text-muted">P1 is done first, then P2, P3 … It covers the tasks given and today&apos;s plan. Type a number or use the arrows to change it; when work is finished, the rest move up by themselves. The person sees the same numbers in My tasks and in the morning plan.</p>
      </form>
      {shown.length === 0 ? (
        <EmptyState kind="tasks" title={person ? "Not found" : "No open tasks"}>{person ? "This person is not in your team." : "Nobody in your team has an open task."}</EmptyState>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {shown.map((s) => {
            const list = orders.get(s.id) ?? [];
            return (
              <Card key={s.id} title={`${nameOf(s)} (${list.length})`} padded={false}
                actions={!ctx.viewOnly && can(ctx, "tasks.create") && <LinkButton href={`/app/tasks/new?person=${s.id}`} variant="secondary">New task</LinkButton>}>
                {list.length === 0 ? <p className="p-4 text-sm text-muted">No open task.</p> : (
                  <OrderList list={list} employeeId={s.id} tz={ctx.organization.timezone} escalated={escalated} readOnly={!!ctx.viewOnly || (!admin && s.id === ctx.employee?.id && !can(ctx, "tasks.review"))} />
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
