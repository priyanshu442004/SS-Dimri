// Re-works out the day (scheduled start / end) saved on attendance records from a date, by the person's
// team (2 Dec 2026 rules: backend = office hours; outsourcing = 9 h from the client's opening time;
// multi-client visit = office hours, 8 h 30 min on a day marked in or out at a client).
// Used once after the three-teams deploy so the whole of December follows one set of rules.
//
//   npx tsx scripts/recompute-day-schedules.ts <organizationId> 2026-12-01          (dry run: prints changes)
//   npx tsx scripts/recompute-day-schedules.ts <organizationId> 2026-12-01 --apply  (writes them)
//   … --team MULTI_CLIENT   only people of that team (client, 8 Dec 2026: the multi-client visit rules from 1 Dec)
//
// Only days with a mark-in are touched (absences and leave have no hours to change).
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";
import { daySchedule, hhmm, isClientPlace } from "../src/lib/domain/attendance-policy";
import { hhmmToMinutes } from "../src/lib/dates";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });

async function main() {
  const args = process.argv.slice(2);
  const [orgId, from] = args;
  if (!orgId || !/^\d{4}-\d{2}-\d{2}$/.test(from ?? "")) throw new Error("Usage: recompute-day-schedules.ts <organizationId> <YYYY-MM-DD> [--team MULTI_CLIENT] [--apply]");
  const apply = args.includes("--apply");
  const teamAt = args.indexOf("--team");
  const team = teamAt >= 0 ? args[teamAt + 1] : undefined;

  const row = await prisma.attendancePolicy.findUniqueOrThrow({ where: { organizationId: orgId } });
  const times = {
    officeStart: row.officeStart, reportingGraceUntil: row.reportingGraceUntil, officeEnd: row.officeEnd, leavingGraceUntil: row.leavingGraceUntil,
    halfDayIfLeavingBefore: row.halfDayIfLeavingBefore, autoAbsentAt: row.autoAbsentAt, onsiteRequiredMinutes: row.onsiteRequiredMinutes, multiClientSiteMinutes: row.multiClientSiteMinutes,
  };
  const clients = await prisma.client.findMany({ where: { organizationId: orgId, officeOpensAt: { not: null } }, select: { tradeName: true, officeOpensAt: true } });
  const opens = (place: string | null) => (place ? clients.find((c) => c.tradeName.toLowerCase() === place.trim().toLowerCase())?.officeOpensAt ?? null : null);
  const records = await prisma.attendanceRecord.findMany({
    where: { organizationId: orgId, attendanceDate: { gte: new Date(`${from}T00:00:00Z`) }, timeIn: { not: null }, ...(team ? { employee: { attendanceProfile: team as never } } : {}) },
    orderBy: [{ attendanceDate: "asc" }],
    select: { id: true, attendanceDate: true, workLocation: true, workPlace: true, timeOutWorkLocation: true, scheduledStart: true, scheduledEnd: true, employee: { select: { firstName: true, lastName: true, attendanceProfile: true, siteReportingTime: true } } },
  });
  let changed = 0;
  for (const r of records) {
    const s = daySchedule(times, r.employee, { inLocation: r.workLocation, outLocation: r.timeOutWorkLocation, clientOpens: isClientPlace(r.workLocation) ? opens(r.workPlace) : null });
    const start = hhmm(s.start);
    const end = hhmm(s.end);
    if (start === r.scheduledStart && end === r.scheduledEnd) continue;
    changed++;
    const len = (a: string | null, b: string | null) => (a && b ? `${(hhmmToMinutes(b) - hhmmToMinutes(a)) / 60} h` : "—");
    console.log(`${r.attendanceDate.toISOString().slice(0, 10)}  ${`${r.employee.firstName} ${r.employee.lastName ?? ""}`.trim().padEnd(22)} ${r.employee.attendanceProfile.padEnd(12)} ${String(r.workLocation).padEnd(13)}→${String(r.timeOutWorkLocation).padEnd(13)} ${r.scheduledStart}–${r.scheduledEnd} (${len(r.scheduledStart, r.scheduledEnd)})  ⇒  ${start}–${end} (${len(start, end)})`);
    if (apply) await prisma.attendanceRecord.update({ where: { id: r.id }, data: { scheduledStart: start, scheduledEnd: end } });
  }
  console.log(`${records.length} marked-in days from ${from}${team ? ` (team ${team})` : ""}; ${changed} ${apply ? "updated" : "would change (dry run — add --apply)"}.`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
