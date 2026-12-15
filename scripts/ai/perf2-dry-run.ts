// Writes the AI Daily Management Report of /new/dashboard2 from live figures and prints it, WITHOUT storing or mailing it.
//   npx tsx scripts/ai/perf2-dry-run.ts [today|yesterday]
import Module from "node:module";
const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
(Module as unknown as { _load: unknown })._load = (r: string, ...a: unknown[]) => (r === "server-only" ? {} : load(r, ...a));
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

async function main() {
  const args = process.argv.slice(2);
  const { aiReportFirms } = await import("../../src/lib/services/ai-report");
  const perf = await import("../../src/lib/perf/report2");
  const { resolvePeriod } = await import("../../src/lib/perf/period");
  const { isoDateInTz } = await import("../../src/lib/dates");
  const { prisma } = await import("../../src/lib/db");
  const orgId = (await aiReportFirms())[0]!;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { tradeName: true, timezone: true } });
  const today = isoDateInTz(new Date(), org.timezone);
  const s = { orgId, tz: org.timezone, firm: org.tradeName, period: resolvePeriod(args.includes("yesterday") ? { period: "yesterday" } : {}, today, new Set<string>()), rid: crypto.randomUUID() };
  const t = Date.now();
  const snap = await perf.snapshot2(s as never);
  const n = await perf.writePerf2Narrative(snap, { firm: s.firm, day: s.period.cur.to, period: s.period.curText, comparison: s.period.prevText });
  console.log(`${org.tradeName} · ${s.period.curText} vs ${s.period.prevText} · ${Math.round((Date.now() - t) / 1000)} s`);
  console.log(JSON.stringify(n, null, 2));
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
