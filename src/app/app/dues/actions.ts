"use server";

import { revalidatePath } from "next/cache";
import { parseForm, safeAction, type ActionState } from "@/lib/actions";
import { formatDate } from "@/lib/dates";
import { actionContext } from "@/lib/session";
import {
  attachInvoice, createInvoice, debtorCardSchema, debtorSettingsSchema, followUpSchema, inr, invoiceSchema, logFollowUp, previewInvoiceImport, receiptSchema, recordReceipt, remindClient,
  invoiceStateSchema, removePayment, runInvoiceImport, saveDebtorSettings, setInvoiceState, updateDebtor,
} from "@/lib/services/debtors";
import { hasFile } from "@/lib/services/files";
import type { SheetPreview, SheetPreviewResult, SheetRunResult } from "@/components/sheet-import";

// Rights are checked in the service: a follow-up owner has "app.use" only, invoices and payments need "dues.manage".
const refresh = (clientId?: string) => {
  if (clientId) { revalidatePath(`/app/dues/${clientId}`); revalidatePath(`/app/reports/clients/${clientId}`); }
  revalidatePath("/app/dues");
  revalidatePath("/app/timesheet");
  revalidatePath("/app");
};

export async function addInvoiceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(invoiceSchema, fd);
  const clientId = String(fd.get("clientId") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) return { ok: false, fieldErrors: { ...(parsed.success ? {} : parsed.state.fieldErrors), clientId: ["Choose the client"] } };
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("dues.manage");
    const file = fd.get("file");
    await createInvoice(ctx, clientId, parsed.data, hasFile(file) ? file : null);
    refresh(clientId);
    return { ok: true, message: "Invoice recorded. The client is on the debtors list." };
  });
}

export async function attachInvoiceAction(clientId: string, dueId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("dues.manage");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose the invoice file first." };
    await attachInvoice(ctx, dueId, file);
    refresh(clientId);
    return { ok: true, message: "Invoice copy attached. It goes with every reminder." };
  });
}

export async function receiptAction(clientId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(receiptSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("dues.manage");
    const r = await recordReceipt(ctx, clientId, parsed.data);
    refresh(clientId);
    return { ok: true, message: `Payment recorded${r.invoices > 1 ? ` on ${r.invoices} invoices` : ""}. ${r.balance ? `Balance: ${inr(r.balance)}.` : "Nothing is outstanding now."}` };
  });
}

export async function removePaymentAction(paymentId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("dues.manage");
    refresh(await removePayment(ctx, paymentId));
    return { ok: true, message: "Payment removed; the balance is open again." };
  });
}

export async function invoiceStateAction(clientId: string, dueId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(invoiceStateSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("dues.manage");
    await setInvoiceState(ctx, dueId, parsed.data);
    refresh(clientId);
    return { ok: true, message: parsed.data.status === "OPEN" ? "The invoice is open again." : "The balance is written off." };
  });
}

export async function followUpAction(clientId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(followUpSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("app.use");
    const next = await logFollowUp(ctx, clientId, parsed.data);
    refresh(clientId);
    return { ok: true, message: `Follow-up saved. Next: ${formatDate(next)}, it will be in the morning plan that day.` };
  });
}

export async function debtorCardAction(clientId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(debtorCardSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("dues.manage");
    await updateDebtor(ctx, clientId, parsed.data);
    refresh(clientId);
    return { ok: true, message: "Saved." };
  });
}

export async function remindAction(clientId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("app.use");
    const message = await remindClient(ctx, clientId);
    refresh(clientId);
    return { ok: true, message };
  });
}

export async function debtorSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(debtorSettingsSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    await saveDebtorSettings(ctx, parsed.data);
    refresh();
    return { ok: true, message: parsed.data.autoRemind ? "Wording approved. Clients whose invoices are past the due date are now reminded automatically, between 9 am and 6 pm." : "Wording approved. Automatic reminders are off; “Send reminder” uses this wording." };
  });
}

export async function previewInvoicesAction(fd: FormData): Promise<SheetPreviewResult> {
  let preview: SheetPreview | null = null;
  const r = await safeAction(async () => {
    const ctx = await actionContext("dues.manage");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose an Excel or CSV file first." };
    preview = await previewInvoiceImport(ctx, file);
  });
  if (r.ok === false || !preview) return { ok: false, message: r.message ?? "Something went wrong. Please try again." };
  return { ok: true, preview };
}

export async function runInvoicesAction(fd: FormData): Promise<SheetRunResult> {
  let failures: { row: number; message: string }[] = [];
  const r = await safeAction(async () => {
    const ctx = await actionContext("dues.manage");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose an Excel or CSV file first." };
    const out = await runInvoiceImport(ctx, file);
    failures = out.rejected.map((x) => ({ row: x.row, message: `${x.name || "—"}: ${x.errors.join("; ")}` }));
    refresh();
    return { ok: true, message: `${out.saved} invoice${out.saved === 1 ? "" : "s"} imported.${out.rejected.length ? ` ${out.rejected.length} rejected, see below.` : ""}` };
  });
  return { ok: r.ok !== false, message: r.message ?? "Something went wrong. Please try again.", failures };
}
