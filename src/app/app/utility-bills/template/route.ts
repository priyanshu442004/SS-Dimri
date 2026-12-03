import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { addDays, todayDateOnly } from "@/lib/dates";
import { BILL_FREQUENCIES, BILL_TEMPLATE_HEADERS } from "@/lib/domain/utility-bills";
import { getContext } from "@/lib/session";
import { canManageBills } from "@/lib/services/utility-bills";
import { xlsxResponse } from "@/lib/xlsx";

/** Utility bills import template: the columns of the add form, two example rows, and how to fill it. */
export async function GET() {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !canManageBills(ctx)) {
    return new NextResponse("Not found", { status: 404 });
  }
  const t = todayDateOnly(ctx.organization.timezone);
  const people = await prisma.employee.findMany({
    where: { organizationId: ctx.organization.id, employmentStatus: { not: "EXITED" }, approvalStatus: "APPROVED" },
    select: { firstName: true, lastName: true }, orderBy: { firstName: "asc" },
  });
  const nm = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
  const a = people[0] ? nm(people[0]) : "Maker name";
  const b = people[1] ? nm(people[1]) : "Checker name";
  const head = BILL_TEMPLATE_HEADERS.map((h) => (["Utility / bill name", "Frequency", "Last due date", "Maker", "Checker"].includes(h) ? `${h} *` : h));
  const rows = [
    head,
    ["Example — TPDDL Office electricity", "Tata Power-DDL", "60006021772", "Naraina office", "Monthly", null, addDays(t, 8), addDays(t, 10), 4500, a, b, "", "Example — delete this row"],
    ["Example — IGL gas", "IGL", "4001831021", "Office pantry", "Every N days", 45, null, addDays(t, 20), null, a, b, "", "Example — delete this row"],
  ];
  const instructions = [
    ["Column", "How to fill"],
    ["Utility / bill name *", "e.g. TPDDL Office, Jio home connection, Axis card 6288. One row per bill."],
    ["Provider", "Company that sends the bill (optional)."],
    ["Account / consumer no.", "Used with the name to find duplicates: the same name + number is not imported twice."],
    ["Location", "Office, floor, home … (optional)."],
    ["Frequency *", Object.values(BILL_FREQUENCIES).join(", ")],
    ["Every N days", "Only for 'Every N days' (e.g. 45)."],
    ["Internal due date", "Reminders to Maker and Checker and the Morning Plan start on this day. Blank = 2 days before the last due date."],
    ["Last due date *", "This cycle's final date to pay (DD-MM-YYYY). Later cycles follow the frequency. From this date the Owner is reminded too."],
    ["Amount (usual)", "Optional, in ₹ — filled in the Mark paid form."],
    ["Maker * / Checker *", "Full name as in the ERP (a first name works when only one person has it). Maker pays, Checker verifies; they must differ."],
    ["Owner", "Reminded from the last due date while unpaid. Blank = the firm's owner."],
    ["", "Delete the example rows. Rows with problems are not imported: the check shows why, and 'Download error report' gives the list to fix."],
  ];
  return xlsxResponse("utility-bills-template.xlsx", [
    { name: "Bills", title: `${ctx.organization.tradeName} – Utility bills (import)`, rows, widths: [34, 18, 20, 18, 14, 10, 14, 14, 12, 18, 18, 18, 26] },
    { name: "Instructions", rows: instructions, widths: [26, 110] },
    { name: "Frequencies", rows: [["Frequency"], ...Object.values(BILL_FREQUENCIES).map((f) => [f])] },
  ]);
}
