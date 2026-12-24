"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { clientScope } from "@/lib/services/clients";
import { setApplicable } from "@/lib/services/client-compliances";
import { generateComplianceTasks } from "@/lib/services/compliance-autotasks";
import { z } from "zod";
import { BusinessRuleError, safeAction, zIsoDate, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { createTasksFor } from "@/lib/services/compliance-autotasks";
import { saveFilingReference, setTaskStage } from "@/lib/services/tasks";

const picksSchema = z.array(z.object({ clientId: z.string().uuid(), itemId: z.string().uuid(), key: z.string().min(1).max(60) })).min(1).max(500);

/** Trackers (client video, 18 Dec 2026): create the task of a period the rules have not created yet — one or all shown. */
export async function createMissingTasksAction(picks: unknown): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    const parsed = picksSchema.safeParse(picks);
    if (!parsed.success) throw new BusinessRuleError("Nothing to create.");
    const r = await createTasksFor(ctx.organization.id, parsed.data);
    revalidatePath("/app/trackers");
    revalidatePath("/app/tasks");
    revalidatePath("/app/timesheet");
    return r.created
      ? { ok: true, message: `${r.created} task${r.created === 1 ? "" : "s"} created and sent to the client's team.${r.skipped ? ` ${r.skipped} already existed.` : ""}` }
      : { ok: false, message: "Nothing created: the tasks already exist." };
  });
}

/** Tick a work step straight from the tracker matrix (client video, 18 Dec 2026). */
export async function tickStepAction(taskId: string, stageNo: number): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    await setTaskStage(ctx, taskId, stageNo);
    revalidatePath("/app/trackers");
    revalidatePath(`/app/tasks/${taskId}`);
    revalidatePath("/app/timesheet");
    return { ok: true, message: stageNo ? `Step ${stageNo} marked done.` : "Steps reset." };
  });
}

const referenceSchema = z.object({ reference: z.string().trim().max(100, "The ARN is too long."), filedOn: zIsoDate.nullable() });

/** ARN / acknowledgement number and filing date typed in the tracker (client video, 24 Dec 2026). */
export async function saveReferenceAction(taskId: string, input: unknown): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    const parsed = referenceSchema.safeParse(input);
    if (!parsed.success) throw new BusinessRuleError(parsed.error.issues[0]?.message ?? "Check the ARN and the date.");
    await saveFilingReference(ctx, taskId, parsed.data.reference, parsed.data.filedOn);
    revalidatePath("/app/trackers");
    revalidatePath(`/app/tasks/${taskId}`);
    return { ok: true, message: parsed.data.reference ? "ARN saved." : "Saved." };
  });
}

const applySchema = z.object({ itemId: z.string().uuid(), clientIds: z.array(z.string().uuid()).min(1, "Tick the clients first.").max(2000), yes: z.boolean(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() });

/** Applicable Yes / No for the ticked clients (client video, 18 Dec 2026). Yes creates the tasks whose date has come. */
export async function setApplicableAction(input: unknown): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    const parsed = applySchema.safeParse(input);
    if (!parsed.success) throw new BusinessRuleError(parsed.error.issues[0]?.message ?? "Tick the clients first.");
    const v = parsed.data;
    // Only clients the person may see.
    const allowed = await prisma.client.findMany({ where: { AND: [clientScope(ctx), { id: { in: v.clientIds } }] }, select: { id: true } });
    const r = await setApplicable(ctx.organization.id, allowed.map((c) => c.id), v.itemId, v.yes, v.date ?? null);
    if (v.yes && r.changed) after(() => generateComplianceTasks(ctx.organization.id).then(() => undefined, () => undefined));
    revalidatePath("/app/trackers");
    revalidatePath("/app/compliances");
    return { ok: true, message: r.changed ? `${v.yes ? "Applicable" : "Not applicable"} for ${r.changed} client${r.changed === 1 ? "" : "s"}.${v.yes ? " Tasks whose date has come are being created." : " Tasks already created stay."}` : "Nothing to change." };
  });
}
