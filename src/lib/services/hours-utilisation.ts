import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { dateOnly, toIsoDate } from "@/lib/dates";
import { availableFor, utilisation, type Utilisation } from "@/lib/domain/hours-utilisation";
import type { AppContext } from "@/lib/session";
import { travelByDay } from "./travel";
import { timesheetWho } from "./worklog";
import { getPolicy, noTimesheetIds } from "./office-rules";

export type UtilisationRow = Utilisation & { employeeId: string; name: string; date: string; attendance: string | null; entries: number };

/**
 * Available vs utilised hours per person per day in a period (client feedback 8 Dec 2026), for the people
 * whose timesheets the viewer sees: everyone who was at work (Present / Half day) or logged time that day.
 * Available = the firm's working day (Settings → required minutes, 9 h); a day not marked present has
 * none available, so anything logged on it shows as over.
 */
export async function hoursUtilisation(ctx: AppContext, from: string, to: string, employeeId?: string): Promise<{ rows: UtilisationRow[]; dayMinutes: number }> {
  const who = timesheetWho(ctx);
  const employeeWhere: Prisma.EmployeeWhereInput = { organizationId: ctx.organization.id, ...(who.employee ? (who.employee as Prisma.EmployeeWhereInput) : {}), ...(who.employeeId ? { id: who.employeeId as string } : {}), ...(employeeId ? { AND: [{ id: employeeId }] } : {}) };
  const range = { gte: dateOnly(from), lte: dateOnly(to) };
  const [policy, none, logged, records, travel] = await Promise.all([
    getPolicy(ctx.organization.id),
    noTimesheetIds(ctx.organization.id),
    prisma.timesheetEntry.groupBy({
      by: ["employeeId", "workDate"],
      where: { organizationId: ctx.organization.id, ...who, workDate: range, ...(employeeId ? { employeeId } : {}) },
      _sum: { approxMinutes: true },
      _count: { _all: true },
    }),
    prisma.attendanceRecord.findMany({
      where: { organizationId: ctx.organization.id, attendanceDate: range, status: { in: ["PRESENT", "HALF_DAY"] }, employee: employeeWhere },
      select: { employeeId: true, attendanceDate: true, status: true },
    }),
    travelByDay(ctx.organization, from, to, employeeId ? [employeeId] : undefined),
  ]);
  const dayMinutes = policy.row.requiredMinutes || 540;
  const key = (e: string, d: Date) => `${e}|${toIsoDate(d)}`;
  const att = new Map(records.map((r) => [key(r.employeeId, r.attendanceDate), r.status as string]));
  const log = new Map(logged.map((g) => [key(g.employeeId, g.workDate), { minutes: g._sum.approxMinutes ?? 0, count: g._count._all }]));
  // Not for people without the timesheet (office boy, driver), unless they logged work all the same.
  const keys = [...new Set([...att.keys(), ...log.keys()])].filter((k) => log.has(k) || !none.has(k.split("|")[0]));
  const ids = [...new Set(keys.map((k) => k.split("|")[0]))];
  const names = new Map((await prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } })).map((e) => [e.id, `${e.firstName} ${e.lastName ?? ""}`.trim()]));
  const rows = keys.map((k) => {
    const [id, date] = k.split("|");
    const status = att.get(k) ?? null;
    const l = log.get(k);
    return { employeeId: id, name: names.get(id) ?? "—", date, attendance: status, entries: l?.count ?? 0, ...utilisation(availableFor(status, dayMinutes), l?.minutes ?? 0, travel.get(k)?.minutes ?? 0) };
  });
  rows.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  return { rows, dayMinutes };
}

/** Totals of a set of rows (the summary above the table). */
export function totals(rows: readonly Utilisation[]): Utilisation {
  const available = rows.reduce((s, r) => s + r.available, 0);
  const utilised = rows.reduce((s, r) => s + r.utilised, 0);
  return utilisation(available, utilised, rows.reduce((s, r) => s + r.travel, 0));
}
