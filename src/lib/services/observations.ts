import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate } from "@/lib/actions";
import { dateOnly, isoDateInTz, todayDateOnly } from "@/lib/dates";
import { NO_EMPLOYEE } from "@/lib/ids";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { seesFirm } from "@/lib/hierarchy";
import { clientScope } from "./clients";
import { audit } from "./audit";
import { notifyEmployees } from "./notifications";
import { canMoveObservation } from "@/lib/domain/observation-workflow";


/**
 * Owner / administrators (or the right given by name) see every observation; a Senior / Team Lead those of
 * the clients they see and their own (12 Dec 2026: a line member's observation no longer brings in a client the
 * lead does not see); others those assigned to them.
 */
export function observationScope(ctx: AppContext): Prisma.ClientObservationWhereInput {
  if (seesFirm(ctx, "observations.manage")) return { organizationId: ctx.organization.id };
  return can(ctx, "observations.manage")
    ? { organizationId: ctx.organization.id, OR: [{ client: clientScope(ctx) }, { responsibleEmployeeId: ctx.employee?.id ?? NO_EMPLOYEE }] }
    : { organizationId: ctx.organization.id, responsibleEmployeeId: ctx.employee?.id ?? NO_EMPLOYEE };
}

export const observationSchema = z.object({
  clientId: z.uuid("Choose a client"),
  observedOn: zIsoDate,
  details: z.string().trim().min(3, "Describe the observation").max(4000),
  taskId: z.uuid().optional(),
  clientServiceId: z.uuid().optional(),
  responsibleEmployeeId: z.uuid().optional(),
});

export async function createObservation(ctx: AppContext, v: z.infer<typeof observationSchema>) {
  if (!can(ctx, "observations.manage")) throw new BusinessRuleError("You cannot log observations.");
  const org = ctx.organization.id;
  const [client, task, service, employee] = await Promise.all([
    prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: v.clientId }] }, select: { id: true, tradeName: true } }),
    v.taskId ? prisma.task.findFirst({ where: { id: v.taskId, organizationId: org, clientId: v.clientId }, select: { id: true } }) : null,
    v.clientServiceId ? prisma.clientService.findFirst({ where: { id: v.clientServiceId, clientId: v.clientId }, select: { id: true } }) : null,
    v.responsibleEmployeeId ? prisma.employee.findFirst({ where: { id: v.responsibleEmployeeId, organizationId: org }, select: { id: true } }) : null,
  ]);
  if (!client) throw new BusinessRuleError("Client not found.");
  if (v.taskId && !task) throw new BusinessRuleError("That task does not belong to this client.");
  if (v.clientServiceId && !service) throw new BusinessRuleError("That service does not belong to this client.");
  if (v.responsibleEmployeeId && !employee) throw new BusinessRuleError("Team member not found.");
  return prisma.$transaction(async (tx) => {
    const o = await tx.clientObservation.create({
      data: {
        organizationId: org, clientId: client.id, taskId: task?.id, clientServiceId: service?.id, responsibleEmployeeId: employee?.id,
        observedOn: dateOnly(v.observedOn), details: v.details, source: "STAFF", createdById: ctx.user.id,
      },
    });
    await audit(tx, ctx, "observation.created", "client_observation", o.id);
    if (employee && employee.id !== ctx.employee?.id) {
      await notifyEmployees(tx, org, [employee.id], { type: "observation.assigned", title: `Client observation for ${client.tradeName}`, link: `/app/observations/${o.id}` });
    }
    return o;
  });
}

export const observationUpdateSchema = z.object({
  status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]).optional(),
  note: z.string().trim().min(2, "Add a note").max(2000),
  responsibleEmployeeId: z.uuid().optional(),
});

/** Every change is a follow-up row (the observation's history) plus an audit entry. */
export async function updateObservation(ctx: AppContext, id: string, v: z.infer<typeof observationUpdateSchema>) {
  const o = await prisma.clientObservation.findFirst({ where: { id, ...observationScope(ctx) } });
  if (!o) throw new BusinessRuleError("Observation not found.");
  const manager = can(ctx, "observations.manage");
  if (v.status && v.status !== o.status) {
    if (!canMoveObservation(o.status, v.status)) throw new BusinessRuleError(`An observation cannot move from ${o.status.toLowerCase()} to ${v.status.toLowerCase()}.`);
    if (v.status === "CLOSED" && !manager) throw new BusinessRuleError("Only a manager can close an observation.");
  }
  let reassignTo: string | null = null;
  if (v.responsibleEmployeeId && v.responsibleEmployeeId !== o.responsibleEmployeeId) {
    if (!manager) throw new BusinessRuleError("Only a manager can reassign an observation.");
    const e = await prisma.employee.findFirst({ where: { id: v.responsibleEmployeeId, organizationId: ctx.organization.id }, select: { id: true } });
    if (!e) throw new BusinessRuleError("Team member not found.");
    reassignTo = e.id;
  }
  const status = v.status ?? o.status;
  const res = await prisma.clientObservation.updateMany({
    where: { id: o.id, updatedAt: o.updatedAt },
    data: {
      status,
      ...(reassignTo && { responsibleEmployeeId: reassignTo }),
      ...(status === "RESOLVED" && { resolution: v.note }),
      closedAt: status === "CLOSED" ? new Date() : status === "OPEN" || status === "IN_PROGRESS" ? null : o.closedAt,
    },
  });
  if (res.count === 0) throw new BusinessRuleError("Someone else updated this observation. Reload and try again.");
  await prisma.$transaction(async (tx) => {
    const prefix = [status !== o.status && `Status → ${status.replace("_", " ").toLowerCase()}`, reassignTo && "Reassigned"].filter(Boolean).join(" · ");
    await tx.followUp.create({ data: { organizationId: ctx.organization.id, observationId: o.id, note: prefix ? `${prefix}: ${v.note}` : v.note, actorUserId: ctx.user.id } });
    await audit(tx, ctx, "observation.updated", "client_observation", o.id, { from: o.status, to: status, reassigned: !!reassignTo });
    if (reassignTo && reassignTo !== ctx.employee?.id) {
      await notifyEmployees(tx, ctx.organization.id, [reassignTo], { type: "observation.assigned", title: "A client observation was assigned to you", link: `/app/observations/${o.id}` });
    }
  });
}

/** Called from the client portal when the client raises observations on delivered work. */
export async function createClientObservationFromTask(
  tx: Prisma.TransactionClient,
  organizationId: string,
  task: { id: string; clientId: string; makerEmployeeId: string | null },
  details: string,
  userId: string,
  observedOnIso: string,
) {
  return tx.clientObservation.create({
    data: {
      organizationId, clientId: task.clientId, taskId: task.id, responsibleEmployeeId: task.makerEmployeeId,
      observedOn: dateOnly(observedOnIso), details, source: "CLIENT", createdById: userId,
    },
  });
}

/** A task was created from an observation: linked to it, and the observation moves to "in progress". */
export async function linkObservationTask(ctx: AppContext, id: string, taskId: string) {
  const o = await prisma.clientObservation.findFirst({ where: { AND: [{ id }, observationScope(ctx)] }, select: { id: true, clientId: true, status: true } });
  const task = o && (await prisma.task.findFirst({ where: { id: taskId, organizationId: ctx.organization.id, clientId: o.clientId }, select: { id: true, title: true } }));
  if (!o || !task) return; // the client was changed on the form: the task stands on its own
  await prisma.$transaction(async (tx) => {
    await tx.clientObservation.update({ where: { id: o.id }, data: { taskId: task.id, ...(o.status === "OPEN" ? { status: "IN_PROGRESS" } : {}) } });
    await tx.followUp.create({ data: { organizationId: ctx.organization.id, observationId: o.id, note: `Task created: ${task.title}`, actorUserId: ctx.user.id } });
    await audit(tx, ctx, "observation.task_created", "client_observation", o.id, { taskId: task.id });
  });
}

export type ObservationReportFilters = { from: string; to: string; state: "open" | "closed" | "all"; clients: string[]; people: string[] };

/**
 * Client Observation report (tracker S.No. 210): what clients said about our work, who answers it, how long it has
 * been open and what came of it. Same people see it as the register: administrators all, a Team Lead the clients of
 * their line, others the observations given to them.
 */
export async function observationReport(ctx: AppContext, f: ObservationReportFilters) {
  const today = todayDateOnly(ctx.organization.timezone);
  const rows = await prisma.clientObservation.findMany({
    where: {
      AND: [
        observationScope(ctx), { observedOn: { gte: dateOnly(f.from), lte: dateOnly(f.to) } },
        f.state === "open" ? { status: { in: ["OPEN", "IN_PROGRESS"] } } : f.state === "closed" ? { status: { in: ["RESOLVED", "CLOSED"] } } : {},
        f.clients.length ? { clientId: { in: f.clients } } : {}, f.people.length ? { responsibleEmployeeId: { in: f.people } } : {},
      ],
    },
    orderBy: [{ observedOn: "asc" }, { createdAt: "asc" }], take: 5000,
    include: {
      client: { select: { id: true, tradeName: true } }, task: { select: { id: true, title: true, status: true, dueAt: true } }, clientService: { select: { service: { select: { name: true } } } },
      responsible: { select: { firstName: true, lastName: true } }, createdBy: { select: { name: true } }, followUps: { orderBy: { createdAt: "desc" }, take: 1, select: { note: true, createdAt: true } },
    },
  });
  return rows.map((o) => {
    const open = o.status === "OPEN" || o.status === "IN_PROGRESS";
    const end = open ? today : dateOnly(isoDateInTz(o.closedAt ?? o.followUps[0]?.createdAt ?? o.updatedAt, ctx.organization.timezone));
    return {
      id: o.id, clientId: o.client.id, client: o.client.tradeName, observedOn: o.observedOn, details: o.details, fromClient: o.source === "CLIENT", service: o.clientService?.service.name ?? null, status: o.status, open,
      responsible: o.responsible ? `${o.responsible.firstName} ${o.responsible.lastName ?? ""}`.trim() : null, days: Math.max(0, Math.round((end.getTime() - o.observedOn.getTime()) / 86_400_000)),
      task: o.task, latest: o.followUps[0] ?? null, resolution: o.resolution, by: o.createdBy?.name ?? null,
    };
  });
}
