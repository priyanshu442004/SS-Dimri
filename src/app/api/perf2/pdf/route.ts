import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { isoDateInTz } from "@/lib/dates";
import { parseFilters } from "@/lib/perf/filters";
import { perf2Pdf, print2Query } from "@/lib/perf/report2";

// "Export PDF" on /new/dashboard2 (?only=report: "Export report PDF" on page 3, the AI report alone): both pages for the chosen period and filters, one PDF page each,
// printed by the server's headless Chromium.
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || !can(ctx, "assistant.chat")) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  const u = new URL(request.url).searchParams;
  const pick = (k: string, re: RegExp) => { const v = u.get(k); return v && re.test(v) ? v : null; };
  const f = parseFilters((k) => u.get(k));
  const query = print2Query({
    period: pick("period", /^(today|yesterday|week|month|custom)$/), from: pick("from", /^\d{4}-\d{2}-\d{2}$/), to: pick("to", /^\d{4}-\d{2}-\d{2}$/),
    ...f,
    only: u.get("only") === "report" ? "report" : null,
    view: u.get("view") === "1" ? "1" : null,
  });
  const view1 = u.get("view") === "1";
  const reportOnly = u.get("only") === "report";
  try {
    const pdf = await perf2Pdf(ctx.organization.id, query);
    const day = isoDateInTz(new Date(), ctx.organization.timezone);
    const dmy = `${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)}`;
    const name = view1 ? `Daily_Performance_Dashboard_${dmy}.pdf` : reportOnly ? `Daily_Management_Report_${dmy}.pdf` : `Daily_Performance_Report_2_pages_${dmy}.pdf`;
    return new NextResponse(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("Performance report 2 PDF failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The PDF could not be made. Please try again." }, { status: 500 });
  }
}
