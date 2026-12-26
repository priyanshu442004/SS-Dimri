// Compliance tasks of clients without a team that had gone to one person (client, 26 Dec 2026: 494 tasks of 119
// clients): the ones not started yet belong to nobody again and wait under Tasks → Not allocated. Also: a task
// nobody has cannot be in review, so it goes back to waiting.
// Usage: npx tsx scripts/release-unallocated-tasks.ts [--apply]. Old values → backups/unallocated-tasks-<time>.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });
const today = new Date(`${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}T00:00:00Z`);

async function main() {
  const include = { assignments: { where: { removedAt: null }, select: { id: true, employeeId: true } }, complianceEntry: { select: { id: true, responsibleEmployeeId: true, checkerEmployeeId: true, reviewerEmployeeId: true, unallocated: true } } };
  const waiting = await prisma.task.findMany({
    where: { status: "ASSIGNED", stageNo: 0, complianceEntry: { unallocated: true }, planItems: { none: { OR: [{ startedAt: { not: null } }, { workedMinutes: { gt: 0 } }] } } },
    include: { ...include, maker: { select: { firstName: true, lastName: true } } },
  });
  const reviewed = await prisma.task.findMany({ where: { status: "PENDING_REVIEW", makerEmployeeId: null, assignments: { none: { removedAt: null } } }, include });
  const by = new Map<string, number>();
  for (const t of waiting) { const k = t.maker ? `${t.maker.firstName} ${t.maker.lastName ?? ""}`.trim() : "nobody"; by.set(k, (by.get(k) ?? 0) + 1); }
  console.log(`not started, client without a team: ${waiting.length}`, Object.fromEntries(by));
  console.log(`in review though nobody has it: ${reviewed.length}`, reviewed.map((t) => t.title));
  if (!process.argv.includes("--apply")) return;
  mkdirSync("backups", { recursive: true });
  const file = `backups/unallocated-tasks-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  const keep = (t: (typeof reviewed)[number]) => ({ id: t.id, status: t.status, maker: t.makerEmployeeId, checker: t.checkerEmployeeId, reviewer: t.reviewerEmployeeId, assignments: t.assignments, entry: t.complianceEntry });
  const planLines = await prisma.dailyPlanItem.findMany({ where: { taskId: { in: waiting.map((t) => t.id) }, startedAt: null, workedMinutes: 0, status: null, plan: { planDate: { gte: today }, eodSubmittedAt: null } } });
  writeFileSync(file, JSON.stringify({ waiting: waiting.map(keep), reviewed: reviewed.map(keep), planLines }, null, 1));
  const ids = waiting.map((t) => t.id), back = reviewed.map((t) => t.id), all = [...ids, ...back];
  await prisma.$transaction([
    prisma.task.updateMany({ where: { id: { in: all } }, data: { status: "PENDING", makerEmployeeId: null, checkerEmployeeId: null, reviewerEmployeeId: null } }),
    prisma.taskAssignment.updateMany({ where: { taskId: { in: ids }, removedAt: null }, data: { removedAt: new Date() } }),
    prisma.complianceEntry.updateMany({ where: { taskId: { in: all } }, data: { unallocated: true, responsibleEmployeeId: null, checkerEmployeeId: null, reviewerEmployeeId: null } }),
    prisma.dailyPlanItem.deleteMany({ where: { taskId: { in: ids }, startedAt: null, workedMinutes: 0, status: null, plan: { planDate: { gte: today }, eodSubmittedAt: null } } }),
    prisma.taskActivity.createMany({ data: all.map((taskId) => ({ taskId, type: "ASSIGNED" as const, toValue: null, note: "Client has no team: waiting for allocation" })) }),
  ], );
  console.log(`done; old values in ${file}`);
}
main().finally(() => prisma.$disconnect());
