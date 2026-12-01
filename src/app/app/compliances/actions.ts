"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { parseForm, safeAction, zOptionalText, type ActionState } from "@/lib/actions";
import { dateOnly, formatDate } from "@/lib/dates";
import { actionContext } from "@/lib/session";
import {
  addComplianceColumn,
  completeComplianceEntry,
  complianceColumnSchema,
  complianceEntrySchema,
  createComplianceEntry,
  removeComplianceColumn,
  setAppliesToFirm,
  setExtendedDateRemark,
  updateComplianceEntry,
} from "@/lib/services/compliance";
import {
  addCustomCompliance, addExtension, bulkStart, bulkStartSchema, customComplianceSchema, extensionSchema, removeExtension, ruleSettingsSchema, saveRuleSettings, setCustomActive,
} from "@/lib/services/compliance-admin";
import { generateComplianceTasks } from "@/lib/services/compliance-autotasks";

const refresh = () => revalidatePath("/app/compliances");

export async function createComplianceEntryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(complianceEntrySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await createComplianceEntry(ctx, parsed.data, fd);
    refresh();
    return { ok: true, message: "Added to the tracker." };
  });
}

export async function updateComplianceEntryAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(complianceEntrySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await updateComplianceEntry(ctx, id, parsed.data, fd);
    refresh();
    return { ok: true, message: "Saved." };
  });
}

export async function completeComplianceEntryAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("compliance.use");
    const { nextDue } = await completeComplianceEntry(ctx, id);
    refresh();
    return { ok: true, message: nextDue ? `Marked as done. The next one is added, due ${formatDate(nextDue)}.` : "Marked as done." };
  });
}

export async function addComplianceColumnAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(complianceColumnSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await addComplianceColumn(ctx, parsed.data.label);
    refresh();
    return { ok: true, message: "Column added." };
  });
}

export async function removeComplianceColumnAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await removeComplianceColumn(ctx, id);
    refresh();
    return { ok: true, message: "Column removed." };
  });
}

const appliesSchema = z.object({ value: z.enum(["yes", "no"]) });

const extendSchema = z.object({ remark: zOptionalText(300) });

export async function setExtendedDateRemarkAction(itemId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(extendSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await setExtendedDateRemark(ctx, itemId, parsed.data.remark);
    refresh();
    return { ok: true, message: parsed.data.remark ? "Extended date saved." : "Remark cleared." };
  });
}

export async function setAppliesToFirmAction(itemId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(appliesSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await setAppliesToFirm(ctx, itemId, parsed.data.value === "yes");
    refresh();
    return { ok: true };
  });
}

// ------------------------------------------------------------------ compliance rules (Dec 2026)

const refreshRules = () => {
  revalidatePath("/app/compliances");
  revalidatePath("/app/compliances/due");
};

export async function saveRuleSettingsAction(itemId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(ruleSettingsSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await saveRuleSettings(ctx, itemId, parsed.data);
    refreshRules();
    return { ok: true, message: "Rule saved: new tasks follow it." };
  });
}

export async function bulkStartAction(itemId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(bulkStartSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    const n = await bulkStart(ctx, itemId, parsed.data.startDate);
    // Tasks whose date has come are created in the background (a large firm may take a minute or two).
    if (n) after(() => generateComplianceTasks(ctx.organization.id).then(() => undefined, () => undefined));
    refreshRules();
    return { ok: true, message: n ? `First task date set for ${n} client${n === 1 ? "" : "s"}. Tasks whose date has come are being created now.` : "Every active client with this compliance already has a date." };
  });
}

export async function addExtensionAction(itemId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(extensionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    const r = await addExtension(ctx, itemId, parsed.data);
    refreshRules();
    return { ok: true, message: `${r.label} extended to ${formatDate(dateOnly(parsed.data.dueDate))}.${r.moved ? ` ${r.moved} open filing${r.moved === 1 ? "" : "s"} moved.` : ""}` };
  });
}

export async function removeExtensionAction(extensionId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await removeExtension(ctx, extensionId);
    refreshRules();
    return { ok: true, message: "Extension removed: the usual due date applies again." };
  });
}

export async function addCustomComplianceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(customComplianceSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await addCustomCompliance(ctx, parsed.data);
    refreshRules();
    return { ok: true, message: `${parsed.data.name} added: it can now be chosen for clients.` };
  });
}

export async function removeCustomComplianceAction(itemId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    await setCustomActive(ctx, itemId, false);
    refreshRules();
    return { ok: true, message: "Removed from the list (clients that have it keep it)." };
  });
}

export async function runComplianceTasksAction(): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("compliance.manage");
    const r = await generateComplianceTasks(ctx.organization.id);
    refreshRules();
    revalidatePath("/app/tasks");
    return { ok: true, message: r.created ? `${r.created} task${r.created === 1 ? "" : "s"} created${r.unallocated ? ` (${r.unallocated} went to the fallback person: no team)` : ""}.${r.pending ? ` ${r.pending} more follow in the next run.` : ""}` : "Nothing to create: every task whose date has come exists." };
  });
}
