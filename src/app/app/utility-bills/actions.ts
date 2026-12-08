"use server";

import { revalidatePath } from "next/cache";
import { parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { hasFile } from "@/lib/services/files";
import {
  billSchema, createBill, markBillPaid, paySchema, previewBillImport, runBillImport, setBillActive, updateBill, verifyBillPayment,
} from "@/lib/services/utility-bills";
import type { SheetPreview, SheetPreviewResult, SheetRunResult } from "@/components/sheet-import";

const refresh = (id?: string) => {
  revalidatePath("/app/utility-bills");
  if (id) revalidatePath(`/app/utility-bills/${id}`);
  revalidatePath("/app/timesheet");
  revalidatePath("/app/trackers");
  revalidatePath("/app");
};

export async function saveBillAction(id: string | null, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(billSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("app.use");
    if (id) await updateBill(ctx, id, parsed.data);
    else await createBill(ctx, parsed.data);
    refresh(id ?? undefined);
    return { ok: true, message: id ? "Bill updated." : `${parsed.data.name} added. The Maker and Checker are reminded from the internal due date.` };
  });
}

export async function payBillAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(paySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("app.use");
    const r = await markBillPaid(ctx, parsed.data);
    refresh(parsed.data.billId);
    return { ok: true, message: `Marked paid — reminders stopped.${r.next ? " The bill has moved to its next cycle." : ""}` };
  });
}

export async function verifyPaymentAction(paymentId: string, billId: string, ok: boolean, _p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("app.use");
    await verifyBillPayment(ctx, paymentId, ok, String(fd.get("remark") ?? ""));
    refresh(billId);
    return { ok: true, message: ok ? "Payment verified." : "Query sent to the Maker." };
  });
}

export async function setBillActiveAction(id: string, active: boolean): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("utilities.manage");
    await setBillActive(ctx, id, active);
    refresh(id);
    return { ok: true, message: active ? "Bill restarted." : "Bill stopped: no more reminders." };
  });
}

export async function previewBillImportAction(fd: FormData): Promise<SheetPreviewResult> {
  let preview: SheetPreview | null = null;
  const r = await safeAction(async () => {
    const ctx = await actionContext("utilities.manage");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose an Excel or CSV file first." };
    preview = await previewBillImport(ctx, file);
  });
  if (r.ok === false || !preview) return { ok: false, message: r.message ?? "Something went wrong. Please try again." };
  return { ok: true, preview };
}

export async function runBillImportAction(fd: FormData): Promise<SheetRunResult> {
  let failures: { row: number; message: string }[] = [];
  const r = await safeAction(async () => {
    const ctx = await actionContext("utilities.manage");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose an Excel or CSV file first." };
    const out = await runBillImport(ctx, file);
    failures = out.rejected.map((x) => ({ row: x.row, message: `${x.name || "—"}: ${x.errors.join("; ")}` }));
    refresh();
    return { ok: true, message: `${out.saved} bill${out.saved === 1 ? "" : "s"} imported.${out.rejected.length ? ` ${out.rejected.length} row${out.rejected.length === 1 ? "" : "s"} rejected — see below.` : ""}` };
  });
  return { ok: r.ok !== false, message: r.message ?? "Something went wrong. Please try again.", failures };
}
