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
    const manualEmployees = fd.get("staffMode") === "MANUAL";
    const manualClients = fd.get("clientMode") === "MANUAL";
    const r = await saveAccessRule(ctx, scope.kind, scope.key, { employees: ids("hideEmployee"), clients: ids("hideClient"), manualEmployees, manualClients });
    revalidatePath("/app", "layout");
    const part = (manual: boolean, hidden: number, word: string) => (manual ? `${word}: selected manually (${hidden} not selected)` : `${word}: all`);
    return { ok: true, message: `Saved — ${part(r.manualClients, r.hiddenClients, "Clients")}; ${part(r.manualEmployees, r.hiddenEmployees, "Staff")}.` };
  });
}
