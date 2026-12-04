"use server";

import { revalidatePath } from "next/cache";
import { parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { acknowledgeRules } from "@/lib/services/office-rules";
import { removeRuleSection, resetRuleSection, ruleSectionSchema, saveRuleSection } from "@/lib/services/office-rule-sections";

export async function acceptRulesAction(): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("app.use");
    await acknowledgeRules(ctx);
    revalidatePath("/app", "layout");
    return { ok: true, message: "Thank you. Your acceptance is recorded." };
  });
}

// ---------------------------------------------------------------- administrators: add / edit rules (4 Dec 2026)

export async function saveRuleSectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const parsed = parseForm(ruleSectionSchema, fd);
    if (!parsed.success) return parsed.state;
    const isNew = !parsed.data.key;
    await saveRuleSection(ctx, parsed.data);
    revalidatePath("/app", "layout");
    return { ok: true, message: isNew ? "Rule added. Everyone will be asked to accept the rules again." : "Rules saved. Everyone will be asked to accept the rules again." };
  });
}

export async function resetRuleSectionAction(key: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    await resetRuleSection(ctx, key);
    revalidatePath("/app", "layout");
    return { ok: true, message: "Back to the standard text." };
  });
}

export async function removeRuleSectionAction(key: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    await removeRuleSection(ctx, key);
    revalidatePath("/app", "layout");
    return { ok: true, message: "Rule section removed." };
  });
}
