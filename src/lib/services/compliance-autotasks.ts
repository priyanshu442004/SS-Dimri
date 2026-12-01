import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { addDays, formatDate, hhmmToMinutes, todayDateOnly, toIsoDate, zonedDateTime } from "@/lib/dates";
import { defaultAuthority, normalizeFrequency } from "@/lib/domain/compliance";
import { planOccurrences, type Occurrence } from "@/lib/domain/compliance-schedule";
import { resolveComplianceTeam, type TeamAllocationLite } from "@/lib/domain/compliance-team";
import { workflowFor } from "@/lib/domain/compliance-workflows";
import { extensionMap, holidaySet, loadRules, stateCodeOf, type EffectiveRule } from "./compliance-rules";
import { notifyEmployees, notifyRoles } from "./notifications";

// Automatic compliance tasks (sheet "How ERP should use this"):
//  1. only the compliances chosen for a client, and only once a date is entered for it;
//  2. on the task date one task per client + compliance + period, never twice (a row added by hand for the
//     same period counts);
//  3. to the client's team (maker / checker / final reviewer), else to the "if not allocated" person, with a
//     warning to allocate;
//  4. carrying the compliance's work steps; it shows in the compliance tracker from the day it is created.
// Runs from the 15-minute cron and after page loads (at most once a minute per firm), and at once for a
// client whose compliances were just saved. Periods already past their due date when the date was entered
// are not created.

const BATCH_MS = 25_000;
const running = new Set<string>();
const lastRun = new Map<string, number>();

export type GenerateResult = { created: number; unallocated: number; pending: number };

/** Run for a firm unless it ran in the last `minIntervalSeconds` (or is running in this process). */
export async function generateIfDue(organizationId: string, minIntervalSeconds = 60): Promise<GenerateResult | null> {
  const last = lastRun.get(organizationId) ?? 0;
  if (running.has(organizationId) || Date.now() - last < minIntervalSeconds * 1000) return null;
  return generateComplianceTasks(organizationId);
}

export async function generateComplianceTasks(organizationId: string, opts: { clientId?: string } = {}): Promise<GenerateResult> {
  const lockKey = opts.clientId ? `${organizationId}:${opts.clientId}` : organizationId;
  if (running.has(lockKey)) return { created: 0, unallocated: 0, pending: 0 };
  running.add(lockKey);
  try {
    return await run(organizationId, opts.clientId);
  } finally {
    running.delete(lockKey);
    if (!opts.clientId) lastRun.set(organizationId, Date.now());
  }
}

type Candidate = { link: LinkRow; rule: EffectiveRule; occ: Occurrence };
type LinkRow = Awaited<ReturnType<typeof loadLinks>>[number];

function loadLinks(organizationId: string, clientId?: string) {
  return prisma.clientCompliance.findMany({
    where: { startDate: { not: null }, client: { organizationId, status: "ACTIVE", ...(clientId ? { id: clientId } : {}) }, item: { schedule: { not: Prisma.DbNull }, isActive: true } },
    select: {
      id: true, clientId: true, complianceItemId: true, startDate: true, scheduledOn: true, makerEmployeeId: true, checkerEmployeeId: true, reviewerEmployeeId: true,
      client: { select: { tradeName: true, gstRegistrations: { orderBy: { createdAt: "asc" }, select: { gstin: true } } } },
    },
  });
}

async function run(organizationId: string, clientId?: string): Promise<GenerateResult> {
  const started = Date.now();
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true, attendancePolicy: { select: { officeStart: true, officeEnd: true } } } });
  if (!org) return { created: 0, unallocated: 0, pending: 0 };
  const tz = org.timezone;
  const today = todayDateOnly(tz);
  const links = await loadLinks(organizationId, clientId);
  if (!links.length) return { created: 0, unallocated: 0, pending: 0 };
  const [rules, holidays, extensions] = await Promise.all([loadRules(organizationId), holidaySet(organizationId), extensionMap(organizationId)]);

  // Occurrences whose task date has come, due on or after the day the date was entered.
  const candidates: Candidate[] = [];
  for (const link of links) {
    const rule = rules.get(link.complianceItemId);
    if (!rule?.schedule || !rule.autoTasks || rule.isFirmOnly) continue;
    const from = link.scheduledOn ?? link.startDate!;
    const occ = planOccurrences(
      { schedule: rule.schedule, startDate: link.startDate, leadDays: rule.leadDays, internalDays: rule.internalDays, holidays, stateCode: stateCodeOf(link.client), extensions: extensions.get(rule.itemId) },
      from, addDays(today, 800),
    );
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
  let created = 0;
  let unallocated = 0;
  const warned = new Set<string>();
  for (const c of todo) {
    if (!clientId && Date.now() - started > BATCH_MS) break;
    const team = resolveComplianceTeam(teams.get(c.link.clientId) ?? [], c.rule.department, { makerId: c.link.makerEmployeeId, checkerId: c.link.checkerEmployeeId, reviewerId: c.link.reviewerEmployeeId }, c.rule.fallbackId);
    try {
      await createOne(organizationId, c, team, { tz, today, officeStart, officeEnd, warnAdmins: !warned.has(c.link.clientId) });
      created++;
      if (team.unallocated) {
        unallocated++;
        warned.add(c.link.clientId);
      }
    } catch (e) {
      // Created at the same moment by another run: the unique period key stopped the duplicate.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue;
      throw e;
    }
  }
  return { created, unallocated, pending: todo.length - created };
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
  o: { tz: string; today: Date; officeStart: number; officeEnd: number; warnAdmins: boolean },
) {
  const wf = workflowFor(rule.workflowCode);
  const gstins = link.client.gstRegistrations.map((g) => g.gstin);
  const title = `${rule.name} · ${occ.label}`;
  const description = [
    `Created automatically from the compliance rules${rule.code ? ` (${rule.code})` : ""}.`,
    `Period: ${occ.label}`,
    `Statutory due date: ${formatDate(occ.due)}${occ.due.getTime() !== occ.originalDue.getTime() ? ` (extended from ${formatDate(occ.originalDue)})` : ""} · internal due date: ${formatDate(occ.internalDue)}`,
    rule.department === "GST" && gstins.length > 1 ? `GSTINs: ${gstins.join(", ")} — each GSTIN files its own return.` : null,
    wf ? `Work steps (${wf.label}):\n${wf.stages.map((s, i) => `${i + 1}. ${s.name}`).join("\n")}` : null,
    team.unallocated ? "No team is allocated to this client: please allocate one under Team allocation." : null,
  ].filter(Boolean).join("\n");
  const daysLeft = Math.round((occ.internalDue.getTime() - o.today.getTime()) / 86_400_000);
  const startAt = zonedDateTime(toIsoDate(occ.taskDate < o.today ? o.today : occ.taskDate), o.officeStart, o.tz);
  const dueAt = zonedDateTime(toIsoDate(occ.internalDue), o.officeEnd, o.tz);

  await prisma.$transaction(async (tx) => {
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
    const note = { type: "task.assigned", title: `New compliance task: ${title} — ${link.client.tradeName}`, body: `Internal due ${formatDate(occ.internalDue)} · statutory due ${formatDate(occ.due)}`, link: `/app/tasks/${task.id}` };
    await notifyEmployees(tx, organizationId, [team.makerId, team.checkerId].filter((x): x is string => !!x), note);
    if (team.unallocated && o.warnAdmins) {
      await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], {
        type: "compliance.unallocated",
        title: `No team for ${link.client.tradeName}: ${title} went to ${rule.fallbackName ?? "nobody"}`,
        body: "Allocate a team to this client so its compliance tasks reach the right people.",
        link: `/app/clients/${link.clientId}`,
      });
    }
  }, { timeout: 20_000 });
}

/** Every firm (cron): create what is due. */
export async function generateForAllFirms() {
  const firms = await prisma.organization.findMany({ where: { clients: { some: { compliances: { some: { startDate: { not: null } } } } } }, select: { id: true } });
  const out: Record<string, GenerateResult> = {};
  for (const f of firms) out[f.id] = await generateComplianceTasks(f.id);
  return out;
}
