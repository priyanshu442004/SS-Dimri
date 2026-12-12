import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { getContext, isAwaitingApproval } from "@/lib/session";
import { isSuggestKind } from "@/lib/domain/suggest";
import { suggest } from "@/lib/services/suggest";

const MAX_QUERY = 100;

// Matching names for the search boxes while typing: /api/suggest?kinds=clients,staff&q=kush
export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || isAwaitingApproval(ctx) || !can(ctx, "app.use")) return NextResponse.json({ items: [] }, { status: 403 });
  const sp = new URL(request.url).searchParams;
  const q = (sp.get("q") ?? "").trim().slice(0, MAX_QUERY);
  const kinds = [...new Set((sp.get("kinds") ?? "").split(",").filter(isSuggestKind))];
  const items = q && kinds.length ? await suggest(ctx, kinds, q) : [];
  return NextResponse.json({ items }, { headers: { "Cache-Control": "private, no-store" } });
}
