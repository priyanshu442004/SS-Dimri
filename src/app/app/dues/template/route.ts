import { NextResponse } from "next/server";
import { addDays, todayDateOnly } from "@/lib/dates";
import { INVOICE_HEADERS, PAYMENT_MODES } from "@/lib/domain/debtors";
import { canManageDues, debtorSettings } from "@/lib/services/debtors";
import { getContext } from "@/lib/session";
import { xlsxResponse } from "@/lib/xlsx";

/** Invoice import template: the columns, two example rows and how to fill them. */
export async function GET() {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !canManageDues(ctx)) return new NextResponse("Not found", { status: 404 });
  const t = todayDateOnly(ctx.organization.timezone);
  const { accounts } = await debtorSettings(ctx.organization.id);
  return xlsxResponse("invoices-template.xlsx", [
    {
      name: "Invoices", title: `${ctx.organization.tradeName}: invoices and payments (import)`, widths: [30, 14, 14, 14, 14, 10, 14, 10, 22, 22, 14, 28, 20, 18],
      rows: [
        INVOICE_HEADERS.map((h) => (["Client", "Invoice amount"].includes(h) ? `${h} *` : h)),
        ["Example Traders", "INV-101", addDays(t, -40), 11800, 5000, 1000, addDays(t, -10), "NEFT", "UTR123456789", accounts[0], addDays(t, -25), "Retainer fee", "", addDays(t, 2)],
        ["Example Exports", "INV-102", addDays(t, -5), 23600, null, null, null, "", "", "", addDays(t, 10), "Audit fee", "", null],
      ],
    },
    {
      name: "Instructions", widths: [26, 100],
      rows: [
        ["Column", "How to fill"], ["Client *", "Trade name or client code as in the ERP."], ["Invoice no.", "The same invoice of a client is not imported twice."], ["Invoice date", "DD-MM-YYYY. Days outstanding count from it."],
        ["Invoice amount *", "With GST, in rupees."], ["Amount received / TDS", "What has come so far. The balance is worked out."], ["Mode", Object.values(PAYMENT_MODES).join(", ")], ["Received in account", accounts.join(", ")],
        ["Follow-up owner", "Full name as in the ERP. Blank: the client's Team Leader, else the administrators."], ["Next follow-up date", "Blank: the due date, or 30 days after the invoice."], ["", "Rows starting with Example are skipped. Rows with a problem are listed with the reason and not imported."],
      ],
    },
  ]);
}
