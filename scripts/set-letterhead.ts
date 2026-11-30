// Sets a firm's salary-slip letterhead (tracker S.No. 114) — the same fields as Settings → Organization →
// Letterhead, for filling it in once from the firm's sample slip.
// Usage: npx tsx scripts/set-letterhead.ts <organization id> <logo.png|-> "<name>" "<tagline>" "<address>" "<phone>" "<website>"
// Needs migration 20261130120000_feedback_30nov. Prints what was saved; `--dry` only shows it.
import { readFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== "--dry");
  const dry = process.argv.includes("--dry");
  const [orgId, logoPath, name, tagline, address, phone, website] = args;
  if (!orgId || !logoPath || !name) throw new Error("Usage: <organization id> <logo.png|-> <name> [tagline] [address] [phone] [website]");
  const logo = logoPath === "-" ? null : `data:image/png;base64,${readFileSync(logoPath).toString("base64")}`;
  if (logo && logo.length > 600_000) throw new Error("Logo too large (max ~440 KB PNG).");
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { tradeName: true } });
  const data = { letterheadName: name, letterheadTagline: tagline || null, letterheadAddress: address || null, letterheadPhone: phone || null, letterheadWebsite: website || null, letterheadLogo: logo };
  console.log(`${dry ? "[dry] " : ""}${org.tradeName}:`, { ...data, letterheadLogo: logo ? `${Math.round(logo.length / 1024)} KB image` : null });
  if (!dry) await prisma.organization.update({ where: { id: orgId }, data });
}

main().finally(() => prisma.$disconnect());
