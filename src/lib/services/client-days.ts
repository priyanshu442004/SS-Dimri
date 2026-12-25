import "server-only";
import { prisma } from "@/lib/db";
import { dateOnly, toIsoDate } from "@/lib/dates";
import { isPlannedOn } from "@/lib/domain/allocation-schedule";
import { isClientPlace, type DayTiming, type ScheduleOwner } from "@/lib/domain/attendance-policy";
import { parseWeek, weekIndex, weekOn, type WeekDay } from "@/lib/domain/client-week";
import { overridesOn } from "./reporting-overrides";
import { isOffDay } from "./office-rules";

// The client's own calendar in the attendance of the people who sit there (S.No. 229 and 234, 25 Dec 2026):
//   - Client holiday: approved for one person ("Client office closed today"), or on the client's holiday list,
//     which applies by itself to everyone placed at that client on the day.
//   - Fixed weekly timing of a dedicated client: opening / closing time and weekly off of each day.
// Attendance, the register, the 12:00 absent mark and payroll all ask here, so they never differ.

type Alloc = Awaited<ReturnType<typeof allocationsOf>>[number];

const allocationsOf = (organizationId: string, from: Date, to: Date, employeeIds?: string[]) => prisma.teamAllocation.findMany({
  where: { organizationId, status: "ACTIVE", startDate: { lte: to }, OR: [{ endDate: null }, { endDate: { gte: from } }], ...(employeeIds ? { employeeId: { in: employeeIds } } : {}) },
  select: { employeeId: true, clientId: true, startDate: true, endDate: true, resourceType: true, weekDays: true, frequency: true, visitDays: true, client: { select: { tradeName: true } }, employee: { select: { attendanceProfile: true } } },
});

const dedicated = (a: Pick<Alloc, "resourceType">) => /dedicated|fixed/i.test(a.resourceType ?? "");
/** Works from the firm's office for the client: the client being closed does not close their day. */
const fromOffice = (a: Alloc) => /backend/i.test(a.resourceType ?? "") || (a.employee.attendanceProfile === "STANDARD" && !dedicated(a)) || a.employee.attendanceProfile === "DRIVER";
const running = (a: Pick<Alloc, "startDate" | "endDate">, day: Date) => a.startDate <= day && (!a.endDate || a.endDate >= day);

export type ClientDays = {
  /** The closed client of this person's day, or null. */
  holiday: (employeeId: string, iso: string) => string | null;
  /** The weekly timing row of the fixed client this person sits at, or null. */
  week: (employeeId: string, iso: string) => (WeekDay & { client: string }) | null;
  /** Opening and closing time for the day's schedule (null on a weekly off and for everyone else). */
  timing: (employeeId: string, iso: string) => DayTiming | null;
  /** Sunday / office holiday — or, for someone at a fixed client, the client's weekly off. */
  off: (employeeId: string, iso: string, holidays: ReadonlySet<string>) => boolean;
};

const NONE: ClientDays = { holiday: () => null, week: () => null, timing: () => null, off: (_e, iso, holidays) => isOffDay(iso, holidays) };

export async function clientDays(organizationId: string, from: Date, to: Date, employeeIds?: string[]): Promise<ClientDays> {
  const [listed, approved, tables] = await Promise.all([
    prisma.clientHoliday.findMany({ where: { organizationId, holidayDate: { gte: from, lte: to } }, select: { clientId: true, holidayDate: true } }),
    prisma.attendanceRequest.findMany({
      where: { organizationId, kind: "CLIENT_HOLIDAY", status: "APPROVED", requestDate: { gte: from, lte: to }, ...(employeeIds ? { employeeId: { in: employeeIds } } : {}) },
      select: { employeeId: true, requestDate: true, client: { select: { tradeName: true } } },
    }),
    prisma.clientWeeklyTiming.findMany({ where: { organizationId, effectiveFrom: { lte: to } }, select: { clientId: true, effectiveFrom: true, days: true } }),
  ]);
  if (!listed.length && !approved.length && !tables.length) return NONE;
  const own = new Map(approved.map((r) => [`${r.employeeId}|${toIsoDate(r.requestDate)}`, r.client?.tradeName ?? "Client"]));
  const closed = new Set(listed.map((h) => `${h.clientId}|${toIsoDate(h.holidayDate)}`));
  const weeks = new Map<string, { effectiveFrom: Date; days: WeekDay[] }[]>();
  for (const t of tables) {
    const days = parseWeek(t.days);
    if (days) weeks.set(t.clientId, [...(weeks.get(t.clientId) ?? []), { effectiveFrom: t.effectiveFrom, days }]);
  }
  const allocations = closed.size || weeks.size ? await allocationsOf(organizationId, from, to, employeeIds) : [];
  const byPerson = new Map<string, Alloc[]>();
  for (const a of allocations) byPerson.set(a.employeeId, [...(byPerson.get(a.employeeId) ?? []), a]);

  const week = (employeeId: string, iso: string) => {
    if (!weeks.size) return null;
    const day = dateOnly(iso);
    // Fixed client = a dedicated allocation, or the only client of an outsourcing team member.
    const mine = (byPerson.get(employeeId) ?? []).filter((a) => running(a, day) && a.employee.attendanceProfile !== "DRIVER");
    const only = new Set(mine.map((a) => a.clientId)).size === 1;
    const home = mine.filter((a) => weeks.has(a.clientId) && (dedicated(a) || (only && a.employee.attendanceProfile === "ONSITE")));
    const a = home.find((x) => isPlannedOn(x, day)) ?? home[0];
    const table = a && weekOn(weeks.get(a.clientId)!, day);
    return table ? { ...table.days[weekIndex(day)], client: a.client.tradeName } : null;
  };
  const holiday = (employeeId: string, iso: string) => {
    const mineApproved = own.get(`${employeeId}|${iso}`);
    if (mineApproved) return mineApproved;
    if (!closed.size) return null;
    const day = dateOnly(iso);
    const placed = (byPerson.get(employeeId) ?? []).filter((a) => running(a, day) && !fromOffice(a) && isPlannedOn(a, day));
    const shut = placed.filter((a) => closed.has(`${a.clientId}|${iso}`));
    if (!shut.length) return null;
    // Placed there full time, or every client of the day is closed; someone also due elsewhere has a normal day.
    return shut.some(dedicated) || shut.length === placed.length ? shut[0].client.tradeName : null;
  };
  return {
    holiday, week,
    timing: (e, iso) => { const w = week(e, iso); return w && !w.off ? { opens: w.opens, closes: w.closes } : null; },
    off: (e, iso, holidays) => { const w = week(e, iso); return w ? w.off || holidays.has(iso) : isOffDay(iso, holidays); },
  };
}

/** The person with everything that sets their hours on one day: a revised reporting time and their fixed client's timing. */
export async function withDay<T extends ScheduleOwner & { id: string }>(organizationId: string, e: T, day: Date): Promise<T & { reportingOverride: string | null; dayTiming: DayTiming | null }> {
  const [o, days] = await Promise.all([overridesOn(organizationId, day, [e.id]), clientDays(organizationId, day, day, [e.id])]);
  return { ...e, reportingOverride: o.get(e.id) ?? null, dayTiming: days.timing(e.id, toIsoDate(day)) };
}

/** Opening time and weekly timing of the client marked in at (by the name chosen), for the schedule of that day. */
export async function clientTimes(organizationId: string, location: string | null | undefined, workPlace: string | null | undefined, day: Date): Promise<{ clientOpens: string | null; clientTiming: DayTiming | null }> {
  const name = workPlace?.trim();
  if (!isClientPlace(location) || !name) return { clientOpens: null, clientTiming: null };
  const c = await prisma.client.findFirst({
    where: { organizationId, tradeName: { equals: name, mode: "insensitive" } },
    select: { officeOpensAt: true, weeklyTimings: { where: { effectiveFrom: { lte: day } }, orderBy: { effectiveFrom: "desc" }, take: 1, select: { days: true } } },
  });
  const row = parseWeek(c?.weeklyTimings[0]?.days)?.[weekIndex(day)];
  return { clientOpens: c?.officeOpensAt ?? null, clientTiming: row && !row.off ? { opens: row.opens, closes: row.closes } : null };
}
