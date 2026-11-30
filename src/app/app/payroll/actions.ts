"use server";

import { revalidatePath } from "next/cache";
import { parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { addAdvance, advanceDecisionSchema, advanceEditSchema, advanceRequestSchema, advanceSchema, cancelConveyance, conveyanceDecisionSchema, conveyanceSchema, decideAdvanceRequest, decideConveyance, deleteAdvance, editAdvance, requestAdvance, submitConveyance, withdrawAdvanceRequest } from "@/lib/services/claims";
import { deleteSalary, editSalary, salaryEditSchema, salarySchema, setSalary } from "@/lib/services/payroll";
import { previewSalaryImport, runSalaryImport } from "@/lib/services/salary-import";
import { previewConveyanceImport, runConveyanceImport } from "@/lib/services/conveyance-import";
import { hasFile } from "@/lib/services/files";
import type { SheetPreview, SheetPreviewResult, SheetRunResult } from "@/components/sheet-import";

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

// Salaries can be fixed by managers (their team) and administrators (everyone); the service checks whose.
export async function setSalaryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(salarySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    const r = await setSalary(ctx, parsed.data);
    revalidatePath("/app/payroll");
    return { ok: true, message: `${r.name}: salary ${inr(r.amount)} ${r.period === "ANNUAL" ? "a year" : "a month"} from ${parsed.data.effectiveFrom}. They are notified.` };
  });
}

export async function editSalaryAction(recordId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(salaryEditSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    await editSalary(ctx, recordId, parsed.data);
    revalidatePath("/app/payroll");
    return { ok: true, message: "Salary entry corrected." };
  });
}

export async function deleteSalaryAction(recordId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    await deleteSalary(ctx, recordId);
    revalidatePath("/app/payroll");
    return { ok: true, message: "Salary entry removed. The earlier salary applies again." };
  });
}

// ---------------------------------------------------------------- conveyance claims and advances (tracker S.No. 84, 85)


export async function submitConveyanceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(conveyanceSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    const claim = await submitConveyance(ctx, parsed.data, fd);
    revalidatePath("/app/payroll");
    return { ok: true, message: `Conveyance claim of ${inr(Number(claim.amount))}${claim.km ? ` (${Number(claim.km)} km for office)` : ""} sent for approval. Once approved it is paid with that month's salary.` };
  });
}

export async function cancelConveyanceAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    await cancelConveyance(ctx, id);
    revalidatePath("/app/payroll");
    return { ok: true, message: "Claim withdrawn." };
  });
}

export async function decideConveyanceAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(conveyanceDecisionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("payroll.manage");
    await decideConveyance(ctx, id, parsed.data);
    revalidatePath("/app/payroll");
    revalidatePath("/app/notifications");
    return { ok: true, message: parsed.data.decision === "approve" ? "Approved: it is added to that month's salary." : "Claim rejected." };
  });
}

export async function addAdvanceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(advanceSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("payroll.manage");
    const name = await addAdvance(ctx, parsed.data);
    revalidatePath("/app/payroll");
    return { ok: true, message: `Advance of ${inr(parsed.data.amount)} recorded for ${name}: ${inr(parsed.data.monthlyDeduction)} a month is deducted from ${parsed.data.startMonth}.` };
  });
}

export async function editAdvanceAction(id: string, month: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(advanceEditSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("payroll.manage");
    await editAdvance(ctx, id, parsed.data, month);
    revalidatePath("/app/payroll");
    return { ok: true, message: parsed.data.close === "close" ? "Advance closed: no more deductions." : parsed.data.close === "reopen" ? "Advance reopened." : "Advance updated." };
  });
}

export async function deleteAdvanceAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("payroll.manage");
    await deleteAdvance(ctx, id);
    revalidatePath("/app/payroll");
    return { ok: true, message: "Advance removed." };
  });
}

// ---------------------------------------------------------------- advance requests (tracker S.No. 126)

export async function requestAdvanceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(advanceRequestSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    const months = await requestAdvance(ctx, parsed.data);
    revalidatePath("/app/payroll");
    return { ok: true, message: `Advance request of ${inr(parsed.data.amount)} sent (${inr(parsed.data.monthlyDeduction)} a month, ${months} month${months === 1 ? "" : "s"}). You are told when it is decided.` };
  });
}

export async function withdrawAdvanceRequestAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    await withdrawAdvanceRequest(ctx, id);
    revalidatePath("/app/payroll");
    return { ok: true, message: "Request withdrawn." };
  });
}

export async function decideAdvanceRequestAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(advanceDecisionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("payroll.manage");
    const r = await decideAdvanceRequest(ctx, id, parsed.data);
    revalidatePath("/app/payroll");
    revalidatePath("/app/notifications");
    return { ok: true, message: r.approve ? `Approved: ${inr(r.amount)} for ${r.name}, ${inr(r.emi)} a month from ${r.startMonth}. It is now in Payroll → Advances.` : "Request rejected." };
  });
}

// ---------------------------------------------------------------- Excel imports (tracker S.No. 103, 127)

async function sheetPreview(fd: FormData, run: (ctx: Awaited<ReturnType<typeof actionContext>>, file: File) => Promise<SheetPreview>, cap: "payroll.view_own" | "payroll.manage"): Promise<SheetPreviewResult> {
  let preview: SheetPreview | null = null;
  const r = await safeAction(async () => {
    const ctx = await actionContext(cap);
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose an Excel or CSV file first." };
    preview = await run(ctx, file);
  });
  if (r.ok === false || !preview) return { ok: false, message: r.message ?? "Something went wrong. Please try again." };
  return { ok: true, preview };
}

export async function previewSalaryImportAction(fd: FormData): Promise<SheetPreviewResult> {
  return sheetPreview(fd, previewSalaryImport, "payroll.view_own");
}

export async function runSalaryImportAction(fd: FormData): Promise<SheetRunResult> {
  let failures: { row: number; message: string }[] = [];
  const r = await safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose an Excel or CSV file first." };
    const out = await runSalaryImport(ctx, file);
    failures = out.failures;
    revalidatePath("/app/payroll");
    return { ok: out.saved > 0, message: `${out.saved} salar${out.saved === 1 ? "y" : "ies"} changed.${out.failures.length ? ` ${out.failures.length} not saved — see below.` : ""} Each person is notified.` };
  });
  return { ok: r.ok !== false, message: r.message ?? "Something went wrong. Please try again.", failures };
}

export async function previewConveyanceImportAction(fd: FormData): Promise<SheetPreviewResult> {
  return sheetPreview(fd, previewConveyanceImport, "payroll.view_own");
}

export async function runConveyanceImportAction(fd: FormData): Promise<SheetRunResult> {
  const r = await safeAction(async () => {
    const ctx = await actionContext("payroll.view_own");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, message: "Choose an Excel or CSV file first." };
    const out = await runConveyanceImport(ctx, file, fd.get("approve") === "on");
    revalidatePath("/app/payroll");
    revalidatePath("/app/notifications");
    return { ok: true, message: `${out.saved} claim${out.saved === 1 ? "" : "s"} imported (${inr(out.total)}).${out.approved ? " Approved: added to that month's salary." : " Sent for approval."}` };
  });
  return { ok: r.ok !== false, message: r.message ?? "Something went wrong. Please try again." };
}
