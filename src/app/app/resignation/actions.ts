"use server";

import { revalidatePath } from "next/cache";
import { parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { applyResignation, applySchema, decideResignation, decideSchema, withdrawResignation } from "@/lib/services/resignations";

const refresh = () => { revalidatePath("/app/resignation"); revalidatePath("/app/notifications"); revalidatePath("/app/employees"); };

export async function applyResignationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(applySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext();
    await applyResignation(ctx, parsed.data);
    refresh();
    return { ok: true, message: "Resignation sent to the administrator for approval." };
  });
}

export async function withdrawResignationAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext();
    await withdrawResignation(ctx, id);
    refresh();
    return { ok: true, message: "Resignation withdrawn." };
  });
}

export async function decideResignationAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(decideSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("employees.manage");
    await decideResignation(ctx, id, parsed.data);
    refresh();
    return { ok: true, message: parsed.data.decision === "approve" ? "Resignation accepted. The letter is ready; the person moves to Ex-Employees after the last working day." : "Resignation not accepted. The person is told." };
  });
}
