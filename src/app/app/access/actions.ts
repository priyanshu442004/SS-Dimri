"use server";

import { revalidatePath } from "next/cache";
import { BusinessRuleError, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { parseScope } from "@/lib/domain/access-restrictions";
import { saveAccessRule } from "@/lib/services/access-restrictions";

const isId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

export async function saveAccessRuleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("access.manage");
    const scope = parseScope(fd.get("kind"), fd.get("key"));
    if (!scope) throw new BusinessRuleError("Choose a role, team or person first.");
    const ids = (k: string) => [...new Set(fd.getAll(k).map(String).filter(isId))];
    const r = await saveAccessRule(ctx, scope.kind, scope.key, { employees: ids("hideEmployee"), clients: ids("hideClient") });
    revalidatePath("/app", "layout");
    if (!r.hiddenEmployees && !r.hiddenClients) return { ok: true, message: "Saved — nothing is hidden: they see every staff member and client their role allows." };
    return { ok: true, message: `Saved — ${r.hiddenEmployees} staff member${r.hiddenEmployees === 1 ? "" : "s"} and ${r.hiddenClients} client${r.hiddenClients === 1 ? "" : "s"} hidden.` };
  });
}
