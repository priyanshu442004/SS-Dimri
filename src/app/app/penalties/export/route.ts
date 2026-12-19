import { NextResponse } from "next/server";
import { getContext } from "@/lib/session";
import { canUseModule } from "@/lib/permissions";
import { dateOnly, isoDateInTz } from "@/lib/dates";
import { queryRecord } from "@/lib/list-params";
import { PENALTY_KINDS } from "@/lib/domain/penalties";
import { penaltyRows } from "@/lib/services/penalties";
import { xlsxResponse } from "@/lib/xlsx";
import { parsePenaltyFilters } from "../filters";

/** The penalty register as Excel, with the filters of the page. */
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !canUseModule(ctx, "timesheet")) return new NextResponse("Not found", { status: 404 });
  const f = parsePenaltyFilters(queryRecord(request.url), isoDateInTz(new Date(), ctx.organization.timezone));
  const rows = await penaltyRows(ctx, f);
  return xlsxResponse(`penalties-${f.from}-to-${f.to}.xlsx`, [{
    name: "Penalties", title: `${ctx.organization.tradeName} · Penalties · ${f.from} to ${f.to}`,
    rows: [["Date", "Employee", "Penalty", "Reason", "Client", "Amount (Rs)", "Payroll"],
      ...rows.map((r) => [dateOnly(r.date), r.employee, PENALTY_KINDS[r.kind], r.reason, r.client ?? "", r.amount, r.inPayroll ? "Deducted" : "For information"])],
  }]);
}
