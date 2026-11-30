import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zCheckbox, zIsoDate, zOptionalText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, isoDateInTz } from "@/lib/dates";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { allocationScope } from "./allocation-views";

// Temporary shifting of responsibility (tracker S.No. 128, 30 Nov 2026). While someone is away (long
// leave or similar), an administrator / Team Lead hands their work to another person for a date range:
//   - clients: the cover gets a temporary allocation on each of the person's clients, ending on the last day;
//   - tasks: open tasks assigned to (or made / checked by) the person move to the cover;
//   - approvals: the cover becomes an extra Team Lead of the person's reportees (leave, late forms, plans …)
//     and takes their reviewer / team-leader duties on other people's allocations.
// After the last day everything goes back by itself (the 15-minute sweep, or "End now"): tasks still open
// return to the person, the temporary lines are removed, and the handover stays as history.
// Different from a permanent transfer (S.No. 105), which ends the old allocations for good.

type MovedTask = { id: string; assignment: boolean; maker: boolean; checker: boolean; addedCover: boolean };
type Moved = { tasks: MovedTask[]; reviewerAllocations: string[]; leaderAllocations: string[] };
const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

export const handoverSchema = z.object({
  fromEmployeeId: z.uuid("Select the person who is away"),
  toEmployeeId: z.uuid("Select who covers for them"),
  startDate: zIsoDate,
  endDate: zIsoDate,
  includeClients: zCheckbox.optional(),
  includeTasks: zCheckbox.optional(),
  includeApprovals: zCheckbox.optional(),
  reason: zOptionalText(500),
});

/** Hand someone's clients, tasks and approvals to another person for a date range. */
export async function createHandover(ctx: AppContext, v: z.infer<typeof handoverSchema>) {
  if (v.fromEmployeeId === v.toEmployeeId) throw new BusinessRuleError("Choose two different people.");
  if (!v.includeClients && !v.includeTasks && !v.includeApprovals) throw new BusinessRuleError("Tick at least one of clients, tasks or approvals.");
  const tz = ctx.organization.timezone;
  const today = dateOnly(isoDateInTz(new Date(), tz));
  const start = dateOnly(v.startDate);
  const end = dateOnly(v.endDate);
  if (end < start) throw new BusinessRuleError("The last day is before the first day.");
  if (start < today) throw new BusinessRuleError("The first day cannot be in the past.");
  if (end > addDays(start, 366)) throw new BusinessRuleError("A temporary handover can be for at most a year. For good, use Transfer clients.");
  const scope = await allocationScope(ctx);
  const inScope = (id: string) => scope.firm || (scope.line ?? []).includes(id);
  if (!inScope(v.fromEmployeeId) || !inScope(v.toEmployeeId)) throw new BusinessRuleError("You can hand over only within your own team.");
  const [from, to] = await Promise.all([
    prisma.employee.findFirst({ where: { id: v.fromEmployeeId, organizationId: ctx.organization.id }, select: { id: true, firstName: true, lastName: true } }),
    prisma.employee.findFirst({ where: { id: v.toEmployeeId, organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, select: { id: true, firstName: true, lastName: true } }),
  ]);
  if (!from) throw new BusinessRuleError("The person who is away was not found.");
  if (!to) throw new BusinessRuleError("Select an approved, current team member to cover.");
  const clash = await prisma.responsibilityHandover.findFirst({
    where: { organizationId: ctx.organization.id, status: { in: ["SCHEDULED", "ACTIVE"] }, startDate: { lte: end }, endDate: { gte: start }, OR: [{ fromEmployeeId: from.id }, { toEmployeeId: from.id }, { fromEmployeeId: to.id }] },
    select: { startDate: true, endDate: true },
  });
  if (clash) throw new BusinessRuleError(`There is already a handover for one of them from ${formatDate(clash.startDate)} to ${formatDate(clash.endDate)}. End or cancel it first.`);
  const h = await prisma.$transaction(async (tx) => {
    const row = await tx.responsibilityHandover.create({
      data: {
        organizationId: ctx.organization.id, fromEmployeeId: from.id, toEmployeeId: to.id, startDate: start, endDate: end,
        includeClients: !!v.includeClients, includeTasks: !!v.includeTasks, includeApprovals: !!v.includeApprovals, reason: v.reason, createdById: ctx.user.id,
      },
    });
    await audit(tx, ctx, "handover.created", "employee", from.id, { handoverId: row.id, to: to.id });
    const when = `${formatDate(start)} to ${formatDate(end)}`;
    await notifyEmployees(tx, ctx.organization.id, [to.id], { type: "handover.created", title: `You cover for ${nameOf(from)} from ${when}`, body: `Their ${[v.includeClients && "clients", v.includeTasks && "open tasks", v.includeApprovals && "approvals"].filter(Boolean).join(", ")} come to you for these days and go back after.${v.reason ? ` ${v.reason}` : ""}`, link: "/app/allocations/bulk?tab=handover" });
    await notifyEmployees(tx, ctx.organization.id, [from.id], { type: "handover.created", title: `${nameOf(to)} covers your work from ${when}`, body: "Everything comes back to you after the last day.", link: "/app/allocations/bulk?tab=handover" });
    return row;
  });
  if (start <= today) await activateHandover(h.id, tz);
  return { from: nameOf(from), to: nameOf(to), startsNow: start <= today };
}

/** Start a handover: temporary allocations, tasks moved, temporary reporting lines. Runs once (claimed). */
export async function activateHandover(id: string, tz: string) {
  const claimed = await prisma.responsibilityHandover.updateMany({ where: { id, status: "SCHEDULED" }, data: { status: "ACTIVE", activatedAt: new Date() } });
  if (claimed.count !== 1) return;
  const h = await prisma.responsibilityHandover.findUniqueOrThrow({ where: { id }, include: { fromEmployee: { select: { firstName: true, lastName: true } }, toEmployee: { select: { firstName: true, lastName: true } } } });
  const today = dateOnly(isoDateInTz(new Date(), tz));
  const fromName = nameOf(h.fromEmployee);
  const moved: Moved = { tasks: [], reviewerAllocations: [], leaderAllocations: [] };
  const counts = { clients: 0, tasks: 0, reportees: 0, duties: 0 };
  await prisma.$transaction(async (tx) => {
    if (h.includeClients) {
      const [theirs, mine] = await Promise.all([
        tx.teamAllocation.findMany({ where: { organizationId: h.organizationId, employeeId: h.fromEmployeeId, status: { in: ["ACTIVE", "PLANNED"] }, startDate: { lte: h.endDate }, OR: [{ endDate: null }, { endDate: { gte: h.startDate } }] } }),
        tx.teamAllocation.findMany({ where: { organizationId: h.organizationId, employeeId: h.toEmployeeId, status: { in: ["ACTIVE", "PLANNED"] } }, select: { clientId: true } }),
      ]);
      const already = new Set(mine.map((m) => m.clientId));
      for (const a of theirs) {
        if (already.has(a.clientId)) continue;
        already.add(a.clientId);
        const s = a.startDate > h.startDate ? a.startDate : h.startDate;
        const e = a.endDate && a.endDate < h.endDate ? a.endDate : h.endDate;
        await tx.teamAllocation.create({
          data: {
            organizationId: h.organizationId, clientId: a.clientId, clientServiceId: a.clientServiceId, employeeId: h.toEmployeeId, seniorityLevel: a.seniorityLevel,
            startDate: s, endDate: e, firstHalfHours: a.firstHalfHours, secondHalfHours: a.secondHalfHours, resourceType: a.resourceType,
            reportsToEmployeeId: a.reportsToEmployeeId === h.toEmployeeId ? null : a.reportsToEmployeeId, teamLeaderEmployeeId: a.teamLeaderEmployeeId === h.toEmployeeId ? null : a.teamLeaderEmployeeId,
            weekDays: a.weekDays, frequency: a.frequency, visitDays: a.visitDays, allowOverlap: true, status: s <= today ? "ACTIVE" : "PLANNED",
            remark: `Temporary: covering for ${fromName} (${formatDate(h.startDate)} – ${formatDate(h.endDate)})`, changeReason: h.reason ?? `Covering for ${fromName}`, handoverId: h.id, createdById: h.createdById,
          },
        });
        counts.clients++;
      }
    }
    if (h.includeTasks) {
      const tasks = await tx.task.findMany({
        where: { organizationId: h.organizationId, status: { in: OPEN_STATUSES }, OR: [{ assignments: { some: { employeeId: h.fromEmployeeId, removedAt: null } } }, { makerEmployeeId: h.fromEmployeeId }, { checkerEmployeeId: h.fromEmployeeId }] },
        select: { id: true, makerEmployeeId: true, checkerEmployeeId: true, assignments: { select: { employeeId: true, removedAt: true } } },
      });
      for (const t of tasks) {
        const mine = t.assignments.find((x) => x.employeeId === h.fromEmployeeId && !x.removedAt);
        const cover = t.assignments.find((x) => x.employeeId === h.toEmployeeId);
        const m: MovedTask = { id: t.id, assignment: !!mine, maker: t.makerEmployeeId === h.fromEmployeeId, checker: t.checkerEmployeeId === h.fromEmployeeId, addedCover: false };
        if (mine) {
          await tx.taskAssignment.update({ where: { taskId_employeeId: { taskId: t.id, employeeId: h.fromEmployeeId } }, data: { removedAt: new Date() } });
          if (!cover || cover.removedAt) {
            await tx.taskAssignment.upsert({ where: { taskId_employeeId: { taskId: t.id, employeeId: h.toEmployeeId } }, update: { removedAt: null, assignedAt: new Date(), assignedById: h.createdById }, create: { taskId: t.id, employeeId: h.toEmployeeId, assignedById: h.createdById } });
            m.addedCover = true;
          }
        }
        // The cover cannot check their own work: leave the checker as it is when they are the maker.
        const data: Prisma.TaskUpdateInput = {};
        if (m.maker) data.maker = { connect: { id: h.toEmployeeId } };
        if (m.checker && t.makerEmployeeId !== h.toEmployeeId) data.checker = { connect: { id: h.toEmployeeId } };
        else m.checker = false;
        if (Object.keys(data).length) await tx.task.update({ where: { id: t.id }, data });
        if (m.assignment || m.maker || m.checker) {
          moved.tasks.push(m);
          await tx.taskActivity.create({ data: { taskId: t.id, actorUserId: h.createdById, type: "ASSIGNED", toValue: h.toEmployeeId, note: `Moved to ${nameOf(h.toEmployee)} while ${fromName} is away (till ${formatDate(h.endDate)}).` } }).catch(() => undefined);
        }
      }
      counts.tasks = moved.tasks.length;
    }
    if (h.includeApprovals) {
      const [reportees, existing] = await Promise.all([
        tx.employeeReportingRelationship.findMany({ where: { managerId: h.fromEmployeeId, handoverId: null, employeeId: { not: h.toEmployeeId } }, select: { employeeId: true } }),
        tx.employeeReportingRelationship.findMany({ where: { managerId: h.toEmployeeId }, select: { employeeId: true } }),
      ]);
      const have = new Set(existing.map((r) => r.employeeId));
      const add = reportees.filter((r) => !have.has(r.employeeId));
      if (add.length) await tx.employeeReportingRelationship.createMany({ data: add.map((r) => ({ employeeId: r.employeeId, managerId: h.toEmployeeId, isPrimary: false, startDate: h.startDate, endDate: h.endDate, handoverId: h.id })), skipDuplicates: true });
      counts.reportees = add.length;
      const live = { organizationId: h.organizationId, status: { in: ["ACTIVE" as const, "PLANNED" as const] }, employeeId: { not: h.toEmployeeId }, handoverId: null };
      const [rev, lead] = await Promise.all([
        tx.teamAllocation.findMany({ where: { ...live, reportsToEmployeeId: h.fromEmployeeId }, select: { id: true } }),
        tx.teamAllocation.findMany({ where: { ...live, teamLeaderEmployeeId: h.fromEmployeeId }, select: { id: true } }),
      ]);
      moved.reviewerAllocations = rev.map((r) => r.id);
      moved.leaderAllocations = lead.map((r) => r.id);
      if (rev.length) await tx.teamAllocation.updateMany({ where: { id: { in: moved.reviewerAllocations } }, data: { reportsToEmployeeId: h.toEmployeeId } });
      if (lead.length) await tx.teamAllocation.updateMany({ where: { id: { in: moved.leaderAllocations } }, data: { teamLeaderEmployeeId: h.toEmployeeId } });
      counts.duties = rev.length + lead.length;
    }
    const summary = [
      h.includeClients && `${counts.clients} client${counts.clients === 1 ? "" : "s"}`,
      h.includeTasks && `${counts.tasks} open task${counts.tasks === 1 ? "" : "s"}`,
      h.includeApprovals && `approvals for ${counts.reportees} team member${counts.reportees === 1 ? "" : "s"}${counts.duties ? ` and ${counts.duties} reviewer / team-leader dut${counts.duties === 1 ? "y" : "ies"}` : ""}`,
    ].filter(Boolean).join(", ");
    await tx.responsibilityHandover.update({ where: { id: h.id }, data: { moved: moved as unknown as Prisma.InputJsonValue, summary } });
    await tx.auditLog.create({ data: { organizationId: h.organizationId, actorUserId: h.createdById, action: "handover.started", entityType: "employee", entityId: h.fromEmployeeId, metadata: { handoverId: h.id, summary } } }).catch(() => undefined);
    await notifyEmployees(tx, h.organizationId, [h.toEmployeeId], { type: "handover.started", title: `From today you cover for ${fromName} (till ${formatDate(h.endDate)})`, body: summary ? `Moved to you: ${summary}.` : undefined, link: "/app/allocations/bulk?tab=handover" });
  });
}

/** Give everything back: tasks still open return, temporary allocations and reporting lines end. */
export async function returnHandover(id: string, tz: string, early: { userId: string } | null = null) {
  const claimed = await prisma.responsibilityHandover.updateMany({ where: { id, status: "ACTIVE" }, data: { status: "RETURNED", returnedAt: new Date() } });
  if (claimed.count !== 1) return false;
  const h = await prisma.responsibilityHandover.findUniqueOrThrow({ where: { id }, include: { fromEmployee: { select: { firstName: true, lastName: true } }, toEmployee: { select: { firstName: true, lastName: true } } } });
  const moved = (h.moved ?? { tasks: [], reviewerAllocations: [], leaderAllocations: [] }) as unknown as Moved;
  const today = dateOnly(isoDateInTz(new Date(), tz));
  let tasksBack = 0;
  await prisma.$transaction(async (tx) => {
    // Temporary allocations: end yesterday (or cancel if they never started); ones already over stay as history.
    const temp = await tx.teamAllocation.findMany({ where: { handoverId: h.id, status: { in: ["ACTIVE", "PLANNED"] } }, select: { id: true, startDate: true, endDate: true } });
    for (const a of temp) {
      if (a.endDate && a.endDate < today) await tx.teamAllocation.update({ where: { id: a.id }, data: { status: "ENDED" } });
      else if (a.startDate >= today) await tx.teamAllocation.update({ where: { id: a.id }, data: { status: "CANCELLED" } });
      else await tx.teamAllocation.update({ where: { id: a.id }, data: { status: "ENDED", endDate: addDays(today, -1) } });
    }
    const open = new Set((await tx.task.findMany({ where: { id: { in: moved.tasks.map((t) => t.id) }, status: { in: OPEN_STATUSES } }, select: { id: true } })).map((t) => t.id));
    for (const m of moved.tasks) {
      if (!open.has(m.id)) continue;
      const t = await tx.task.findUnique({ where: { id: m.id }, select: { makerEmployeeId: true, checkerEmployeeId: true } });
      if (!t) continue;
      if (m.assignment) {
        await tx.taskAssignment.upsert({ where: { taskId_employeeId: { taskId: m.id, employeeId: h.fromEmployeeId } }, update: { removedAt: null }, create: { taskId: m.id, employeeId: h.fromEmployeeId, assignedById: h.createdById } });
        if (m.addedCover) await tx.taskAssignment.updateMany({ where: { taskId: m.id, employeeId: h.toEmployeeId, removedAt: null }, data: { removedAt: new Date() } });
      }
      const data: Prisma.TaskUpdateInput = {};
      if (m.maker && t.makerEmployeeId === h.toEmployeeId) data.maker = { connect: { id: h.fromEmployeeId } };
      if (m.checker && t.checkerEmployeeId === h.toEmployeeId) data.checker = { connect: { id: h.fromEmployeeId } };
      if (Object.keys(data).length) await tx.task.update({ where: { id: m.id }, data });
      await tx.taskActivity.create({ data: { taskId: m.id, actorUserId: early?.userId ?? null, type: "ASSIGNED", toValue: h.fromEmployeeId, note: `Back with ${nameOf(h.fromEmployee)} (temporary cover by ${nameOf(h.toEmployee)} ended).` } }).catch(() => undefined);
      tasksBack++;
    }
    await tx.employeeReportingRelationship.deleteMany({ where: { handoverId: h.id } });
    if (moved.reviewerAllocations.length) await tx.teamAllocation.updateMany({ where: { id: { in: moved.reviewerAllocations }, reportsToEmployeeId: h.toEmployeeId }, data: { reportsToEmployeeId: h.fromEmployeeId } });
    if (moved.leaderAllocations.length) await tx.teamAllocation.updateMany({ where: { id: { in: moved.leaderAllocations }, teamLeaderEmployeeId: h.toEmployeeId }, data: { teamLeaderEmployeeId: h.fromEmployeeId } });
    await tx.auditLog.create({ data: { organizationId: h.organizationId, actorUserId: early?.userId ?? null, action: "handover.returned", entityType: "employee", entityId: h.fromEmployeeId, metadata: { handoverId: h.id, tasksBack, early: !!early } } }).catch(() => undefined);
    const note = { type: "handover.returned", title: `${nameOf(h.fromEmployee)}'s work is back with them`, body: `${tasksBack} open task${tasksBack === 1 ? "" : "s"} returned; the temporary clients and approvals have ended.`, link: "/app/allocations/bulk?tab=handover" };
    await notifyEmployees(tx, h.organizationId, [h.toEmployeeId, h.fromEmployeeId], note);
  });
  return true;
}

/** Stop a handover now (ACTIVE: give everything back today) or cancel one that has not started. */
export async function endHandover(ctx: AppContext, id: string) {
  const h = await prisma.responsibilityHandover.findFirst({ where: { id, organizationId: ctx.organization.id } });
  if (!h) throw new BusinessRuleError("Handover not found.");
  const scope = await allocationScope(ctx);
  if (!scope.firm && !(scope.line ?? []).includes(h.fromEmployeeId)) throw new BusinessRuleError("This handover is outside your team.");
  if (h.status === "SCHEDULED") {
    const r = await prisma.responsibilityHandover.updateMany({ where: { id, status: "SCHEDULED" }, data: { status: "CANCELLED", returnedAt: new Date() } });
    if (r.count !== 1) throw new BusinessRuleError("It has just started. Refresh the page and end it.");
    await prisma.$transaction(async (tx) => {
      await audit(tx, ctx, "handover.cancelled", "employee", h.fromEmployeeId, { handoverId: id });
      await notifyEmployees(tx, ctx.organization.id, [h.toEmployeeId, h.fromEmployeeId], { type: "handover.cancelled", title: `The handover from ${formatDate(h.startDate)} was cancelled`, link: "/app/allocations/bulk?tab=handover" });
    });
    return "cancelled";
  }
  if (h.status !== "ACTIVE") throw new BusinessRuleError("This handover is already over.");
  await returnHandover(id, ctx.organization.timezone, { userId: ctx.user.id });
  return "returned";
}

/** From the 15-minute sweep (and when the page opens): start handovers whose day has come, end lapsed ones. */
export async function sweepHandovers(organizationId: string, tz: string) {
  const today = dateOnly(isoDateInTz(new Date(), tz));
  const [due, over] = await Promise.all([
    prisma.responsibilityHandover.findMany({ where: { organizationId, status: "SCHEDULED", startDate: { lte: today } }, select: { id: true, endDate: true } }),
    prisma.responsibilityHandover.findMany({ where: { organizationId, status: "ACTIVE", endDate: { lt: today } }, select: { id: true } }),
  ]);
  for (const h of due) {
    if (h.endDate < today) await prisma.responsibilityHandover.updateMany({ where: { id: h.id, status: "SCHEDULED" }, data: { status: "CANCELLED", summary: "Not started: its days passed before it could start." } });
    else await activateHandover(h.id, tz).catch((e) => console.error("handover start failed", e instanceof Error ? e.message : e));
  }
  for (const h of over) await returnHandover(h.id, tz).catch((e) => console.error("handover return failed", e instanceof Error ? e.message : e));
  return { started: due.length, returned: over.length };
}

/** Handovers for the page: current and planned first, then the last ones as history. */
export async function handoverList(ctx: AppContext) {
  const scope = await allocationScope(ctx);
  const rows = await prisma.responsibilityHandover.findMany({
    where: { organizationId: ctx.organization.id, ...(scope.firm ? {} : { OR: [{ fromEmployeeId: { in: scope.line ?? [] } }, { toEmployeeId: { in: scope.line ?? [] } }] }) },
    orderBy: [{ startDate: "desc" }],
    take: 100,
    include: { fromEmployee: { select: { firstName: true, lastName: true } }, toEmployee: { select: { firstName: true, lastName: true } }, createdBy: { select: { name: true } } },
  });
  const rank = (s: string) => (s === "ACTIVE" ? 0 : s === "SCHEDULED" ? 1 : 2);
  return rows.sort((a, b) => rank(a.status) - rank(b.status));
}

/** Who the signed-in person is covering for today (shown on their pages). */
export async function coveringFor(employeeId: string | undefined) {
  if (!employeeId) return [];
  return prisma.responsibilityHandover.findMany({ where: { toEmployeeId: employeeId, status: "ACTIVE" }, select: { id: true, endDate: true, fromEmployee: { select: { firstName: true, lastName: true } } } });
}
