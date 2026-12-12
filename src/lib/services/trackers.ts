import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { clientNameWhere } from "./text-search";
import { prisma } from "@/lib/db";
import { zonedDateTime } from "@/lib/dates";
import { employeeScope } from "@/lib/hierarchy";
import { workflowFor } from "@/lib/domain/compliance-workflows";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import {
  evidenceOf, stepCells, tabOf, trackerStatus, TRACKER_STATUS_ORDER, workflowsOfTab, type CellState, type TrackerStatus,
} from "@/lib/domain/trackers";
import type { AppContext } from "@/lib/session";
import { taskScope } from "./tasks";

// Trackers menu (tracker S.No. 133): each tab lists the tasks of its work steps the person may see (the
// hierarchy rule of taskScope: firm for Owner / Admin, a lead's line, else one's own), with tiles per
// status and the client × step matrix. The status is read from the task — nobody types it in.

export type TrackerFilters = { tab?: string; workflow?: string; month?: string; owner?: string; q?: string; status?: string; step?: number };

export type TrackerRow = {
  taskId: string; title: string; clientId: string | null; client: string; gstin: string | null; period: string | null;
  due: Date | null; status: TrackerStatus; stageNo: number; open: boolean; cells: CellState[]; stepLabel: string; maker: string | null; filedOn: Date | null; evidence: string | null;
};

export function parseTrackerFilters(sp: Record<string, string | string[] | undefined>): Required<Pick<TrackerFilters, "tab">> & TrackerFilters {
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  return {
    tab: tabOf(s("tab")).key, workflow: s("workflow") || undefined, month: /^\d{4}-\d{2}$/.test(s("month")) ? s("month") : undefined,
    owner: /^[0-9a-f-]{36}$/i.test(s("owner")) ? s("owner") : undefined, q: s("q").slice(0, 80) || undefined,
    status: (TRACKER_STATUS_ORDER as string[]).includes(s("status")) ? s("status") : undefined,
    step: /^\d{1,2}$/.test(s("step")) && Number(s("step")) > 0 ? Number(s("step")) : undefined,
  };
}

export async function trackerView(ctx: AppContext, f: TrackerFilters) {
  const tab = tabOf(f.tab);
  const workflows = workflowsOfTab(tab.key);
  const wf = workflows.find((w) => w.code === f.workflow) ?? null;
  const codes = wf ? [wf.code] : workflows.map((w) => w.code);
  const now = new Date();
  const tz = ctx.organization.timezone;
  const nextMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; };
  const monthRange = f.month ? { gte: zonedDateTime(`${f.month}-01`, 0, tz), lt: zonedDateTime(`${nextMonth(f.month)}-01`, 0, tz) } : null;
  const where: Prisma.TaskWhereInput = {
    AND: [
      taskScope(ctx),
      { workflowCode: { in: codes }, status: { not: "CANCELLED" } },
      // The Compliance category: tasks that belong to a client's compliance (from the rules or a compliance row).
      tab.key === "compliance" ? { complianceEntry: { isNot: null } } : {},
      monthRange ? { dueAt: monthRange } : {},
      f.owner ? { OR: [{ makerEmployeeId: f.owner }, { assignments: { some: { employeeId: f.owner, removedAt: null } } }] } : {},
      f.q ? {
        OR: [
          { title: { contains: f.q, mode: "insensitive" } },
          { client: await clientNameWhere(ctx.organization.id, f.q) },
          { client: { pan: { contains: f.q.toUpperCase() } } },
          { client: { gstRegistrations: { some: { gstin: { contains: f.q.toUpperCase() } } } } },
        ],
      } : {},
    ],
  };
  const tasks = codes.length ? await prisma.task.findMany({
    where,
    take: 3000,
    orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
    select: {
      id: true, title: true, workflowCode: true, stageNo: true, stageUpdatedAt: true, createdAt: true, status: true, dueAt: true, completedAt: true,
      client: { select: { id: true, tradeName: true, gstRegistrations: { orderBy: { createdAt: "asc" }, take: 1, select: { gstin: true } } } },
      maker: { select: { firstName: true, lastName: true } },
      complianceEntry: { select: { periodLabel: true, internalDueDate: true, actionTakenOn: true } },
      notice: { select: { reference: true } },
    },
  }) : [];

  // Filed on / ARN: the step note saved when the work reached a "Filed" step.
  const filedSteps = new Map<string, number>();
  for (const w of workflows) filedSteps.set(w.code, w.stages.findIndex((s) => s.status === "FILED") + 1);
  const filedActs = tasks.length ? await prisma.taskActivity.findMany({
    where: { taskId: { in: tasks.map((t) => t.id) }, note: { startsWith: "Step " } },
    orderBy: { createdAt: "asc" },
    select: { taskId: true, toValue: true, note: true, createdAt: true },
  }) : [];
  const filed = new Map<string, { at: Date; evidence: string | null }>();
  for (const a of filedActs) {
    const t = tasks.find((x) => x.id === a.taskId);
    const at = filedSteps.get(t?.workflowCode ?? "") ?? 0;
    if (at > 0 && Number(a.toValue) === at) filed.set(a.taskId, { at: a.createdAt, evidence: evidenceOf(a.note) });
  }

  const all: (TrackerRow & { code: string })[] = tasks.map((t) => {
    const input = { ...t, internalDue: t.complianceEntry?.internalDueDate ? zonedDateTime(t.complianceEntry.internalDueDate.toISOString().slice(0, 10), 24 * 60 - 1, tz) : null };
    const w = workflowFor(t.workflowCode)!;
    const n = Math.max(0, Math.min(t.stageNo, w.stages.length));
    return {
      code: t.workflowCode!, taskId: t.id, title: t.title, clientId: t.client?.id ?? null, client: t.client?.tradeName ?? "The firm", gstin: t.client?.gstRegistrations[0]?.gstin ?? null,
      period: t.complianceEntry?.periodLabel ?? t.notice?.reference ?? null, due: t.dueAt, status: trackerStatus(input, now), cells: stepCells(input, now),
      stageNo: n, open: OPEN_STATUSES.includes(t.status),
      stepLabel: t.status === "COMPLETED" ? "Closed" : n ? `Step ${n} of ${w.stages.length}: ${w.stages[n - 1].name}` : "Not started",
      maker: t.maker ? `${t.maker.firstName} ${t.maker.lastName ?? ""}`.trim() : null,
      filedOn: filed.get(t.id)?.at ?? t.complianceEntry?.actionTakenOn ?? (t.status === "COMPLETED" ? t.completedAt : null), evidence: filed.get(t.id)?.evidence ?? null,
    };
  });
  const counts = Object.fromEntries(TRACKER_STATUS_ORDER.map((s) => [s, all.filter((r) => r.status === s).length])) as Record<TrackerStatus, number>;
  // Home screen step buttons: the open tasks waiting at that step (the step before it is done).
  const rows = all.filter((r) => (!f.status || r.status === f.status) && (!f.step || (r.open && r.stageNo === f.step - 1)));
  // The matrix needs one set of steps: the chosen workflow, or each workflow of the tab in turn.
  const groups = (wf ? [wf] : workflows).map((w) => ({ workflow: w, rows: rows.filter((r) => r.code === w.code) })).filter((g) => g.rows.length || wf);
  return { tab, workflows, workflow: wf, counts, total: all.length, groups, rows };
}

/** People the owner filter offers: the firm, or the person's own line (hierarchy rule). */
export async function trackerOwners(ctx: AppContext) {
  const rows = await prisma.employee.findMany({
    where: { ...employeeScope(ctx), employmentStatus: { not: "EXITED" }, approvalStatus: "APPROVED" },
    select: { id: true, firstName: true, lastName: true }, orderBy: { firstName: "asc" },
  });
  return rows.map((e) => ({ value: e.id, label: `${e.firstName} ${e.lastName ?? ""}`.trim() }));
}
