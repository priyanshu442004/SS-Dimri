"use server";

import { revalidatePath } from "next/cache";
import { parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { placeSchema, removePlace, savePlace } from "@/lib/services/geofence";

/** Add a location where attendance may be marked: the office (clientId null) or one of a client's. */
export async function savePlaceAction(clientId: string | null, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(placeSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext(clientId ? "clients.use" : "org.manage");
    await savePlace(ctx, clientId, parsed.data);
    revalidatePath(clientId ? `/app/clients/${clientId}` : "/app/settings");
    return { ok: true, message: `Location “${parsed.data.name}” added. Attendance there is now checked against it.` };
  });
}

export async function removePlaceAction(placeId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("clients.use");
    const name = await removePlace(ctx, placeId);
    revalidatePath("/app", "layout");
    return { ok: true, message: `Location “${name}” removed.` };
  });
}
