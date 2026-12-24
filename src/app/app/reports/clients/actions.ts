"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, parseForm, safeAction, zIsoDate, zOptionalText, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { saveSnapshot } from "@/lib/services/client-report";
import { createClientObservationFromTask } from "@/lib/services/observations";
import { isoDateInTz } from "@/lib/dates";
import { clientScope } from "@/lib/services/clients";
import type { AppContext } from "@/lib/session";

/** Only for a client the person sees (a Senior: the clients of their line). */
async function visibleClient(ctx: AppContext, clientId: string) {
  if (!(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] }, select: { id: true } }))) throw new BusinessRuleError("Client not found.");
  return ctx;
}

const snapshotSchema = z.object({ from: zIsoDate, to: zIsoDate, notes: zOptionalText(4000) });

export async function saveSnapshotAction(clientId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(snapshotSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await visibleClient(await actionContext("reports.client"), clientId);
    await saveSnapshot(ctx, clientId, parsed.data.from, parsed.data.to, parsed.data.notes);
    revalidatePath(`/app/reports/clients/${clientId}`);
    return { ok: true, message: "Report snapshot saved." };
  });
}

const observationSchema = z.object({
  clientObservationStatus: z.enum(["NOT_SHARED", "PENDING_CLIENT_REVIEW", "ACCEPTED", "OBSERVATIONS_RAISED"]),
  clientObservationNote: zOptionalText(1000),
});

export async function setObservationAction(clientId: string, taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(observationSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await visibleClient(await actionContext("reports.client"), clientId);
    const task = await prisma.task.findFirst({ where: { id: taskId, clientId, organizationId: ctx.organization.id }, select: { id: true, title: true, makerEmployeeId: true, clientObservationStatus: true, observations: { where: { status: { in: ["OPEN", "IN_PROGRESS"] } }, take: 1, select: { id: true } } } });
    if (!task) throw new BusinessRuleError("Task not found.");
    await prisma.$transaction(async (tx) => {
      await tx.task.update({ where: { id: task.id }, data: parsed.data });
      // What the client said about a task is also in the observation register and its report (S.No. 210).
      if (parsed.data.clientObservationStatus === "OBSERVATIONS_RAISED" && task.clientObservationStatus !== "OBSERVATIONS_RAISED" && !task.observations.length) {
        await createClientObservationFromTask(tx, ctx.organization.id, { id: task.id, clientId, makerEmployeeId: task.makerEmployeeId }, parsed.data.clientObservationNote ?? `Observation on: ${task.title}`, ctx.user.id, isoDateInTz(new Date(), ctx.organization.timezone));
      }
    });
    revalidatePath(`/app/reports/clients/${clientId}`);
    return { ok: true, message: "Saved." };
  });
}
