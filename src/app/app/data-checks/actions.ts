"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { closeRemovedTasks } from "@/lib/services/compliance-cleanup";
import { joinTypedNames } from "@/lib/services/data-checks";

const closeSchema = z.object({ ids: z.array(z.uuid()).min(1).max(3000), note: z.string().trim().max(300) });

/** Closes the ticked tasks of compliances the client no longer has, together. */
export async function closeRemovedTasksAction(input: { ids: string[]; note: string }): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const v = closeSchema.safeParse(input);
    if (!v.success) return { ok: false, message: "Tick the tasks to close first." };
    const n = await closeRemovedTasks(ctx, v.data.ids, v.data.note);
    revalidatePath("/app/data-checks");
    return { ok: true, message: `${n} task${n === 1 ? "" : "s"} closed as not applicable.` };
  });
}

const joinSchema = z.array(z.object({ key: z.string().min(1).max(300), clientId: z.uuid() })).min(1).max(500);

/** Joins names typed by hand to the client they mean. */
export async function joinNamesAction(pairs: { key: string; clientId: string }[]): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const v = joinSchema.safeParse(pairs);
    if (!v.success) return { ok: false, message: "Choose the client first." };
    const n = await joinTypedNames(ctx, v.data);
    revalidatePath("/app/data-checks");
    return { ok: true, message: `${n} record${n === 1 ? "" : "s"} now carr${n === 1 ? "ies" : "y"} the client's name.` };
  });
}
