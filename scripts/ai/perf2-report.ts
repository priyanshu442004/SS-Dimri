// Makes the AI summary of the two-page Daily Performance Report (/new/dashboard2) by hand, and optionally mails it.
//   npx tsx scripts/ai/perf2-report.ts <organizationId> [yesterday] [--mail] [--mail-to=a@b.c]
// Without "yesterday" it is made for today (the 6 PM run replaces a summary made by hand earlier that day).
// --mail sends the page 3 PDF to the evening recipients (AI_REPORT_MAIL_TO + PERF_REPORT_MAIL_TO);
// --mail-to sends a copy only to that address (the report's mail status is not changed).
import Module from "node:module";
const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
(Module as unknown as { _load: unknown })._load = (r: string, ...a: unknown[]) => (r === "server-only" ? {} : load(r, ...a));
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

async function main() {
  const args = process.argv.slice(2);
  const orgId = args[0];
  if (!orgId || !/^[0-9a-f-]{36}$/i.test(orgId)) throw new Error("Pass the organization id.");
  const perf = await import("../../src/lib/perf/report2");
  const t = Date.now();
  const r = await perf.generatePerf2Report(orgId, { yesterday: args.includes("yesterday") });
  console.log(`Report ${r.id} for ${r.day} in ${Math.round((Date.now() - t) / 1000)} s${r.error ? ` — ${r.error}` : ""}`);
  console.log(JSON.stringify(r.narrative, null, 2));
  const to = args.find((a) => a.startsWith("--mail-to="))?.split("=")[1];
  if (to || args.includes("--mail")) console.log("Mail:", await perf.mailPerf2Report(r.id, to ? [to] : undefined));
  const { prisma } = await import("../../src/lib/db");
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
