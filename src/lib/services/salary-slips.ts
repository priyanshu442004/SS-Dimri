import "server-only";
import { zipSync } from "fflate";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { htmlToPdfs } from "@/lib/pdf";
import { salarySlipHtml, slipFileName, websiteFromEmail, type SlipFirm, type SlipInput } from "@/lib/domain/salary-slip";
import { payrollForMonth } from "./payroll";

// Salary slips in the firm's format (25 Nov 2026), as PDF: one person's slip (their own, or anyone's
// for an administrator), or every slip of a month in one ZIP.

/**
 * The letterhead (Settings → Organization → Letterhead, tracker S.No. 114): each part falls back to
 * the firm's registration details. Only the office phone and website are printed — never the
 * contact person's mobile or e-mail.
 */
export async function firmLetterhead(organizationId: string): Promise<SlipFirm> {
  const o = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { tradeName: true, contactEmail: true, address: true, contactPhone: true, letterheadName: true, letterheadTagline: true, letterheadAddress: true, letterheadPhone: true, letterheadWebsite: true, letterheadLogo: true },
  });
  return {
    name: o.letterheadName || o.tradeName,
    tagline: o.letterheadTagline || null,
    address: o.letterheadAddress || o.address?.split(/\n/)[0]?.slice(0, 160) || null,
    phone: o.letterheadPhone || o.contactPhone || null,
    website: o.letterheadWebsite || websiteFromEmail(o.contactEmail),
    logo: o.letterheadLogo || null,
  };
}

/** Slip documents for the month: one person, or (administrators) everyone on the payroll. */
export async function slipInputs(ctx: AppContext, month: string, employeeId?: string): Promise<SlipInput[]> {
  if (employeeId && employeeId !== ctx.employee?.id && !can(ctx, "payroll.manage")) return [];
  if (!employeeId && !can(ctx, "payroll.manage")) return [];
  const [p, firm] = await Promise.all([payrollForMonth(ctx, month, employeeId), firmLetterhead(ctx.organization.id)]);
  if (p.isOwner) return [];
  return p.rows.map((row) => ({ firm, month, daysInMonth: p.daysInMonth, complete: p.complete, payDay: p.policy.row.salaryPayDay, row }));
}

export async function slipPdf(ctx: AppContext, month: string, employeeId: string) {
  const [input] = await slipInputs(ctx, month, employeeId);
  if (!input) return null;
  const [pdf] = await htmlToPdfs([salarySlipHtml(input)], { margin: "14mm" });
  return { pdf, fileName: slipFileName(input.row, month) };
}

export async function slipsZip(ctx: AppContext, month: string) {
  const inputs = await slipInputs(ctx, month);
  if (!inputs.length) return null;
  const pdfs = await htmlToPdfs(inputs.map(salarySlipHtml), { margin: "14mm" });
  const files: Record<string, Uint8Array> = {};
  inputs.forEach((i, n) => { files[slipFileName(i.row, month)] = new Uint8Array(pdfs[n]); });
  return { zip: zipSync(files, { level: 6 }), count: inputs.length };
}
