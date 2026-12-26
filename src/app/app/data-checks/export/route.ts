import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { removedComplianceTasks } from "@/lib/services/compliance-cleanup";
import { clientsWithoutPlace, wrongCombinations } from "@/lib/services/data-checks";
import { getContext } from "@/lib/session";
import { humanize } from "@/components/ui";
import { xlsxResponse } from "@/lib/xlsx";

/** The set-up check lists as Excel files, to go through with the firm. */
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !can(ctx, "org.manage")) return new NextResponse("Not found", { status: 404 });
  const list = new URL(request.url).searchParams.get("list");
  const firm = ctx.organization.tradeName;
  if (list === "removed") {
    const rows = await removedComplianceTasks(ctx);
    return xlsxResponse("tasks-of-removed-compliances.xlsx", [{
      name: "Tasks to close", title: `${firm} · Open tasks of compliances no longer applicable`,
      rows: [["S.No", "Client", "Compliance", "Department", "Period", "Statutory date", "Task", "With", "Status", "Steps done", "Close? (Yes / No)"], ...rows.map((t, i) => [i + 1, t.client, t.compliance, t.department, t.period ?? "", t.due, t.title, t.maker ?? "Not allocated", humanize(t.status), t.stageNo, ""])],
    }]);
  }
  if (list === "combos") {
    const rows = await wrongCombinations(ctx.organization.id);
    return xlsxResponse("compliances-that-clash.xlsx", [{
      name: "Clashes", title: `${firm} · Compliances that do not go together`,
      rows: [["S.No", "Client", "Code", "What clashes"], ...rows.map((c, i) => [i + 1, c.name, c.code ?? "", c.warnings.map((w) => w.text).join(" ")])],
    }]);
  }
  if (list !== "places") return new NextResponse("Not found", { status: 404 });
  const rows = await clientsWithoutPlace(ctx.organization.id);
  return xlsxResponse("clients-without-location.xlsx", [{
    name: "No location", title: `${firm} · Clients without a location for attendance`,
    rows: [["S.No", "Client", "Code", "Address on record", "Team"], ...rows.map((c, i) => [i + 1, c.name, c.code ?? "", c.city ?? "", c.team.join(", ")])],
  }]);
}
