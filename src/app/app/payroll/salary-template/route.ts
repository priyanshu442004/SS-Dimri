import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { xlsxResponse } from "@/lib/xlsx";
import { salaryTemplateRows } from "@/lib/services/salary-import";

/** Excel template for salary increments in bulk (tracker S.No. 103), with everyone's current salary. */
export async function GET() {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !(can(ctx, "payroll.manage") || can(ctx, "payroll.salaries"))) {
    return new NextResponse("Not found", { status: 404 });
  }
  const rows = await salaryTemplateRows(ctx);
  const instructions = [
    ["Column", "How to fill"],
    ["Employee code *", "As in the ERP (already filled). Leave the row as it is if the salary does not change."],
    ["Current monthly salary", "For reference only — not imported."],
    ["New monthly salary", "The revised monthly salary in ₹. Or leave it blank and fill Increment % or Increment ₹."],
    ["Increment %", "e.g. 10 for a 10% increase on the current salary."],
    ["Increment ₹", "e.g. 2000 to add ₹2,000 a month."],
    ["Effective from *", "Date the new salary starts (DD-MM-YYYY). Months before it keep the old salary."],
    ["Fixed allowance", "Optional: the monthly fixed allowance from that date (blank = unchanged)."],
    ["Note", "Optional, e.g. Annual increment 2026."],
    ["", "Rows without a new salary or increment are skipped. The old salary stays in the history; each person is notified."],
  ];
  return xlsxResponse(`salary-increments-template.xlsx`, [
    { name: "Salary increments", title: `${ctx.organization.tradeName} – Salary increments (import)`, rows, widths: [16, 28, 20, 20, 14, 14, 16, 16, 30] },
    { name: "Instructions", rows: instructions, widths: [24, 90] },
  ]);
}
