import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { sweepAllFirms } from "@/lib/services/attendance-reminders";
import { generateForAllFirms } from "@/lib/services/compliance-autotasks";
import { fillMissingAddresses } from "@/lib/services/geocode";
import { completeDueResignations } from "@/lib/services/resignations";

// Scheduled call (server crontab, every 15 minutes) that sends mark-out reminders and
// missed time-out notices for every firm, even when nobody has the app open.
// Requires CRON_SECRET (24+ characters) as a bearer token; without it the route does not exist.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 24) return new NextResponse("Not found", { status: 404 });
  const given = Buffer.from(request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "");
  const want = Buffer.from(secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return new NextResponse("Not found", { status: 404 });
  const result = await sweepAllFirms();
  // The same tick creates the automatic compliance tasks whose date has come (compliance rules, Dec 2026).
  const compliance = await generateForAllFirms().catch((e) => ({ error: e instanceof Error ? e.message : "failed" }));
  // Approved resignations whose last working day has passed: the person moves to Ex-Employees (S.No. 190).
  const resignations = await completeDueResignations().catch(() => -1);
  // Street addresses of the day's map points (tracker S.No. 194): about one lookup a second.
  const addresses = await fillMissingAddresses(null, 60).catch(() => -1);
  return NextResponse.json({ ok: true, ...result, compliance, resignations, addresses });
}
