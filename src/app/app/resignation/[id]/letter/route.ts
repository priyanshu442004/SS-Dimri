import { NextResponse } from "next/server";
import { getContext } from "@/lib/session";
import { resignationLetterPdf } from "@/lib/services/resignations";

/** Acceptance / relieving letter of an accepted resignation (tracker S.No. 190): the person, or an administrator. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContext();
  const { id } = await params;
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || !/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse("Not found", { status: 404 });
  const r = await resignationLetterPdf(ctx, id);
  if (!r) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(r.pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${r.fileName}"`, "Cache-Control": "private, no-store" },
  });
}
