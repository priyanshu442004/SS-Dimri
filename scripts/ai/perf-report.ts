// Makes the Daily Performance Report's AI summary (/new/dashboard) by hand.
//   npx tsx scripts/ai/perf-report.ts <organizationId> [yesterday] [--figures]
// Without "yesterday" it is made for today (the 6 PM run replaces a summary made by hand earlier that day).
// Not mailed since 21 Dec 2026: the evening mail is scripts/ai/perf2-report.ts.
import Module from "node:module";
const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
(Module as unknown as { _load: unknown })._load = (r: string, ...a: unknown[]) => (r === "server-only" ? {} : load(r, ...a));
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

async function main() {
  const args = process.argv.slice(2);
  const orgId = args[0];
  if (!orgId || !/^[0-9a-f-]{36}$/i.test(orgId)) throw new Error("Pass the organization id.");
  const perf = await import("../../src/lib/perf/report");
  const t = Date.now();
  const r = await perf.generatePerfReport(orgId, { yesterday: args.includes("yesterday") });
  console.log(`Report ${r.id} for ${r.day} in ${Math.round((Date.now() - t) / 1000)} s${r.error ? ` — ${r.error}` : ""}`);
  console.log(JSON.stringify(r.narrative, null, 2));
  const { prisma } = await import("../../src/lib/db");
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
