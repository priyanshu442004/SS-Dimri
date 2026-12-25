"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseForm, safeAction, zIsoDate, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { addClientHolidays, holidaySchema, removeClientHoliday, removeWeeklyTiming, saveTaxProfile, saveWeeklyTiming, taxProfileSchema, weekFromForm } from "@/lib/services/client-calendar";

const refresh = (clientId: string) => { revalidatePath(`/app/clients/${clientId}`); revalidatePath("/app/attendance"); };

export async function addClientHolidayAction(clientId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const v = parseForm(holidaySchema, fd);
  if (!v.success) return v.state;
  return safeAction(async () => {
    const message = await addClientHolidays(await actionContext("clients.use"), clientId, v.data);
    refresh(clientId);
    return { ok: true, message };
  });
}

export async function removeClientHolidayAction(clientId: string, id: string): Promise<ActionState> {
  return safeAction(async () => {
    await removeClientHoliday(await actionContext("clients.use"), clientId, id);
    refresh(clientId);
    return { ok: true, message: "Removed from the list." };
  });
}

export async function saveWeeklyTimingAction(clientId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const v = parseForm(z.object({ effectiveFrom: zIsoDate }), fd);
  if (!v.success) return v.state;
  return safeAction(async () => {
    const message = await saveWeeklyTiming(await actionContext("clients.edit"), clientId, v.data.effectiveFrom, weekFromForm(fd));
    refresh(clientId);
    return { ok: true, message };
  });
}

export async function removeWeeklyTimingAction(clientId: string, id: string): Promise<ActionState> {
  return safeAction(async () => {
    await removeWeeklyTiming(await actionContext("clients.edit"), clientId, id);
    refresh(clientId);
    return { ok: true, message: "Planned change removed." };
  });
}

export async function saveTaxProfileAction(clientId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const v = parseForm(taxProfileSchema, fd);
  if (!v.success) return v.state;
  return safeAction(async () => {
    await saveTaxProfile(await actionContext("clients.edit"), clientId, v.data);
    refresh(clientId);
    revalidatePath("/app/trackers");
    return { ok: true, message: "Saved." };
  });
}
