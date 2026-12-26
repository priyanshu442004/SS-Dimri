import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { clientNameWhere } from "./text-search";
import { prisma } from "@/lib/db";
import { zonedDateTime } from "@/lib/dates";
import { employeeScope } from "@/lib/hierarchy";
import { workflowFor } from "@/lib/domain/compliance-workflows";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import {
  evidenceOf, monthDays, opensOnMonth, stepCells, tabOf, trackerStatus, TRACKER_STATUS_ORDER, workflowsOfTab, type CellState, type TrackerStatus,
} from "@/lib/domain/trackers";
import type { AppContext } from "@/lib/session";
import { taskScope } from "./tasks";
import { addDays, todayDateOnly, toIsoDate } from "@/lib/dates";
import { automaticWithoutDate, planOccurrences, startDateLabel } from "@/lib/domain/compliance-schedule";
import { resolveComplianceTeam } from "@/lib/domain/compliance-team";
import { clientScope } from "./clients";
import { extensionMap, holidaySet, loadRules, stateCodeOf } from "./compliance-rules";
import { loginInfo, mayRevealFor, type LoginInfo } from "./portal-logins";
import { filedStage, referenceLabel, type PortalKey } from "@/lib/domain/tracker-registers";
import { teamsOf, type MissingPick } from "./compliance-autotasks";

// Trackers menu (tracker S.No. 133): each tab lists the tasks of its work steps the person may see (the
// hierarchy rule of taskScope: firm for Owner / Admin, a lead's line, else one's own), with tiles per
// status and the client × step matrix. The status is read from the task — nobody types it in.

export type TrackerFilters = { tab?: string; view?: string; show?: string; workflow?: string; item?: string; month?: string; /** "All months" chosen; without a month or this, the current month is shown. */ allMonths?: boolean; owner?: string; q?: string; status?: string; step?: number };

export type TrackerRow = {
  /** Task rows: the task; rows of a period whose task is not created yet (client video, 18 Dec 2026): null. */
  key: string; taskId: string | null; pick: MissingPick | null; taskDate: Date | null;
  /** The return / compliance itself ("GSTR-1 (monthly)"), so 3B, PMT-06 and CMP-08 are told apart. */
  returnName: string | null;
  title: string; clientId: string | null; client: string; gstin: string | null; period: string | null;
  due: Date | null; status: TrackerStatus; stageNo: number; open: boolean; cells: CellState[]; stepLabel: string; maker: string | null; filedOn: Date | null; evidence: string | null;
  /** A return: its ARN and filing date can be typed in the tracker, also when its task is closed. */
  canReference: boolean;
  /** The number it still lacks ("ARN"), what that number is called, and the step that files it. */
  needs?: string | null; refLabel?: string | null; filedAt?: number | null;
  /** Login of the portal the work is done on, and the coordinator from the Team allocation (S.No. 214, 227). */
  login?: LoginInfo | null; reveal?: boolean; coordinator?: string | null;
};
/** Portal of the matrix rows, by their work steps. */
const portalOfWorkflow = (code: string): PortalKey => (/^WF_(TDS|TAN)/.test(code) ? "traces" : /^WF_(ITR|ADVTAX|AUDIT|TAXAUDIT|PAN)/.test(code) ? "incomeTax" : /^WF_(ROC|KYC)/.test(code) ? "mca" : "gst");
const departmentOfWorkflow = (code: string) => (/^WF_TDS/.test(code) ? "TDS" : /^WF_(ITR|ADVTAX|AUDIT|TAXAUDIT|PAN|TAN)/.test(code) ? "Income Tax" : /^WF_(ROC|KYC)/.test(code) ? "ROC" : "GST");

/** Adds the login and the coordinator to the rows shown. */
async function withPeople(ctx: AppContext, rows: (TrackerRow & { code: string })[]) {
  const ids = [...new Set(rows.map((r) => r.clientId).filter((x): x is string => !!x))];
  if (!ids.length) return;
  const [logins, reveal, teams] = await Promise.all([loginInfo(ids), mayRevealFor(ctx, ids), teamsOf(ctx.organization.id, ids, todayDateOnly(ctx.organization.timezone))]);
  const makers = new Map<TrackerRow, string>();
  for (const r of rows) {
    if (!r.clientId) continue;
    r.login = logins.get(r.clientId)?.[portalOfWorkflow(r.code)] ?? null;
    r.reveal = reveal.has(r.clientId);
    const id = resolveComplianceTeam(teams.get(r.clientId) ?? [], departmentOfWorkflow(r.code), {}).makerId;
    if (id) makers.set(r, id);
  }
  const names = new Map((await prisma.employee.findMany({ where: { id: { in: [...new Set(makers.values())] } }, select: { id: true, firstName: true, lastName: true } })).map((e) => [e.id, `${e.firstName} ${e.lastName ?? ""}`.trim()]));
  for (const [r, id] of makers) r.coordinator = names.get(id) ?? null;
}

/**
 * `thisMonth` ("2026-12"): the page opens on the work due this month (client, 26 Dec 2026: older months were mixed
 * in). Links to one work step or one status-less return count every month, as does "All months" (month=all).
 */
export function parseTrackerFilters(sp: Record<string, string | string[] | undefined>, thisMonth?: string): Required<Pick<TrackerFilters, "tab">> & TrackerFilters {
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const chosen = /^\d{4}-\d{2}$/.test(s("month")) ? s("month") : undefined;
  const month = chosen ?? (s("month") !== "all" && !s("step") && thisMonth && opensOnMonth(s("tab")) ? thisMonth : undefined);
  return {
    tab: tabOf(s("tab")).key, view: s("view") === "apply" ? "apply" : undefined, show: ["yes", "no"].includes(s("show")) ? s("show") : undefined, workflow: s("workflow") || undefined, item: /^[0-9a-f-]{36}$/i.test(s("item")) ? s("item") : undefined, month, allMonths: !month || undefined,
    owner: /^[0-9a-f-]{36}$/i.test(s("owner")) ? s("owner") : undefined, q: s("q").slice(0, 80) || undefined,
    status: (TRACKER_STATUS_ORDER as string[]).includes(s("status")) ? s("status") : undefined,
    step: /^\d{1,2}$/.test(s("step")) && Number(s("step")) > 0 ? Number(s("step")) : undefined,
  };
}

export async function trackerView(ctx: AppContext, f: TrackerFilters, paging?: { page: number; size: number }) {
  const tab = tabOf(f.tab);
  const workflows = workflowsOfTab(tab.key);
  const organizationId = ctx.organization.id;
  const tz = ctx.organization.timezone;
  // The returns of this tab the firm's clients have (GSTR-1, GSTR-3B, PMT-06 …): the client looks for a return, not a workflow.
  const [rules, usedRows, nameWhere] = await Promise.all([
    loadRules(organizationId),
    prisma.clientCompliance.groupBy({ by: ["complianceItemId"], where: { client: { organizationId, status: "ACTIVE" } }, _count: { _all: true } }),
    f.q ? clientNameWhere(organizationId, f.q) : null,
  ]);
  const codes0 = new Set(workflows.map((w) => w.code));
  const used = new Map(usedRows.map((r) => [r.complianceItemId, r._count._all]));
  // Every return of the tab, also one no client has yet (GST appeal, refund …): its clients are ticked from here.
  const items = [...rules.values()]
    .filter((r) => r.workflowCode && codes0.has(r.workflowCode) && !r.isFirmOnly)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  const item = items.find((i) => i.itemId === f.item) ?? null;
  const wf = (item ? workflows.find((w) => w.code === item.workflowCode) : workflows.find((w) => w.code === f.workflow)) ?? null;
  const codes = wf ? [wf.code] : workflows.map((w) => w.code);
  const now = new Date();
  const nextMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; };
  // A return belongs to the month its own due date falls in. Its task may carry a later date: a task made after
  // the due date is due the day it was made (client video, 24 Dec 2026: October returns showed under December).
  const monthRange = f.month ? { gte: zonedDateTime(`${f.month}-01`, 0, tz), lt: zonedDateTime(`${nextMonth(f.month)}-01`, 0, tz) } : null;
  const clientQ = f.q ? {
    OR: [
      { tradeName: { contains: f.q, mode: "insensitive" as const } },
      ...(nameWhere ? [nameWhere] : []),
      { pan: { contains: f.q.toUpperCase() } },
      { gstRegistrations: { some: { gstin: { contains: f.q.toUpperCase() } } } },
    ],
  } satisfies Prisma.ClientWhereInput : null;
  const inTab: Prisma.TaskWhereInput = {
    AND: [
      taskScope(ctx),
      { workflowCode: { in: codes }, status: { not: "CANCELLED" } },
      // The Compliance category: tasks that belong to a client's compliance (from the rules or a compliance row).
      tab.key === "compliance" ? { complianceEntry: { isNot: null } } : {},
      item ? { complianceEntry: { complianceItemId: item.itemId } } : {},
      f.owner ? { OR: [{ makerEmployeeId: f.owner }, { assignments: { some: { employeeId: f.owner, removedAt: null } } }] } : {},
      f.q && clientQ ? { OR: [{ title: { contains: f.q, mode: "insensitive" } }, { client: clientQ }] } : {},
    ],
  };
  const where: Prisma.TaskWhereInput = monthRange ? { AND: [inTab, { OR: [{ complianceEntry: { dueDate: monthDays(f.month!) } }, { complianceEntry: null, dueAt: monthRange }] }] } : inTab;
  const [tasks, missingOnes, earlier] = codes.length ? await Promise.all([prisma.task.findMany({
    where,
    take: 3000,
    orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
    select: {
      id: true, title: true, workflowCode: true, stageNo: true, stageUpdatedAt: true, createdAt: true, status: true, dueAt: true, completedAt: true,
      client: { select: { id: true, tradeName: true, gstRegistrations: { orderBy: { createdAt: "asc" }, take: 1, select: { gstin: true } } } },
      maker: { select: { firstName: true, lastName: true } },
      complianceEntry: { select: { complianceItemId: true, periodKey: true, periodLabel: true, dueDate: true, internalDueDate: true, actionTakenOn: true, filingReference: true, filedOn: true, item: { select: { name: true, code: true } } } },
      notice: { select: { reference: true } },
    },
  }),
  missingRows(ctx, { rules: items.filter((i) => used.has(i.itemId) && (!item || i.itemId === item.itemId)), codes, month: f.month, owner: f.owner, clientQ, tasks: [] }),
  // Still open from the months before the one shown: said in one line, not mixed into the list.
  monthRange ? prisma.task.count({ where: { AND: [inTab, { status: { in: OPEN_STATUSES } }, { OR: [{ complianceEntry: { dueDate: { lt: monthDays(f.month!).gte } } }, { complianceEntry: null, dueAt: { lt: monthRange.gte } }] }] } }) : 0,
  ]) : [[], [], 0];

  // Filed on / ARN: the step note saved when the work reached a "Filed" step.
  const filedSteps = new Map<string, number>();
  for (const w of workflows) filedSteps.set(w.code, w.stages.findIndex((s) => s.status === "FILED") + 1);
  const filedActs = tasks.length ? await prisma.taskActivity.findMany({
    where: { taskId: { in: tasks.map((t) => t.id) }, note: { startsWith: "Step " } },
    orderBy: { createdAt: "asc" },
    select: { taskId: true, toValue: true, note: true, createdAt: true },
  }) : [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const filed = new Map<string, { at: Date; evidence: string | null }>();
  for (const a of filedActs) {
    const t = byId.get(a.taskId);
    const at = filedSteps.get(t?.workflowCode ?? "") ?? 0;
    if (at > 0 && Number(a.toValue) === at) filed.set(a.taskId, { at: a.createdAt, evidence: evidenceOf(a.note) });
  }

  const all: (TrackerRow & { code: string })[] = tasks.map((t) => {
    const input = { ...t, internalDue: t.complianceEntry?.internalDueDate ? zonedDateTime(t.complianceEntry.internalDueDate.toISOString().slice(0, 10), 24 * 60 - 1, tz) : null };
    const w = workflowFor(t.workflowCode)!;
    const n = Math.max(0, Math.min(t.stageNo, w.stages.length));
    return {
      code: t.workflowCode!, key: t.id, taskId: t.id, pick: null, taskDate: null, returnName: t.complianceEntry?.item?.name ?? null,
      title: t.title, clientId: t.client?.id ?? null, client: t.client?.tradeName ?? "The firm", gstin: t.client?.gstRegistrations[0]?.gstin ?? null,
      period: t.complianceEntry?.periodLabel ?? t.notice?.reference ?? null, due: t.complianceEntry?.dueDate ?? t.dueAt, status: trackerStatus(input, now), cells: stepCells(input, now),
      stageNo: n, open: OPEN_STATUSES.includes(t.status),
      stepLabel: t.status === "COMPLETED" ? "Closed" : n ? `Step ${n} of ${w.stages.length}: ${w.stages[n - 1].name}` : "Not started",
      maker: t.maker ? `${t.maker.firstName} ${t.maker.lastName ?? ""}`.trim() : null,
      needs: t.complianceEntry && !t.complianceEntry.filingReference ? referenceLabel(t.complianceEntry.item?.code) : null, refLabel: referenceLabel(t.complianceEntry?.item?.code), filedAt: filedStage(t.workflowCode),
      canReference: !!t.complianceEntry, filedOn: t.complianceEntry?.filedOn ?? filed.get(t.id)?.at ?? t.complianceEntry?.actionTakenOn ?? (t.status === "COMPLETED" ? t.completedAt : null), evidence: t.complianceEntry?.filingReference ?? filed.get(t.id)?.evidence ?? null,
    };
  });
  all.push(...missingOnes);
  all.sort((a, b) => (a.due?.getTime() ?? Infinity) - (b.due?.getTime() ?? Infinity) || a.client.localeCompare(b.client));

  const counts = Object.fromEntries(TRACKER_STATUS_ORDER.map((s) => [s, all.filter((r) => r.status === s).length])) as Record<TrackerStatus, number>;
  // Home screen step buttons: the open tasks waiting at that step (the step before it is done).
  const rows = all.filter((r) => (!f.status || r.status === f.status) && (!f.step || (r.taskId && r.open && r.stageNo === f.step - 1)));
  // The matrix needs one set of steps: the chosen workflow, or each workflow of the tab in turn.
  const ordered = (wf ? [wf] : workflows).flatMap((w) => rows.filter((r) => r.code === w.code));
  // One page at a time: people and logins are looked up for the lines shown only (client, 26 Dec 2026: 7–8 s to open).
  const pages = paging ? Math.max(1, Math.ceil(ordered.length / paging.size)) : 1, page = paging ? Math.min(paging.page, pages) : 1;
  const onPage = paging ? ordered.slice((page - 1) * paging.size, page * paging.size) : ordered;
  const groups = (wf ? [wf] : workflows).map((w) => ({ workflow: w, total: rows.filter((r) => r.code === w.code).length, rows: onPage.filter((r) => r.code === w.code) })).filter((g) => g.rows.length || wf);
  const missing = rows.filter((r) => r.pick).length;
  const noNumber = all.filter((r) => r.status === "done" && r.needs).length;
  await withPeople(ctx, onPage);
  return { tab, workflows, workflow: wf, items: items.map((i) => ({ id: i.itemId, name: i.name, workflowCode: i.workflowCode!, clients: used.get(i.itemId) ?? 0 })), item, counts, total: all.length, groups, rows, missing, earlier, noNumber, page, matching: ordered.length };
}

/**
 * Periods of the clients' compliances (this tab's returns) with no task yet (client video, 18 Dec 2026: "which
 * clients' GSTR-1 is pending?"). Without a first task date the rules only create tasks still ahead, so a return
 * whose due date passed before the rule ran had no row anywhere. Shown for the month chosen, else from the start
 * of last month to the end of this one (a return with nothing due then: its latest period): past its due date =
 * Overdue, else Not started (task on its task date).
 */
export async function missingRows(
  ctx: AppContext,
  o: { /** Due dates to look in, instead of a month (tracker registers). */ range?: { from: Date; to: Date }; rules: { itemId: string; workflowCode: string | null }[]; codes: string[]; month?: string; owner?: string; clientQ: Prisma.ClientWhereInput | null; tasks: { client: { id: string } | null; complianceEntry: { complianceItemId: string | null; periodKey: string | null } | null }[] },
): Promise<(TrackerRow & { code: string })[]> {
  const organizationId = ctx.organization.id;
  const ruleIds = o.rules.filter((r) => r.workflowCode && o.codes.includes(r.workflowCode)).map((r) => r.itemId);
  if (!ruleIds.length) return [];
  const today = todayDateOnly(ctx.organization.timezone);
  const iso = toIsoDate(today);
  const from = o.range ? o.range.from : o.month ? new Date(`${o.month}-01T00:00:00Z`) : new Date(`${iso.slice(0, 7)}-01T00:00:00Z`);
  if (!o.month && !o.range) from.setUTCMonth(from.getUTCMonth() - 1);
  const to = o.range ? o.range.to : new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + (o.month ? 1 : 2), 0));
  const [rules, holidays, extensions, links] = await Promise.all([
    loadRules(organizationId), holidaySet(organizationId), extensionMap(organizationId),
    prisma.clientCompliance.findMany({
      where: { complianceItemId: { in: ruleIds }, client: { AND: [clientScope(ctx), { status: "ACTIVE" }, o.clientQ ?? {}] } },
      take: 20_000,
      select: { clientId: true, complianceItemId: true, startDate: true, makerEmployeeId: true, checkerEmployeeId: true, reviewerEmployeeId: true, client: { select: { tradeName: true, gstRegistrations: { orderBy: { createdAt: "asc" }, select: { gstin: true } } } } },
    }),
  ]);
  if (!links.length) return [];
  // Every row of these returns, in or out of the person's view: a period with a row (task or by hand) is not missing.
  const entries = await prisma.complianceEntry.findMany({
    where: { organizationId, complianceItemId: { in: ruleIds }, clientId: { in: [...new Set(links.map((l) => l.clientId))] }, dueDate: { gte: addDays(from, -400), lte: addDays(to, 400) } },
    select: { clientId: true, complianceItemId: true, periodKey: true, dueDate: true },
  });
  const have = new Set(entries.flatMap((e) => [`${e.clientId}|${e.complianceItemId}|${e.periodKey ?? ""}`, `${e.clientId}|${e.complianceItemId}|due:${toIsoDate(e.dueDate)}`]));
  const teams = await teamsOf(organizationId, [...new Set(links.map((l) => l.clientId))], today);
  const out: (TrackerRow & { code: string })[] = [];
  const makerIds = new Set<string>();
  const pending: { row: TrackerRow & { code: string }; makerId: string | null }[] = [];
  for (const l of links) {
    const rule = rules.get(l.complianceItemId);
    if (!rule?.schedule || !rule.workflowCode) continue;
    const auto = automaticWithoutDate(rule.schedule, rule.isOptional);
    if (!l.startDate && !auto) continue;
    const input = { schedule: rule.schedule, startDate: l.startDate, leadDays: rule.leadDays, internalDays: rule.internalDays, holidays, stateCode: stateCodeOf(l.client), extensions: extensions.get(rule.itemId), automatic: auto };
    let occ = planOccurrences(input, from, to);
    // Quarterly / half-yearly / yearly returns with nothing due in these two months: every client of the return
    // still shows, with its latest period (client video: "TDS quarterly return — none of my clients are coming").
    if (!occ.length && !o.month && !o.range) occ = planOccurrences(input, addDays(from, -400), addDays(from, -1)).slice(-1);
    for (const oc of occ) {
      if (!oc.scheduled || (l.startDate && oc.due < l.startDate)) continue;
      if (have.has(`${l.clientId}|${rule.itemId}|${oc.key}`) || have.has(`${l.clientId}|${rule.itemId}|due:${toIsoDate(oc.due)}`) || have.has(`${l.clientId}|${rule.itemId}|due:${toIsoDate(oc.originalDue)}`)) continue;
      const team = resolveComplianceTeam(teams.get(l.clientId) ?? [], rule.department, { makerId: l.makerEmployeeId, checkerId: l.checkerEmployeeId, reviewerId: l.reviewerEmployeeId });
      if (o.owner && team.makerId !== o.owner) continue;
      if (team.makerId) makerIds.add(team.makerId);
      const overdue = oc.due < today;
      const wfl = workflowFor(rule.workflowCode);
      const row: TrackerRow & { code: string } = {
        code: rule.workflowCode, key: `m-${l.clientId}-${rule.itemId}-${oc.key}`, taskId: null, pick: { clientId: l.clientId, itemId: rule.itemId, key: oc.key }, taskDate: oc.taskDate,
        returnName: rule.name, title: `${rule.name} · ${oc.label}`, clientId: l.clientId, client: l.client.tradeName, gstin: l.client.gstRegistrations[0]?.gstin ?? null,
        period: oc.label, due: oc.due, status: overdue ? "overdue" : "not_started",
        cells: (wfl?.stages ?? []).map((_, i) => (i === 0 && overdue ? "overdue" : "todo")),
        stageNo: 0, open: true, stepLabel: overdue ? "No task yet — past its due date" : oc.taskDate > today ? "No task yet — created on its task date" : "No task yet",
        maker: null, canReference: false, filedOn: null, evidence: null,
      };
      pending.push({ row, makerId: team.makerId });
    }
  }
  const names = makerIds.size ? new Map((await prisma.employee.findMany({ where: { id: { in: [...makerIds] } }, select: { id: true, firstName: true, lastName: true } })).map((e) => [e.id, `${e.firstName} ${e.lastName ?? ""}`.trim()])) : new Map<string, string>();
  for (const p of pending) out.push({ ...p.row, maker: p.makerId ? names.get(p.makerId) ?? null : null });
  return out.slice(0, 3000);
}

/** People the owner filter offers: the firm, or the person's own line (hierarchy rule). */
export async function trackerOwners(ctx: AppContext) {
  const rows = await prisma.employee.findMany({
    where: { ...employeeScope(ctx), employmentStatus: { not: "EXITED" }, approvalStatus: "APPROVED" },
    select: { id: true, firstName: true, lastName: true }, orderBy: { firstName: "asc" },
  });
  return rows.map((e) => ({ value: e.id, label: `${e.firstName} ${e.lastName ?? ""}`.trim() }));
}

/**
 * Trackers → Applicable to which clients (client video, 18 Dec 2026): every active client the person may see,
 * with Yes when the return / compliance is ticked for it, else No — to set it right in one place.
 */
export async function applicabilityView(ctx: AppContext, itemId: string, f: { q?: string; show?: string }) {
  const rules = await loadRules(ctx.organization.id);
  const rule = rules.get(itemId);
  if (!rule || rule.isFirmOnly) return null;
  const q = f.q ? { OR: [{ tradeName: { contains: f.q, mode: "insensitive" as const } }, await clientNameWhere(ctx.organization.id, f.q), { pan: { contains: f.q.toUpperCase() } }, { gstRegistrations: { some: { gstin: { contains: f.q.toUpperCase() } } } }] } : {};
  const clients = await prisma.client.findMany({
    where: { AND: [clientScope(ctx), { status: "ACTIVE" }, q] },
    orderBy: { tradeName: "asc" },
    take: 2000,
    select: {
      id: true, tradeName: true, pan: true, departments: true, gstRegistrations: { orderBy: { createdAt: "asc" }, take: 1, select: { gstin: true } },
      compliances: { where: { complianceItemId: itemId }, select: { startDate: true } },
    },
  });
  const all = clients.map((c) => ({ id: c.id, name: c.tradeName, pan: c.pan, gstin: c.gstRegistrations[0]?.gstin ?? null, inDept: c.departments.includes(rule.department), yes: c.compliances.length > 0, date: c.compliances[0]?.startDate ?? null }));
  const yes = all.filter((c) => c.yes).length;
  const rows = all.filter((c) => (f.show === "yes" ? c.yes : f.show === "no" ? !c.yes : true));
  const needsDate = !!rule.schedule && !automaticWithoutDate(rule.schedule, rule.isOptional);
  return { rule: { itemId: rule.itemId, name: rule.name, department: rule.department, needsDate, dateLabel: rule.schedule ? startDateLabel(rule.schedule) : "Date" }, rows: rows.slice(0, 1000), total: all.length, yes, no: all.length - yes, capped: rows.length > 1000 };
}
