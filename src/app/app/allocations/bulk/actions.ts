"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { bulkAllocate, bulkAllocateSchema, bulkTransfer, bulkTransferSchema } from "@/lib/services/allocation-bulk";
import { createHandover, endHandover, handoverSchema } from "@/lib/services/handovers";
import { allocateWaiting } from "@/lib/services/compliance-autotasks";
import type { BulkState } from "./forms";

const summary = (results: { ok: boolean }[], what: string) => {
  const ok = results.filter((r) => r.ok).length;
  return ok === results.length ? `${what}: all ${ok} done.` : ok ? `${what}: ${ok} of ${results.length} done — see why the rest were not.` : `${what}: nothing was saved — see why below.`;
};

export async function bulkAllocateAction(_p: BulkState, fd: FormData): Promise<BulkState> {
  const parsed = parseForm(bulkAllocateSchema, fd);
  if (!parsed.success) return parsed.state;
  let results: BulkState["results"] = [];
  const state = await safeAction(async () => {
    const ctx = await actionContext("allocations.manage");
    results = await bulkAllocate(ctx, parsed.data);
    after(() => allocateWaiting(ctx.organization.id)); // tasks waiting for a team go to it (26 Dec 2026)
    revalidatePath("/app/allocations");
    return { ok: results.some((r) => r.ok), message: summary(results, "Allocation") };
  });
  return { ...state, results };
}

export async function bulkTransferAction(_p: BulkState, fd: FormData): Promise<BulkState> {
  const parsed = parseForm(bulkTransferSchema, fd);
  if (!parsed.success) return parsed.state;
  let results: BulkState["results"] = [];
  const state = await safeAction(async () => {
    const ctx = await actionContext("allocations.manage");
    results = await bulkTransfer(ctx, parsed.data);
    after(() => allocateWaiting(ctx.organization.id));
    revalidatePath("/app/allocations");
    return { ok: results.some((r) => r.ok), message: summary(results, "Transfer") };
  });
  return { ...state, results };
}

// ---------------------------------------------------------------- temporary handover (tracker S.No. 128)

export async function createHandoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(handoverSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("allocations.manage");
    const r = await createHandover(ctx, parsed.data);
    revalidatePath("/app/allocations", "layout");
    return { ok: true, message: `${r.to} covers for ${r.from} ${r.startsNow ? "from today" : `from ${parsed.data.startDate}`} to ${parsed.data.endDate}. Everything goes back by itself after the last day.` };
  });
}

export async function endHandoverAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("allocations.manage");
    const r = await endHandover(ctx, id);
    revalidatePath("/app/allocations", "layout");
    return { ok: true, message: r === "cancelled" ? "Handover cancelled before it started." : "Ended: open tasks, clients and approvals are back with the person." };
  });
}
