import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { askPerf2 } from "@/lib/perf/report2";
import { scope2FromSearch } from "@/lib/perf/scope2";

// "Ask AI" on /new/dashboard2: answers a question from the figures of the period and filters on screen.
// 20 questions per person per 10 minutes.
const recent = new Map<string, number[]>();
export async function POST(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || !can(ctx, "assistant.chat")) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { q?: unknown; query?: unknown; history?: unknown } | null;
  const q = typeof body?.q === "string" ? body.q.trim().slice(0, 300) : "";
  if (!q) return NextResponse.json({ error: "Type a question." }, { status: 400 });
  const now = Date.now();
  const mine = (recent.get(ctx.user.id) ?? []).filter((t) => now - t < 10 * 60_000);
  if (mine.length >= 20) return NextResponse.json({ error: "That is a lot of questions in a few minutes. Please wait a little and ask again." }, { status: 429 });
  recent.set(ctx.user.id, [...mine, now]);
  const query = typeof body?.query === "string" ? body.query.slice(0, 600) : "";
  const history = (Array.isArray(body?.history) ? body.history : []).flatMap((h) => {
    const o = (h ?? {}) as Record<string, unknown>;
    return typeof o.q === "string" && typeof o.a === "string" ? [{ q: o.q.slice(0, 300), a: o.a.slice(0, 1500) }] : [];
  }).slice(-3);
  try {
    const { scope } = await scope2FromSearch(ctx.organization, Object.fromEntries(new URLSearchParams(query)));
    const answer = await askPerf2(scope, q, history);
    return NextResponse.json({ answer });
  } catch (e) {
    console.error("Performance report 2 ask failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "The AI could not answer just now. Please try again." }, { status: 502 });
  }
}
