import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { addDays, formatDate, hhmmToMinutes, todayDateOnly, toIsoDate, zonedDateTime } from "@/lib/dates";
import { defaultAuthority, normalizeFrequency } from "@/lib/domain/compliance";
import { automaticWithoutDate, lateInternalDue, planOccurrences, type Occurrence } from "@/lib/domain/compliance-schedule";
import { resolveComplianceTeam, type TeamAllocationLite } from "@/lib/domain/compliance-team";
import { workflowFor } from "@/lib/domain/compliance-workflows";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { extensionMap, holidaySet, loadRules, stateCodeOf, type EffectiveRule } from "./compliance-rules";
import { notifyEmployees, notifyRoles } from "./notifications";

// Automatic compliance tasks (sheet "How ERP should use this"):
//  1. only the compliances chosen for a client. A first task date is optional since 12 Dec 2026: without one the
//     rule's own dates are followed (AGM / event / optional rules still wait for their date);
//  2. on the task date one task per client + compliance + period, never twice (a row added by hand for the
//     same period counts);
//  3. to the client's team (maker / checker / final reviewer). A client with no team: the task waits as "Not
//     allocated" for the administrators and team leads, and goes to the team as soon as there is one;
//  4. carrying the compliance's work steps; it shows in the compliance tracker from the day it is created.
// Runs from the 15-minute cron and after page loads, and at once for a client whose compliances were just
// saved. Periods already past their due date (when the date was entered, or today without one) are not created.
// People get one notification per run, however many tasks they received.

const BATCH_MS = 25_000;
/** The cron has no page waiting for it. */
const CRON_BATCH_MS = 90_000;
/** Tasks written at the same time. */
const PARALLEL = 4;
/** Page loads look for new tasks again after this long once nothing was left to create. */
const IDLE_INTERVAL_SECONDS = 600;
/** Days past the rule's lead time that a due date is looked for, without a first task date. */
const LOOK_AHEAD_MARGIN = 40;
const running = new Set<string>();
const lastRun = new Map<string, { at: number; pending: number }>();

export type GenerateResult = { created: number; unallocated: number; pending: number };

/** Run for a firm unless it ran in the last `minIntervalSeconds` (longer when all was done), or is running in this process. */
export async function generateIfDue(organizationId: string, minIntervalSeconds = 60): Promise<GenerateResult | null> {
  const last = lastRun.get(organizationId);
  const wait = last && !last.pending ? Math.max(minIntervalSeconds, IDLE_INTERVAL_SECONDS) : minIntervalSeconds;
  if (running.has(organizationId) || (last && Date.now() - last.at < wait * 1000)) return null;
  return generateComplianceTasks(organizationId);
}

export async function generateComplianceTasks(organizationId: string, opts: { clientId?: string; batchMs?: number } = {}): Promise<GenerateResult> {
  const lockKey = opts.clientId ? `${organizationId}:${opts.clientId}` : organizationId;
  if (running.has(lockKey)) return { created: 0, unallocated: 0, pending: 0 };
  running.add(lockKey);
  let pending = 0;
  try {
    const r = await run(organizationId, opts.batchMs ?? BATCH_MS, opts.clientId);
    pending = r.pending;
    return r;
  } finally {
    running.delete(lockKey);
    if (!opts.clientId) lastRun.set(organizationId, { at: Date.now(), pending });
  }
}

type Candidate = { link: LinkRow; rule: EffectiveRule; occ: Occurrence };
type LinkRow = Awaited<ReturnType<typeof loadLinks>>[number];

function loadLinks(organizationId: string, clientId?: string) {
  return prisma.clientCompliance.findMany({
    where: { client: { organizationId, status: "ACTIVE", ...(clientId ? { id: clientId } : {}) }, item: { schedule: { not: Prisma.DbNull }, isActive: true } },
    select: {
      id: true, clientId: true, complianceItemId: true, startDate: true, scheduledOn: true, makerEmployeeId: true, checkerEmployeeId: true, reviewerEmployeeId: true,
      client: { select: { tradeName: true, gstRegistrations: { orderBy: { createdAt: "asc" }, select: { gstin: true } } } },
    },
  });
}

async function run(organizationId: string, batchMs: number, clientId?: string): Promise<GenerateResult> {
  const started = Date.now();
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true, attendancePolicy: { select: { officeStart: true, officeEnd: true } } } });
  if (!org) return { created: 0, unallocated: 0, pending: 0 };
  const tz = org.timezone;
  const today = todayDateOnly(tz);
  await allocateWaiting(organizationId, clientId);
  const links = await loadLinks(organizationId, clientId);
  if (!links.length) return { created: 0, unallocated: 0, pending: 0 };
  const [rules, holidays, extensions] = await Promise.all([loadRules(organizationId), holidaySet(organizationId), extensionMap(organizationId)]);

  // Occurrences whose task date has come, due on or after the day the date was entered.
  // Without a date, the same rule gives every client (of the same GST state) the same dates: worked out once.
  const candidates: Candidate[] = [];
  const byRule = new Map<string, Occurrence[]>();
  for (const link of links) {
    const rule = rules.get(link.complianceItemId);
    if (!rule?.schedule || !rule.autoTasks || rule.isFirmOnly) continue;
    const input = { schedule: rule.schedule, startDate: link.startDate, leadDays: rule.leadDays, internalDays: rule.internalDays, holidays, stateCode: stateCodeOf(link.client), extensions: extensions.get(rule.itemId) };
    let occ: Occurrence[];
    if (link.startDate) occ = planOccurrences(input, link.scheduledOn ?? link.startDate, addDays(today, 800)).map((o) => ({ ...o, internalDue: o.taskDate < today ? lateInternalDue(o, today, holidays) : o.internalDue }));
    else {
      if (!automaticWithoutDate(rule.schedule, rule.isOptional)) continue;
      const k = `${rule.itemId}|${input.stateCode ?? ""}`;
      occ = byRule.get(k) ?? planOccurrences({ ...input, automatic: true }, today, addDays(today, rule.leadDays + LOOK_AHEAD_MARGIN)).map((o) => ({ ...o, internalDue: o.taskDate < today ? lateInternalDue(o, today, holidays) : o.internalDue }));
      byRule.set(k, occ);
    }
    for (const o of occ) if (o.taskDate <= today) candidates.push({ link, rule, occ: o });
  }
  if (!candidates.length) return { created: 0, unallocated: 0, pending: 0 };

  // Already there: the same period (automatic or by hand), or a row added by hand for the same due date.
  const clientIds = [...new Set(candidates.map((c) => c.link.clientId))];
  const existing = await prisma.complianceEntry.findMany({
    where: { organizationId, clientId: { in: clientIds }, complianceItemId: { in: [...new Set(candidates.map((c) => c.rule.itemId))] } },
    select: { id: true, clientId: true, complianceItemId: true, periodKey: true, dueDate: true },
  });
  const have = new Set(existing.flatMap((e) => [`${e.clientId}|${e.complianceItemId}|${e.periodKey ?? ""}`, `${e.clientId}|${e.complianceItemId}|due:${toIsoDate(e.dueDate)}`]));
  const todo = candidates.filter((c) => !have.has(`${c.link.clientId}|${c.rule.itemId}|${c.occ.key}`) && !have.has(`${c.link.clientId}|${c.rule.itemId}|due:${toIsoDate(c.occ.originalDue)}`) && !have.has(`${c.link.clientId}|${c.rule.itemId}|due:${toIsoDate(c.occ.due)}`));
  if (!todo.length) return { created: 0, unallocated: 0, pending: 0 };
  todo.sort((a, b) => a.occ.due.getTime() - b.occ.due.getTime());

  const teams = await teamsOf(organizationId, [...new Set(todo.map((c) => c.link.clientId))], today);
  const officeStart = hhmmToMinutes(org.attendancePolicy?.officeStart ?? "09:30");
  const officeEnd = hhmmToMinutes(org.attendancePolicy?.officeEnd ?? "18:30");
  const made: Made[] = [];
  try {
    for (let i = 0; i < todo.length; i += PARALLEL) {
      if (!clientId && Date.now() - started > batchMs) break;
      const results = await Promise.allSettled(todo.slice(i, i + PARALLEL).map(async (c): Promise<Made> => {
        const team = resolveComplianceTeam(teams.get(c.link.clientId) ?? [], c.rule.department, { makerId: c.link.makerEmployeeId, checkerId: c.link.checkerEmployeeId, reviewerId: c.link.reviewerEmployeeId });
        return { ...c, team, ...(await createOne(organizationId, c, team, { tz, today, officeStart, officeEnd })) };
      }));
      for (const r of results) {
        if (r.status === "fulfilled") made.push(r.value);
        // Created at the same moment by another run: the unique period key stopped the duplicate.
        else if (!(r.reason instanceof Prisma.PrismaClientKnownRequestError && r.reason.code === "P2002")) throw r.reason;
      }
    }
  } finally {
    await tellPeople(organizationId, made);
  }
  return { created: made.length, unallocated: made.filter((m) => m.team.unallocated).length, pending: todo.length - made.length };
}

type Made = Candidate & { team: ReturnType<typeof resolveComplianceTeam>; taskId: string; title: string };

/** One notification per person for everything this run gave them, and one to the administrators for clients without a team. */
async function tellPeople(organizationId: string, made: Made[]) {
  if (!made.length) return;
  const byPerson = new Map<string, Made[]>();
  for (const m of made) for (const id of new Set([m.team.makerId, m.team.checkerId])) if (id) byPerson.set(id, [...(byPerson.get(id) ?? []), m]);
  const loose = made.filter((m) => m.team.unallocated);
  await prisma.$transaction(async (tx) => {
    for (const [employeeId, mine] of byPerson) await notifyEmployees(tx, organizationId, [employeeId], assignedNote(mine, employeeId));
    if (loose.length) await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], unallocatedNote(loose));
  }, { timeout: 30_000 });
}

function assignedNote(mine: Made[], employeeId: string) {
  const type = "task.assigned";
  if (mine.length === 1) {
    const [m] = mine;
    return { type, title: `New compliance task: ${m.title} — ${m.link.client.tradeName}`, body: `Internal due ${formatDate(m.occ.internalDue)} · statutory due ${formatDate(m.occ.due)}`, link: `/app/tasks/${m.taskId}` };
  }
  const toDo = mine.filter((m) => m.team.makerId === employeeId).length;
  const toCheck = mine.length - toDo;
  return {
    type, title: `${mine.length} new compliance tasks${toDo && toCheck ? ` (${toDo} to do, ${toCheck} to check)` : toCheck ? " to check" : " in your to-do list"}`,
    body: countsByTitle(mine), link: toDo ? "/app/timesheet?tab=plan" : "/app/tasks",
  };
}

function unallocatedNote(loose: Made[]) {
  const type = "compliance.unallocated";
  const body = "Allocate a team to each client: its waiting tasks then go to that team by themselves.";
  const clients = new Map(loose.map((m) => [m.link.clientId, m.link.client.tradeName]));
  if (clients.size === 1) return { type, title: `No team for ${loose[0].link.client.tradeName}: ${loose.length === 1 ? loose[0].title : `${loose.length} compliance tasks`} not allocated`, body, link: `/app/allocations?client=${loose[0].link.clientId}` };
  const names = [...clients.values()];
  return { type, title: `${clients.size} clients have no team: ${loose.length} compliance tasks are waiting, not allocated`, body: `${body} ${names.slice(0, 10).join(", ")}${names.length > 10 ? ` and ${names.length - 10} more` : ""}`, link: "/app/tasks?scope=unallocated" };
}

/** "Advance tax · 15 Dec × 29 · GSTR-3B · Nov-2026 × 12" */
function countsByTitle(mine: Made[]) {
  const n = new Map<string, number>();
  for (const m of mine) n.set(m.title, (n.get(m.title) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([t, c]) => `${t} × ${c}`).join(" · ");
}

/**
 * Waiting tasks of clients that have a team by now go to it: maker, checker and final reviewer as for a new task
 * (client, 26 Dec 2026). Runs before new tasks are made, and right after an allocation is saved.
 */
export async function allocateWaiting(organizationId: string, clientId?: string): Promise<number> {
  const waiting = await prisma.complianceEntry.findMany({
    where: { organizationId, unallocated: true, clientId: clientId ?? { not: null }, task: { makerEmployeeId: null, status: { in: OPEN_STATUSES }, assignments: { none: { removedAt: null } } } },
    select: { id: true, clientId: true, complianceItemId: true, department: true, taskId: true },
    take: 3000,
  });
  if (!waiting.length) return 0;
  const clientIds = [...new Set(waiting.map((w) => w.clientId!))];
  const [teams, links] = await Promise.all([
    teamsOf(organizationId, clientIds, todayDateOnly()),
    prisma.clientCompliance.findMany({ where: { clientId: { in: clientIds } }, select: { clientId: true, complianceItemId: true, makerEmployeeId: true, checkerEmployeeId: true, reviewerEmployeeId: true } }),
  ]);
  const own = new Map(links.map((l) => [`${l.clientId}|${l.complianceItemId}`, l]));
  const groups = new Map<string, { team: ReturnType<typeof resolveComplianceTeam>; tasks: string[]; entries: string[] }>();
  for (const w of waiting) {
    const l = own.get(`${w.clientId}|${w.complianceItemId}`);
    const team = resolveComplianceTeam(teams.get(w.clientId!) ?? [], w.department, { makerId: l?.makerEmployeeId, checkerId: l?.checkerEmployeeId, reviewerId: l?.reviewerEmployeeId });
    if (!team.makerId) continue;
    const k = `${team.makerId}|${team.checkerId}|${team.reviewerId}`;
    const g = groups.get(k) ?? { team, tasks: [], entries: [] };
    g.tasks.push(w.taskId!);
    g.entries.push(w.id);
    groups.set(k, g);
  }
  let given = 0;
  for (const g of groups.values()) {
    const { makerId, checkerId, reviewerId } = g.team;
    given += await prisma.$transaction(async (tx) => {
      // Someone may have taken a task in the meantime: only the ones still with nobody.
      const free = (await tx.task.findMany({ where: { id: { in: g.tasks }, makerEmployeeId: null, assignments: { none: { removedAt: null } } }, select: { id: true } })).map((t) => t.id);
      if (!free.length) return 0;
      await tx.task.updateMany({ where: { id: { in: free } }, data: { makerEmployeeId: makerId, checkerEmployeeId: checkerId, reviewerEmployeeId: reviewerId } });
      await tx.task.updateMany({ where: { id: { in: free }, status: "PENDING" }, data: { status: "ASSIGNED" } });
      await tx.taskAssignment.updateMany({ where: { taskId: { in: free }, employeeId: makerId! }, data: { removedAt: null, assignedAt: new Date(), sequence: null } });
      await tx.taskAssignment.createMany({ data: free.map((taskId) => ({ taskId, employeeId: makerId! })), skipDuplicates: true });
      await tx.taskActivity.createMany({ data: free.map((taskId) => ({ taskId, type: "ASSIGNED" as const, toValue: makerId, note: "Went to the client's team when it was allocated" })) });
      await tx.complianceEntry.updateMany({ where: { taskId: { in: free } }, data: { responsibleEmployeeId: makerId, checkerEmployeeId: checkerId, reviewerEmployeeId: reviewerId, unallocated: false } });
      await notifyEmployees(tx, organizationId, [makerId!], { type: "task.assigned", title: `${free.length} compliance task${free.length === 1 ? "" : "s"} of your new client${free.length === 1 ? "" : "s"} came to you`, link: free.length === 1 ? `/app/tasks/${free[0]}` : "/app/tasks?scope=mine" });
      return free.length;
    }, { timeout: 60_000 });
  }
  return given;
}

/** Current team allocations of these clients (approved, not exited employees). */
export async function teamsOf(organizationId: string, clientIds: string[], today: Date) {
  const rows = await prisma.teamAllocation.findMany({
    where: {
      organizationId, clientId: { in: clientIds }, status: "ACTIVE", startDate: { lte: today }, OR: [{ endDate: null }, { endDate: { gte: today } }],
      employee: { approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } },
    },
    select: { clientId: true, employeeId: true, seniorityLevel: true, reportsToEmployeeId: true, teamLeaderEmployeeId: true, startDate: true, clientService: { select: { service: { select: { department: { select: { name: true } } } } } } },
  });
  const out = new Map<string, TeamAllocationLite[]>();
  for (const r of rows) {
    const list = out.get(r.clientId) ?? [];
    list.push({ employeeId: r.employeeId, seniorityLevel: r.seniorityLevel, reportsToEmployeeId: r.reportsToEmployeeId, teamLeaderEmployeeId: r.teamLeaderEmployeeId, startDate: r.startDate, department: r.clientService?.service.department?.name ?? null });
    out.set(r.clientId, list);
  }
  return out;
}

async function createOne(
  organizationId: string,
  { link, rule, occ }: Candidate,
  team: ReturnType<typeof resolveComplianceTeam>,
  o: { tz: string; today: Date; officeStart: number; officeEnd: number },
): Promise<{ taskId: string; title: string }> {
  const wf = workflowFor(rule.workflowCode);
  const gstins = link.client.gstRegistrations.map((g) => g.gstin);
  const title = `${rule.name} · ${occ.label}`;
  const late = occ.due < o.today;
  const description = [
    `Created automatically from the compliance rules${rule.code ? ` (${rule.code})` : ""}.`,
    `Period: ${occ.label}`,
    `Statutory due date: ${formatDate(occ.due)}${occ.due.getTime() !== occ.originalDue.getTime() ? ` (extended from ${formatDate(occ.originalDue)})` : ""} · ${late ? `already passed: finish by ${formatDate(occ.internalDue)}` : `internal due date: ${formatDate(occ.internalDue)}`}`,
    rule.department === "GST" && gstins.length > 1 ? `GSTINs: ${gstins.join(", ")} — each GSTIN files its own return.` : null,
    wf ? `Work steps (${wf.label}):\n${wf.stages.map((s, i) => `${i + 1}. ${s.name}`).join("\n")}` : null,
    team.unallocated ? "No team was allocated to this client when the task was made." : null,
  ].filter(Boolean).join("\n");
  const daysLeft = Math.round((occ.internalDue.getTime() - o.today.getTime()) / 86_400_000);
  const startAt = zonedDateTime(toIsoDate(occ.taskDate < o.today ? o.today : occ.taskDate), o.officeStart, o.tz);
  // Made in the evening of its internal due date: the statutory day, so that it is not overdue the minute it appears.
  const internalEnd = zonedDateTime(toIsoDate(occ.internalDue), o.officeEnd, o.tz);
  const dueAt = internalEnd > new Date() ? internalEnd : zonedDateTime(toIsoDate(occ.due > occ.internalDue ? occ.due : addDays(occ.internalDue, 1)), o.officeEnd, o.tz);

  return prisma.$transaction(async (tx) => {
    const task = await tx.task.create({
      data: {
        organizationId, clientId: link.clientId, title, description,
        priority: daysLeft <= 2 ? "HIGH" : "MEDIUM",
        startAt, dueAt: dueAt < startAt ? startAt : dueAt,
        status: team.makerId ? "ASSIGNED" : "PENDING",
        makerEmployeeId: team.makerId, checkerEmployeeId: team.checkerId, reviewerEmployeeId: team.reviewerId,
        workflowCode: rule.workflowCode,
        assignments: team.makerId ? { create: { employeeId: team.makerId } } : undefined,
        activities: { create: { type: "CREATED", toValue: team.makerId ? "ASSIGNED" : "PENDING", note: `Created automatically from the compliance rules for ${occ.label}` } },
      },
    });
    // The unique client + compliance + period key: a second run at the same moment fails here and rolls back.
    await tx.complianceEntry.create({
      data: {
        organizationId, clientId: link.clientId, department: rule.department, complianceItemId: rule.itemId, complianceType: `${rule.name} (${occ.label})`,
        issuingAuthority: defaultAuthority(rule.department) || null, registrationNumber: rule.department === "GST" && gstins.length === 1 ? gstins[0] : null,
        dueDate: occ.due, internalDueDate: occ.internalDue, taskDate: occ.taskDate, frequency: normalizeFrequency(rule.frequency),
        responsibleEmployeeId: team.makerId, checkerEmployeeId: team.checkerId, reviewerEmployeeId: team.reviewerId,
        reminderLeadDays: rule.internalDays + 2, periodKey: occ.key, periodLabel: occ.label, taskId: task.id, autoCreated: true, unallocated: team.unallocated,
      },
    });
    return { taskId: task.id, title };
  }, { timeout: 20_000 });
}

/** Every firm (cron): create what is due. */
export async function generateForAllFirms() {
  const firms = await prisma.organization.findMany({ where: { clients: { some: { compliances: { some: {} } } } }, select: { id: true } });
  const out: Record<string, GenerateResult> = {};
  for (const f of firms) out[f.id] = await generateComplianceTasks(f.id, { batchMs: CRON_BATCH_MS });
  return out;
}

/** Trackers (client video, 18 Dec 2026): a period's task the rules did not create (past due before the rule ran, or
 *  its task date is still to come) can be created from the tracker. One pick = client + compliance + period key. */
export type MissingPick = { clientId: string; itemId: string; key: string };

export async function createTasksFor(organizationId: string, picks: MissingPick[]): Promise<{ created: number; skipped: number }> {
  if (!picks.length) return { created: 0, skipped: 0 };
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true, attendancePolicy: { select: { officeStart: true, officeEnd: true } } } });
  if (!org) return { created: 0, skipped: picks.length };
  const tz = org.timezone;
  const today = todayDateOnly(tz);
  const clientIds = [...new Set(picks.map((p) => p.clientId))];
  const links = (await prisma.clientCompliance.findMany({
    where: { clientId: { in: clientIds }, complianceItemId: { in: [...new Set(picks.map((p) => p.itemId))] }, client: { organizationId, status: "ACTIVE" }, item: { schedule: { not: Prisma.DbNull }, isActive: true } },
    select: {
      id: true, clientId: true, complianceItemId: true, startDate: true, scheduledOn: true, makerEmployeeId: true, checkerEmployeeId: true, reviewerEmployeeId: true,
      client: { select: { tradeName: true, gstRegistrations: { orderBy: { createdAt: "asc" }, select: { gstin: true } } } },
    },
  })) satisfies LinkRow[];
  const [rules, holidays, extensions] = await Promise.all([loadRules(organizationId), holidaySet(organizationId), extensionMap(organizationId)]);
  const existing = await prisma.complianceEntry.findMany({
    where: { organizationId, clientId: { in: clientIds }, complianceItemId: { in: [...new Set(picks.map((p) => p.itemId))] } },
    select: { clientId: true, complianceItemId: true, periodKey: true, dueDate: true },
  });
  const have = new Set(existing.flatMap((e) => [`${e.clientId}|${e.complianceItemId}|${e.periodKey ?? ""}`, `${e.clientId}|${e.complianceItemId}|due:${toIsoDate(e.dueDate)}`]));
  const todo: Candidate[] = [];
  for (const p of picks) {
    const link = links.find((l) => l.clientId === p.clientId && l.complianceItemId === p.itemId);
    const rule = rules.get(p.itemId);
    if (!link || !rule?.schedule || rule.isFirmOnly || have.has(`${p.clientId}|${p.itemId}|${p.key}`)) continue;
    const input = { schedule: rule.schedule, startDate: link.startDate, leadDays: rule.leadDays, internalDays: rule.internalDays, holidays, stateCode: stateCodeOf(link.client), extensions: extensions.get(rule.itemId), automatic: automaticWithoutDate(rule.schedule, rule.isOptional) };
    const occ = planOccurrences(input, addDays(today, -800), addDays(today, 800)).find((o) => o.key === p.key && o.scheduled);
    if (!occ || have.has(`${p.clientId}|${p.itemId}|due:${toIsoDate(occ.due)}`) || have.has(`${p.clientId}|${p.itemId}|due:${toIsoDate(occ.originalDue)}`)) continue;
    have.add(`${p.clientId}|${p.itemId}|${p.key}`);
    todo.push({ link, rule, occ: { ...occ, internalDue: occ.taskDate < today ? lateInternalDue(occ, today, holidays) : occ.internalDue } });
  }
  const teams = await teamsOf(organizationId, [...new Set(todo.map((c) => c.link.clientId))], today);
  const officeStart = hhmmToMinutes(org.attendancePolicy?.officeStart ?? "09:30");
  const officeEnd = hhmmToMinutes(org.attendancePolicy?.officeEnd ?? "18:30");
  const made: Made[] = [];
  try {
    for (let i = 0; i < todo.length; i += PARALLEL) {
      const results = await Promise.allSettled(todo.slice(i, i + PARALLEL).map(async (c): Promise<Made> => {
        const team = resolveComplianceTeam(teams.get(c.link.clientId) ?? [], c.rule.department, { makerId: c.link.makerEmployeeId, checkerId: c.link.checkerEmployeeId, reviewerId: c.link.reviewerEmployeeId });
        return { ...c, team, ...(await createOne(organizationId, c, team, { tz, today, officeStart, officeEnd })) };
      }));
      for (const r of results) {
        if (r.status === "fulfilled") made.push(r.value);
        else if (!(r.reason instanceof Prisma.PrismaClientKnownRequestError && r.reason.code === "P2002")) throw r.reason;
      }
    }
  } finally {
    await tellPeople(organizationId, made);
  }
  return { created: made.length, skipped: picks.length - made.length };
}
