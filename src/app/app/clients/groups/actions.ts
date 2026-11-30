"use server";

import { revalidatePath } from "next/cache";
import { parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { addToGroup, createGroup, deleteGroup, groupAddSchema, groupCreateSchema, groupRenameSchema, removeFromGroup, renameGroup } from "@/lib/services/client-groups";

const done = () => { revalidatePath("/app/clients", "layout"); };

export async function createGroupAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(groupCreateSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("clients.edit");
    const r = await createGroup(ctx, parsed.data);
    done();
    return { ok: true, message: `Group "${r.name}" saved with ${r.added} client${r.added === 1 ? "" : "s"}${r.moved ? ` (${r.moved} moved from another group)` : ""}.` };
  });
}

export async function quickGroupAction(name: string, ids: string[]): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("clients.edit");
    const r = await createGroup(ctx, { name, "clientIds[]": ids });
    done();
    return { ok: true, message: `Group "${r.name}" made with ${r.added} clients.` };
  });
}

export async function addToGroupAction(groupId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(groupAddSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("clients.edit");
    const r = await addToGroup(ctx, groupId, parsed.data["clientIds[]"]);
    done();
    return { ok: true, message: `${r.added} client${r.added === 1 ? "" : "s"} added to ${r.name}.` };
  });
}

export async function removeFromGroupAction(clientId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("clients.edit");
    const name = await removeFromGroup(ctx, clientId);
    done();
    return { ok: true, message: `${name} is no longer in the group.` };
  });
}

export async function renameGroupAction(groupId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(groupRenameSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("clients.edit");
    await renameGroup(ctx, groupId, parsed.data);
    done();
    return { ok: true, message: "Group renamed." };
  });
}

export async function deleteGroupAction(groupId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("clients.edit");
    const name = await deleteGroup(ctx, groupId);
    done();
    return { ok: true, message: `Group "${name}" deleted; its clients are kept.` };
  });
}
