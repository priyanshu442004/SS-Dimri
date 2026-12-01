// Writes the compliance rules (src/lib/domain/compliance-catalogue.ts) into compliance_items. Idempotent;
// run after `prisma migrate deploy` whenever the catalogue changes:   npx tsx scripts/sync-compliance-rules.ts
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";
import { syncComplianceCatalogue } from "../src/lib/compliance-catalogue-sync";
import { applyLocalNeonProxy } from "../src/lib/neon-local";

loadEnvConfig(process.cwd());
applyLocalNeonProxy();

const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });

syncComplianceCatalogue(prisma)
  .then((r) => console.log("compliance master:", r))
  .catch((e) => {
    console.error("Sync failed:", e instanceof Error ? e.message : "unknown error");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
