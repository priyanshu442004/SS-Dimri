// Bank card numbers saved before 26 Dec 2026, hidden except the last four digits (client: "show last 4 digits only"):
// the bills, their to-do lines, notifications and history. New ones are hidden on save (lib/domain/card-mask.ts).
// Usage: npx tsx scripts/mask-card-numbers.ts [--apply]
// Without --apply it only prints counts. With --apply the old values are first written, encrypted with the ERP's
// own key, to backups/card-numbers-<time>.enc. No full number is ever printed.
import { mkdirSync, writeFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";
import { maskBill, maskCards } from "../src/lib/domain/card-mask";
import { encryptField } from "../src/lib/security/encryption";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });

async function main() {
  const has = { contains: "card", mode: "insensitive" as const };
  const [bills, items, notes, logs] = await Promise.all([
    prisma.utilityBill.findMany({ select: { id: true, name: true, provider: true, accountNumber: true, remark: true } }),
    prisma.dailyPlanItem.findMany({ where: { task: has }, select: { id: true, task: true } }),
    prisma.notification.findMany({ where: { OR: [{ title: has }, { body: has }] }, select: { id: true, title: true, body: true } }),
    prisma.auditLog.findMany({ where: { entityType: "utility_bill" }, select: { id: true, metadata: true } }),
  ]);
  const b = bills.map((x) => ({ old: x, now: maskBill(x) })).filter((x) => JSON.stringify(x.old) !== JSON.stringify(x.now));
  const p = items.map((x) => ({ old: x, now: { ...x, task: maskCards(x.task) } })).filter((x) => x.old.task !== x.now.task);
  const n = notes.map((x) => ({ old: x, now: { ...x, title: maskCards(x.title), body: x.body && maskCards(x.body) } })).filter((x) => x.old.title !== x.now.title || x.old.body !== x.now.body);
  const l = logs.map((x) => { const m = x.metadata as Record<string, unknown> | null; return { old: x, name: typeof m?.name === "string" ? m.name : null, m }; }).filter((x) => x.name && maskCards(x.name) !== x.name);
  console.log(`bills ${b.length}, to-do lines ${p.length}, notifications ${n.length}, history ${l.length}`);
  for (const x of b) console.log(" ", x.now.name);
  if (!process.argv.includes("--apply")) return;
  mkdirSync("backups", { recursive: true });
  const file = `backups/card-numbers-${new Date().toISOString().replace(/[:.]/g, "-")}.enc`;
  writeFileSync(file, encryptField(JSON.stringify({ bills: b.map((x) => x.old), items: p.map((x) => x.old), notifications: n.map((x) => x.old), audit: l.map((x) => x.old) })));
  await prisma.$transaction([
    ...b.map((x) => prisma.utilityBill.update({ where: { id: x.old.id }, data: { name: x.now.name, accountNumber: x.now.accountNumber, remark: x.now.remark } })),
    ...p.map((x) => prisma.dailyPlanItem.update({ where: { id: x.old.id }, data: { task: x.now.task } })),
    ...n.map((x) => prisma.notification.update({ where: { id: x.old.id }, data: { title: x.now.title, body: x.now.body } })),
    ...l.map((x) => prisma.auditLog.update({ where: { id: x.old.id }, data: { metadata: { ...x.m, name: maskCards(x.name!) } as Prisma.InputJsonValue } })),
  ]);
  console.log(`done; old values encrypted in ${file}`);
}
main().finally(() => prisma.$disconnect());
