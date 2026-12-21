import "server-only";
import { prisma } from "@/lib/db";
import { dateOnly, isoDateInTz, toIsoDate } from "@/lib/dates";
import { dayLegs, travelMinutes, type TravelLeg } from "@/lib/domain/travel";

export type DayTravel = { legs: TravelLeg[]; minutes: number };

/** Travel between clients per person and day in a period, keyed `employeeId|YYYY-MM-DD` (client, 21 Dec 2026). */
export async function travelByDay(org: { id: string; timezone: string }, from: string, to: string, employeeIds?: readonly string[]): Promise<Map<string, DayTravel>> {
  const range = { gte: dateOnly(from), lte: dateOnly(to) };
  const who = { organizationId: org.id, ...(employeeIds ? { employeeId: { in: [...employeeIds] } } : {}) };
  const [visits, travels] = await Promise.all([
    prisma.clientVisit.findMany({ where: { ...who, visitDate: range }, select: { employeeId: true, visitDate: true, placeName: true, startedAt: true, endedAt: true } }),
    prisma.visitTravel.findMany({ where: { ...who, travelDate: range }, select: { employeeId: true, travelDate: true, fromName: true, toName: true, startedAt: true, endedAt: true, endedBy: true } }),
  ]);
  if (!visits.length && !travels.length) return new Map();
  const ids = [...new Set([...visits, ...travels].map((x) => x.employeeId))];
  const lunches = await prisma.attendanceRecord.findMany({
    where: { organizationId: org.id, employeeId: { in: ids }, attendanceDate: range, lunchOutAt: { not: null } },
    select: { employeeId: true, attendanceDate: true, lunchOutAt: true, lunchInAt: true },
  });
  const key = (id: string, d: Date) => `${id}|${toIsoDate(d)}`;
  const lunchOf = new Map(lunches.map((l) => [key(l.employeeId, l.attendanceDate), { out: l.lunchOutAt, in: l.lunchInAt }]));
  const days = new Map<string, { visits: typeof visits; travels: typeof travels }>();
  const day = (k: string) => {
    let d = days.get(k);
    if (!d) days.set(k, (d = { visits: [], travels: [] }));
    return d;
  };
  for (const v of visits) day(key(v.employeeId, v.visitDate)).visits.push(v);
  for (const t of travels) day(key(t.employeeId, t.travelDate)).travels.push(t);
  const now = new Date();
  const today = isoDateInTz(now, org.timezone);
  const out = new Map<string, DayTravel>();
  for (const [k, d] of days) {
    const legs = dayLegs({ ...d, lunch: lunchOf.get(k), now: k.endsWith(today) ? now : null });
    if (legs.length) out.set(k, { legs, minutes: travelMinutes(legs) });
  }
  return out;
}
