"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { prisma } from "@/lib/db";
import { clientScope, isPortal } from "@/lib/services/clients";
import { hasFile, storeUpload } from "@/lib/services/files";
import { portalSchema, savePortalLogin } from "@/lib/services/portal-logins";
import { addRecord, entryVisible, hrefOfTarget, saveRow, saveTrustRegistration } from "@/lib/services/tracker-registers";
import { setApplicable } from "@/lib/services/client-compliances";
import { generateComplianceTasks } from "@/lib/services/compliance-autotasks";
import { z } from "zod";
import { BusinessRuleError, parseForm, safeAction, zIsoDate, type ActionState } from "@/lib/actions";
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
export async function tickStepAction(taskId: string, stageNo: number, filing?: { reference: string; filedOn: string }): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    const f = z.object({ reference: z.string().max(100), filedOn: zIsoDate }).optional().safeParse(filing);
    if (!f.success) throw new BusinessRuleError("Enter the number and the date of filing.");
    await setTaskStage(ctx, taskId, stageNo, undefined, f.data);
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
    const r = await setApplicable(ctx.organization.id, allowed.map((c) => c.id), v.itemId, v.yes, v.date ?? null, ctx.user.id);
    if (v.yes && r.changed) after(() => generateComplianceTasks(ctx.organization.id).then(() => undefined, () => undefined));
    revalidatePath("/app/trackers");
    revalidatePath("/app/compliances");
    revalidatePath("/app/tasks");
    revalidatePath("/app/timesheet");
    const check = r.warnings.length ? ` Check: ${r.warnings.slice(0, 2).join(" ")}${r.warnings.length > 2 ? ` (and ${r.warnings.length - 2} more, see Set-up checks)` : ""}` : "";
    return { ok: true, message: r.changed ? `${v.yes ? "Applicable" : "Not applicable"} for ${r.changed} client${r.changed === 1 ? "" : "s"}.${v.yes ? " Tasks whose date has come are being created." : r.closed ? ` ${r.closed} open task${r.closed === 1 ? "" : "s"} closed.` : ""}${check}` : "Nothing to change." };
  });
}

// ------------------------------------------------------------------ registers (S.No. 212–228, 25 Dec 2026)

const pickSchema = z.object({ clientId: z.uuid(), itemId: z.uuid(), key: z.string().min(1).max(60) });
const targetSchema = z.union([
  z.object({ e: z.uuid() }).strict(), z.object({ r: z.uuid() }).strict(),
  z.object({ c: z.uuid(), reg: z.string().max(16), p: z.string().max(30), l: z.string().max(40) }).strict(), z.object({ pick: pickSchema }).strict(),
]);
const text = z.string().max(2000).nullable().optional();
const patchSchema = z.object({ status: z.string().max(24).optional(), reason: text, reference: text, filedOn: text, remark: text, nextAction: text, nextActionOn: text, values: z.record(z.string().max(30), z.string().max(2000).nullable()).optional() });

function refreshTrackers() {
  revalidatePath("/app/trackers");
  revalidatePath("/app/trackers/row");
  revalidatePath("/app/tasks");
  revalidatePath("/app/timesheet");
}

/** Saves one row of a tracker: from the table (status, reason, ARN) or from its own page (every field). */
export async function saveRowAction(target: unknown, patch: unknown): Promise<ActionState & { href?: string }> {
  let href: string | undefined;
  const r = await safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    const t = targetSchema.safeParse(target), p = patchSchema.safeParse(patch);
    if (!t.success || !p.success) throw new BusinessRuleError("Check what you entered and try again.");
    const saved = await saveRow(ctx, t.data, p.data);
    href = hrefOfTarget(saved.target);
    refreshTrackers();
    return { ok: true, message: saved.message };
  });
  return { ...r, href };
}

/** The detail page's form: "v.<field>" are the tracker's own fields. */
export async function saveRowFormAction(target: unknown, _p: ActionState, fd: FormData): Promise<ActionState> {
  const values: Record<string, string> = {}, patch: Record<string, unknown> = {};
  for (const [k, v] of fd.entries()) {
    if (typeof v !== "string") continue;
    if (k.startsWith("v.")) values[k.slice(2)] = v;
    else if (["status", "reason", "reference", "filedOn", "remark", "nextAction", "nextActionOn"].includes(k)) patch[k] = v;
  }
  if (patch.status === "") delete patch.status;
  const r = await saveRowAction(target, { ...patch, ...(Object.keys(values).length ? { values } : {}) });
  const isNew = !!target && typeof target === "object" && !("e" in target) && !("r" in target);
  if (r.ok !== false && isNew && r.href) redirect(r.href);
  return { ok: r.ok, message: r.message };
}

export async function addRecordAction(register: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    const clientId = String(fd.get("clientId") ?? "");
    if (!z.uuid().safeParse(clientId).success) return { ok: false, message: "Choose the client.", fieldErrors: { clientId: ["Choose the client"] } };
    const raw = Object.fromEntries([...fd.entries()].flatMap(([k, v]) => (k.startsWith("v.") && typeof v === "string" ? [[k.slice(2), v]] : [])));
    const id = await addRecord(ctx, register, clientId, raw);
    refreshTrackers();
    redirect(hrefOfTarget({ r: id }));
  });
}

/** Login ID / password and the login check of one portal (S.No. 214). */
export async function savePortalLoginAction(clientId: string, portal: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("clients.use");
    if (!z.uuid().safeParse(clientId).success || !isPortal(portal)) throw new BusinessRuleError("Unknown portal.");
    if (!(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] }, select: { id: true } }))) throw new BusinessRuleError("Client not found.");
    const v = parseForm(portalSchema, fd);
    if (!v.success) return v.state;
    const message = await savePortalLogin(ctx, clientId, portal, v.data);
    revalidatePath(`/app/clients/${clientId}`);
    refreshTrackers();
    return { ok: true, message };
  });
}

/** Acknowledgement of a filed return: kept with the client's documents and linked on the row. */
export async function uploadAckAction(entryId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose the file first." };
    const e = z.uuid().safeParse(entryId).success ? await prisma.complianceEntry.findFirst({ where: { AND: [{ id: entryId, organizationId: ctx.organization.id }, entryVisible(ctx)] }, select: { id: true, clientId: true, trackerValues: true, periodLabel: true, item: { select: { name: true } } } }) : null;
    if (!e?.clientId) throw new BusinessRuleError("This return was not found.");
    const stored = await storeUpload(ctx, file, { area: "clients", ownerId: e.clientId });
    await prisma.$transaction(async (tx) => {
      await tx.clientDocument.create({ data: { clientId: e.clientId!, fileId: stored.id, type: "OTHER", title: `Acknowledgement – ${e.item?.name ?? "return"} ${e.periodLabel ?? ""}`.trim().slice(0, 200) } });
      await tx.complianceEntry.update({ where: { id: e.id }, data: { trackerValues: { ...(e.trackerValues as object), ackFileId: stored.id } } });
    });
    refreshTrackers();
    return { ok: true, message: "Acknowledgement uploaded. It is also in the client's documents." };
  });
}

/** 12AB / 80G registration of a trust (S.No. 223). */
export async function saveTrustRegAction(clientId: string, kind: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    if (!z.uuid().safeParse(clientId).success || !["12AB", "80G"].includes(kind)) throw new BusinessRuleError("Unknown registration.");
    await saveTrustRegistration(ctx, clientId, kind, Object.fromEntries([...fd.entries()].flatMap(([k, v]) => (k.startsWith("v.") && typeof v === "string" ? [[k.slice(2), v]] : []))));
    refreshTrackers();
    return { ok: true, message: `${kind} registration saved.` };
  });
}
