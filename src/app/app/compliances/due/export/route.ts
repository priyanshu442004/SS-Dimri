import { NextResponse } from "next/server";
import { dateOnly } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { AGENDA_STATUS_LABELS } from "@/lib/services/compliance-agenda";
import { dueRows, parseDueView } from "@/lib/services/compliance-due-view";
import { getContext } from "@/lib/session";
import { xlsxResponse } from "@/lib/xlsx";

/** The Compliance due dates page (overdue or upcoming, with its filters) as an Excel file. */
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !can(ctx, "compliance.use")) {
    return new NextResponse("Not found", { status: 404 });
  }
  const v = parseDueView(Object.fromEntries(new URL(request.url).searchParams));
  const { rows } = await dueRows(ctx, { ...v, view: v.view === "calendar" ? "upcoming" : v.view });
  const day = (iso: string | null) => (iso ? dateOnly(iso) : null);
  return xlsxResponse(`compliance-due-dates-${v.view}.xlsx`, [{
    name: v.view === "overdue" ? "Overdue" : "Upcoming",
    title: v.view === "overdue" ? "Overdue compliances" : "Compliance due dates",
    widths: [12, 12, 12, 32, 34, 16, 12, 16, 34, 20, 10],
    rows: [
      ["Due date", "Internal due", "Task date", "Client", "Compliance", "Period", "Department", "Status", "Step", "Maker", "No team"],
      ...rows.map((r) => [day(r.due), day(r.internalDue), day(r.taskDate), r.client ?? ctx.organization.tradeName, r.title, r.period ?? "", r.department, AGENDA_STATUS_LABELS[r.status], r.step ?? "", r.maker ?? "", r.unallocated ? "Yes" : ""]),
    ],
  }]);
}
