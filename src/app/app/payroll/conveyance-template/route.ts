import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { xlsxResponse } from "@/lib/xlsx";
import { CONVEYANCE_MODES } from "@/lib/domain/conveyance";
import { conveyanceTemplate } from "@/lib/services/conveyance-import";

/** Conveyance claim template in the SSDA conveyance-sheet format (tracker S.No. 127). */
export async function GET() {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !can(ctx, "payroll.view_own")) {
    return new NextResponse("Not found", { status: 404 });
  }
  const t = await conveyanceTemplate(ctx);
  const instructions = [
    ["Column", "How to fill"],
    ...(t.admin ? [["Employee code", "Whose claim (administrators can import for anyone). Blank = your own."]] : []),
    ["Date *", "Day of travel (DD-MM-YYYY). One row per trip / day."],
    ["Name of client", "Client name as in the ERP, or the place (e.g. GST office, bank)."],
    ["Mode", `Bike (own), Car (own), Metro, Bus, Auto / rickshaw, Rapido / cab, Porter, Others. Blank with Total run = Bike (own).`],
    ["Total run (km)", "Own vehicle: the day's total run."],
    ["Commuted home to office (km)", "Own vehicle: home ↔ office km to take off (blank = the km saved on your profile)."],
    ["KM run for office", "Worked out: Total run − Commuted home to office (you may leave it blank)."],
    ["Rate per km", `Blank = the firm's rate (₹${t.rate} a km).`],
    ["Amount (₹)", "Fare paid for metro / bus / auto / cab. For an own vehicle it is worked out: KM run for office × Rate."],
    ["Remark if any", "e.g. Via Uttam Nagar, both sides."],
    ["", "Delete the two example rows. Rows already claimed (same day, place and amount) are skipped. Imported claims go for approval like any claim and are paid with that month's salary."],
  ];
  return xlsxResponse("conveyance-claim-template.xlsx", [
    { name: "Conveyance", title: `${ctx.organization.tradeName} – Conveyance claims (import)`, rows: t.rows, widths: [...(t.admin ? [14] : []), 12, 30, 14, 12, 16, 14, 10, 12, 30] },
    { name: "Instructions", rows: instructions, widths: [30, 100] },
    { name: "Modes", rows: [["Mode"], ...CONVEYANCE_MODES.slice(0, 8).map((m) => [m])] },
  ]);
}
