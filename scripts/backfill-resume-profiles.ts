// Reads the AI candidate profile (summary, education, skills, experience, projects, certificates, location,
// LinkedIn) of resumes uploaded before 7 Dec 2026, or of ones whose reading failed. New uploads are read on
// their own. Runs a few at a time; safe to run again (only resumes without a profile are read).
//   npx tsx scripts/backfill-resume-profiles.ts [--all] [--limit=200]
// --all reads every resume again, also those that already have a profile.
import Module from "node:module";
const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
(Module as unknown as { _load: unknown })._load = (r: string, ...a: unknown[]) => (r === "server-only" ? {} : load(r, ...a));
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

async function main() {
  const flags = process.argv.slice(2);
  const all = flags.includes("--all");
  const limit = Number(flags.find((f) => f.startsWith("--limit="))?.split("=")[1] ?? 1000);
  const { prisma } = await import("../src/lib/db");
  const { extractProfile } = await import("../src/lib/careers/profile");
  const rows = await prisma.resumeSubmission.findMany({
    where: { fileId: { not: null }, ...(all ? {} : { OR: [{ profileStatus: null }, { profileStatus: { in: ["FAILED", "PENDING"] } }] }) },
    orderBy: { createdAt: "desc" }, take: limit, select: { id: true, ref: true },
  });
  console.log(`${rows.length} resume(s) to read`);
  const tally: Record<string, number> = {};
  const queue = [...rows];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const res = await extractProfile(r.id);
      tally[res.status] = (tally[res.status] ?? 0) + 1;
      console.log(r.ref, res.status, res.error ?? "");
    }
  }));
  console.log("done", tally);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
