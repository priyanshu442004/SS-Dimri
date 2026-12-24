import { NextResponse } from "next/server";
import { humanize } from "@/components/ui";
import { queryRecord } from "@/lib/list-params";
import { can } from "@/lib/permissions";
import { observationFilters } from "@/lib/services/observation-filters";
import { observationReport } from "@/lib/services/observations";
import { getContext } from "@/lib/session";
import { xlsxResponse } from "@/lib/xlsx";

/** Client Observation report as Excel, with the filters of the page. */
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !can(ctx, "observations.use")) return new NextResponse("Not found", { status: 404 });
  const f = observationFilters(queryRecord(request.url), ctx.organization.timezone);
  const rows = await observationReport(ctx, f);
  return xlsxResponse(`client-observations-${f.from}-to-${f.to}.xlsx`, [{
    name: "Client observations", title: `${ctx.organization.tradeName} · Client observation report · ${f.from} to ${f.to}`,
    rows: [["Client", "Date", "Observation", "From", "Service", "Responsible", "Status", "Days", "Latest follow-up", "Resolution", "Task", "Task status", "Recorded by"],
      ...rows.map((r) => [r.client, r.observedOn, r.details, r.fromClient ? "Client" : "Team", r.service ?? "", r.responsible ?? "Unassigned", humanize(r.status), r.days, r.latest?.note ?? "", r.resolution ?? "", r.task?.title ?? "", r.task ? humanize(r.task.status) : "", r.by ?? ""])],
  }]);
}
