import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { todayDateOnly } from "@/lib/dates";
import { CANCEL_REASONS, OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";

// Tasks of a compliance the client no longer has (client, 26 Dec 2026: 123 open transfer-pricing tasks though it
// applies to 2 clients). From now on they are closed when the compliance is taken off; the older ones are listed
// under Set-up checks and closed together once the firm agrees.

type Db = Prisma.TransactionClient;

/** Cancels tasks with the reason, and marks their tracker lines "Not applicable". Only open tasks, in one go. */
export async function closeTasks(tx: Db, ids: string[], actorUserId: string | null, note: string): Promise<number> {
  if (!ids.length) return 0;
  const open = await tx.task.findMany({ where: { id: { in: ids }, status: { in: OPEN_STATUSES } }, select: { id: true, status: true } });
  const live = open.map((t) => t.id);
  if (!live.length) return 0;
  await tx.task.updateMany({ where: { id: { in: live } }, data: { status: "CANCELLED", cancelReason: "REMOVED" } });
  await tx.taskActivity.createMany({ data: open.map((t) => ({ taskId: t.id, actorUserId, type: "STATUS_CHANGED" as const, fromValue: t.status, toValue: "CANCELLED", note: `${CANCEL_REASONS.REMOVED}${note ? `: ${note}` : ""}` })) });
  await tx.complianceEntry.updateMany({ where: { taskId: { in: live } }, data: { trackStatus: "NA", holdReason: note || CANCEL_REASONS.REMOVED } });
  await tx.taskEscalation.updateMany({ where: { taskId: { in: live }, status: "PENDING" }, data: { status: "WITHDRAWN", decisionNote: "The task was cancelled", decidedAt: new Date() } });
  // Not on today's to-do list any more (an EOD report already filed, and a running timer, stay).
  await tx.dailyPlanItem.deleteMany({ where: { taskId: { in: live }, startedAt: null, workedMinutes: 0, status: null, plan: { planDate: { gte: todayDateOnly() }, eodSubmittedAt: null } } });
  return live.length;
}

/** The compliances were just taken off these clients: their open tasks go too, unless the return is already filed. */
export async function closeTasksOfRemoved(tx: Db, organizationId: string, pairs: { clientId: string; complianceItemId: string }[], actorUserId: string | null): Promise<number> {
  if (!pairs.length) return 0;
  const entries = await tx.complianceEntry.findMany({
    where: { organizationId, OR: pairs.map((p) => ({ clientId: p.clientId, complianceItemId: p.complianceItemId })), filingReference: null, actionTaken: false, taskId: { not: null }, task: { status: { in: OPEN_STATUSES } } },
    select: { taskId: true },
  });
  return closeTasks(tx, entries.map((e) => e.taskId!), actorUserId, "");
}

export type RemovedTask = { id: string; title: string; status: string; dueAt: Date | null; clientId: string; client: string; code: string | null; itemId: string; compliance: string; department: string; period: string | null; due: Date; maker: string | null; stageNo: number };

/** Open tasks whose compliance is not ticked on the client any more. */
export async function removedComplianceTasks(ctx: AppContext): Promise<RemovedTask[]> {
  const rows = await prisma.$queryRaw<{ id: string; title: string; status: string; due_at: Date | null; client_id: string; client: string; code: string | null; item_id: string; compliance: string; department: string; period_label: string | null; due_date: Date; maker: string | null; stage_no: number }[]>`
    SELECT t.id, t.title, t.status::text AS status, t.due_at, c.id AS client_id, c.trade_name AS client, i.code, i.id AS item_id, i.name AS compliance, i.department, e.period_label, e.due_date,
           NULLIF(TRIM(CONCAT(m.first_name, ' ', m.last_name)), '') AS maker, t.stage_no
    FROM compliance_entries e
    JOIN tasks t ON t.id = e.task_id AND t.status NOT IN ('COMPLETED', 'CANCELLED')
    JOIN clients c ON c.id = e.client_id
    JOIN compliance_items i ON i.id = e.compliance_item_id
    LEFT JOIN employees m ON m.id = t.maker_employee_id
    WHERE e.organization_id = ${ctx.organization.id}::uuid AND e.auto_created AND e.filing_reference IS NULL
      AND NOT EXISTS (SELECT 1 FROM client_compliances cc WHERE cc.client_id = e.client_id AND cc.compliance_item_id = e.compliance_item_id)
    ORDER BY i.sort_order, c.trade_name, e.due_date`;
  return rows.map((r) => ({ id: r.id, title: r.title, status: r.status, dueAt: r.due_at, clientId: r.client_id, client: r.client, code: r.code, itemId: r.item_id, compliance: r.compliance, department: r.department, period: r.period_label, due: r.due_date, maker: r.maker, stageNo: r.stage_no }));
}

/** Closes the ticked ones together. Only tasks still on the list: a compliance ticked again in the meantime keeps its task. */
export async function closeRemovedTasks(ctx: AppContext, ids: string[], note: string): Promise<number> {
  if (!can(ctx, "org.manage")) throw new BusinessRuleError("Only an administrator closes these tasks.");
  const listed = new Set((await removedComplianceTasks(ctx)).map((t) => t.id));
  const mine = ids.filter((id) => listed.has(id));
  if (!mine.length) throw new BusinessRuleError("Tick the tasks to close first.");
  return prisma.$transaction(async (tx) => {
    const n = await closeTasks(tx, mine, ctx.user.id, note.trim().slice(0, 300));
    await audit(tx, ctx, "task.removed_compliances_closed", "organization", ctx.organization.id, { count: n, note, taskIds: mine });
    return n;
  }, { timeout: 60_000 });
}
