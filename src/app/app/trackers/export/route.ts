import { isoDateInTz } from "@/lib/dates";
import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { CELL_LABELS, monthName, TRACKER_STATUS_LABELS } from "@/lib/domain/trackers";
import { parseTrackerFilters, trackerView } from "@/lib/services/trackers";
import { registerOf } from "@/lib/domain/tracker-registers";
import { registerView } from "@/lib/services/tracker-registers";
import { parseRegFilters, registerSheet } from "../register-panel";
import { xlsxResponse, type Sheet } from "@/lib/xlsx";

/** Trackers → Excel (tracker S.No. 133): one sheet per return / work, the same rows and filters as the page. */
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !can(ctx, "tasks.use")) {
    return new NextResponse("Not found", { status: 404 });
  }
  const sp = Object.fromEntries(new URL(request.url).searchParams.entries());
  const reg = registerOf(sp.reg);
  if (reg) {
    const v = await registerView(ctx, parseRegFilters(reg.key, sp));
    const name = v.ret ?? reg.label, period = v.period.options.find((o) => o.value === v.period.value)?.label ?? (v.period.value ? monthName(v.period.value) : "");
    return xlsxResponse(`tracker-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.xlsx`, [
      { name: name.replace(/[\/?*[\]:]/g, " ").slice(0, 31), title: `${ctx.organization.tradeName} – ${name}${period ? ` – ${reg.key === "gst" ? "due in " : ""}${period}` : ""}`, banded: true, rows: registerSheet(v) },
      { name: "Summary", rows: [["Team lead", "Total", "Filed / done", "Filed – number pending", "Pending", "Overdue", "On hold"], ...v.leads.map((l) => [l.name, l.total, l.done, l.noNumber, l.pending, l.overdue, l.hold]), ["Total", v.summary.total, v.summary.done, v.summary.noNumber, v.summary.pending, v.summary.overdue, v.summary.hold]], widths: [28, 10, 14, 22, 10, 10, 10] },
    ]);
  }
  const f = parseTrackerFilters(sp, isoDateInTz(new Date(), ctx.organization.timezone).slice(0, 7));
  const v = await trackerView(ctx, f);
  const sheets: Sheet[] = v.groups.map((g) => ({
    name: g.workflow.label.replace(/[\/?*[\]:]/g, " ").slice(0, 31),
    title: `${ctx.organization.tradeName} – Tracker: ${g.workflow.label}${v.item ? ` – ${v.item.name}` : ""}${f.month ? ` (due in ${monthName(f.month)})` : ""}`,
    rows: [
      ["Client", "GSTIN", "Return", "Task", "Period", "Due date", ...g.workflow.stages.map((s, i) => `${i + 1}. ${s.name}`), "Status", "Step reached", "Filed on", "ARN / evidence", "Maker"],
      ...g.rows.map((r) => [r.client, r.gstin ?? "", r.returnName ?? "", r.taskId ? r.title : "No task yet", r.period ?? "", r.due, ...r.cells.map((c) => CELL_LABELS[c]), TRACKER_STATUS_LABELS[r.status], r.stepLabel, r.filedOn, r.evidence ?? "", r.maker ?? ""]),
    ],
    widths: [30, 18, 28, 34, 14, 12, ...g.workflow.stages.map(() => 12), 18, 40, 12, 24, 18],
  }));
  if (!sheets.length) sheets.push({ name: "Tracker", rows: [["Nothing to export with these filters."]] });
  return xlsxResponse(`tracker-${v.tab.key}.xlsx`, sheets);
}
