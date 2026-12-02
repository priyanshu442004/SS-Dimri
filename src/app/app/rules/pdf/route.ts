import { NextResponse } from "next/server";
import { formatDate } from "@/lib/dates";
import { getContext } from "@/lib/session";
import { htmlToPdf } from "@/lib/pdf";
import { letterheadLines, safeLogo } from "@/lib/domain/salary-slip";
import { firmLetterhead } from "@/lib/services/salary-slips";
import { rulesContent, rulesHtml } from "@/lib/services/rules-content";

export const runtime = "nodejs";

/** The Office rules as a PDF (client, 2 Dec 2026: "the rules should be downloadable"). Same content as the page. */
export async function GET() {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked") return new NextResponse("Not found", { status: 404 });
  try {
    const [content, firm] = await Promise.all([
      rulesContent(ctx.organization.id, ctx.organization.tradeName, ctx.organization.timezone),
      firmLetterhead(ctx.organization.id),
    ]);
    const html = rulesHtml(content, { name: firm.name, tagline: firm.tagline, lines: letterheadLines(firm), logo: safeLogo(firm.logo) }, formatDate(new Date()));
    const pdf = await htmlToPdf(html, { margin: "14mm" });
    const name = `Office rules - ${ctx.organization.tradeName}`.replace(/[^\w .&()-]+/g, "").trim();
    return new NextResponse(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"`, "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    console.error("Rules PDF failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The PDF could not be made. Please try again." }, { status: 500 });
  }
}
