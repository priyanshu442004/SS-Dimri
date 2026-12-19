// Re-works out the day (scheduled start / end) saved on attendance records from a date, by the person's
// team (2 Dec 2026 rules: backend = office hours; outsourcing = 9 h from the client's opening time;
// multi-client visit = office hours, 8 h 30 min on a day marked in or out at a client).
// Used once after the three-teams deploy so the whole of December follows one set of rules.
//
//   npx tsx scripts/recompute-day-schedules.ts <organizationId> 2026-12-01          (dry run: prints changes)
//   npx tsx scripts/recompute-day-schedules.ts <organizationId> 2026-12-01 --apply  (writes them)
//   … --team MULTI_CLIENT   only people of that team (client, 8 Dec 2026: the multi-client visit rules from 1 Dec)
//   … --employee <id>     only this person (18 Dec 2026: moved to the multi-client team during the month)
//   npx tsx scripts/recompute-day-schedules.ts --restore <backup.json>   puts the saved old values back
// --apply first writes every record it will change (id, old and new start / end) to
// backups/attendance/day-schedules-<timestamp>.json. A day with a revised reporting time (Admin) keeps it.
//
// Only days with a mark-in are touched (absences and leave have no hours to change).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";
import { daySchedule, hhmm, isClientPlace } from "../src/lib/domain/attendance-policy";
import { hhmmToMinutes } from "../src/lib/dates";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--restore") {
    const saved = JSON.parse(readFileSync(args[1], "utf8")) as { id: string; old: { start: string | null; end: string | null } }[];
    for (const r of saved) await prisma.attendanceRecord.update({ where: { id: r.id }, data: { scheduledStart: r.old.start, scheduledEnd: r.old.end } });
    console.log(`${saved.length} records restored from ${args[1]}.`);
    await prisma.$disconnect();
    return;
  }
  const [orgId, from] = args;
  if (!orgId || !/^\d{4}-\d{2}-\d{2}$/.test(from ?? "")) throw new Error("Usage: recompute-day-schedules.ts <organizationId> <YYYY-MM-DD> [--team MULTI_CLIENT] [--apply]");
  const apply = args.includes("--apply");
  const teamAt = args.indexOf("--team");
  const team = teamAt >= 0 ? args[teamAt + 1] : undefined;

  const empAt = args.indexOf("--employee");
  const employeeId = empAt >= 0 ? args[empAt + 1] : undefined;
  if (empAt >= 0 && !/^[0-9a-f-]{36}$/.test(employeeId ?? "")) throw new Error("--employee needs an employee id.");

  const row = await prisma.attendancePolicy.findUniqueOrThrow({ where: { organizationId: orgId } });
  const times = {
    officeStart: row.officeStart, reportingGraceUntil: row.reportingGraceUntil, officeEnd: row.officeEnd, leavingGraceUntil: row.leavingGraceUntil,
    halfDayIfLeavingBefore: row.halfDayIfLeavingBefore, autoAbsentAt: row.autoAbsentAt, onsiteRequiredMinutes: row.onsiteRequiredMinutes, multiClientSiteMinutes: row.multiClientSiteMinutes,
  };
  const clients = await prisma.client.findMany({ where: { organizationId: orgId, officeOpensAt: { not: null } }, select: { tradeName: true, officeOpensAt: true } });
  const opens = (place: string | null) => (place ? clients.find((c) => c.tradeName.toLowerCase() === place.trim().toLowerCase())?.officeOpensAt ?? null : null);
  const records = await prisma.attendanceRecord.findMany({
    where: { organizationId: orgId, attendanceDate: { gte: new Date(`${from}T00:00:00Z`) }, timeIn: { not: null }, ...(team ? { employee: { attendanceProfile: team as never } } : {}), ...(employeeId ? { employeeId } : {}) },
    orderBy: [{ attendanceDate: "asc" }],
    select: { id: true, employeeId: true, attendanceDate: true, workLocation: true, workPlace: true, timeOutWorkLocation: true, scheduledStart: true, scheduledEnd: true, employee: { select: { firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true } } },
  });
  // A revised reporting time for the day (Admin) wins, exactly as at mark-in.
  const overrides = await prisma.reportingTimeOverride.findMany({ where: { organizationId: orgId, workDate: { gte: new Date(`${from}T00:00:00Z`) } }, select: { employeeId: true, workDate: true, reportingTime: true } });
  const overrideOf = (employeeId: string, d: Date) => overrides.find((o) => o.employeeId === employeeId && o.workDate.getTime() === d.getTime())?.reportingTime ?? null;
  const plan: { id: string; who: string; date: string; old: { start: string | null; end: string | null }; next: { start: string; end: string } }[] = [];
  let changed = 0;
  for (const r of records) {
    const s = daySchedule(times, { ...r.employee, reportingOverride: overrideOf(r.employeeId, r.attendanceDate) }, { inLocation: r.workLocation, outLocation: r.timeOutWorkLocation, clientOpens: isClientPlace(r.workLocation) ? opens(r.workPlace) : null });
    const start = hhmm(s.start);
    const end = hhmm(s.end);
    if (start === r.scheduledStart && end === r.scheduledEnd) continue;
    changed++;
    const len = (a: string | null, b: string | null) => (a && b ? `${(hhmmToMinutes(b) - hhmmToMinutes(a)) / 60} h` : "—");
    console.log(`${r.attendanceDate.toISOString().slice(0, 10)}  ${`${r.employee.firstName} ${r.employee.lastName ?? ""}`.trim().padEnd(22)} ${r.employee.attendanceProfile.padEnd(12)} ${String(r.workLocation).padEnd(13)}→${String(r.timeOutWorkLocation).padEnd(13)} ${r.scheduledStart}–${r.scheduledEnd} (${len(r.scheduledStart, r.scheduledEnd)})  ⇒  ${start}–${end} (${len(start, end)})`);
    plan.push({ id: r.id, who: `${r.employee.firstName} ${r.employee.lastName ?? ""}`.trim(), date: r.attendanceDate.toISOString().slice(0, 10), old: { start: r.scheduledStart, end: r.scheduledEnd }, next: { start, end } });
  }
  if (apply && plan.length) {
    mkdirSync("backups/attendance", { recursive: true });
    const file = `backups/attendance/day-schedules-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    writeFileSync(file, JSON.stringify(plan, null, 2));
    console.log(`Backup of the old values: ${file} (undo with --restore ${file})`);
    for (const r of plan) {
      // Only if the record still holds the value read above (nobody changed it meanwhile).
      const res = await prisma.attendanceRecord.updateMany({ where: { id: r.id, scheduledStart: r.old.start, scheduledEnd: r.old.end }, data: { scheduledStart: r.next.start, scheduledEnd: r.next.end } });
      if (res.count !== 1) console.log(`  skipped (changed meanwhile): ${r.date} ${r.who}`);
    }
  }
  console.log(`${records.length} marked-in days from ${from}${team ? ` (team ${team})` : ""}; ${changed} ${apply ? "updated" : "would change (dry run — add --apply)"}.`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
