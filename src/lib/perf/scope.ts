import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { dateOnly, isoDateInTz } from "@/lib/dates";
import type { Scope } from "./compute";
import { parseDim, resolvePeriod, shiftIso, type DimKey } from "./period";

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The firm, period (from ?period=&from=&to=) and dimension (?dim=) of one page load. */
export async function scopeFromSearch(org: { id: string; tradeName: string; timezone: string }, search: Search): Promise<{ scope: Scope; dim: DimKey }> {
  const today = isoDateInTz(new Date(), org.timezone);
  const hol = await prisma.holiday.findMany({ where: { organizationId: org.id, holidayDate: { gte: dateOnly(shiftIso(today, -60)), lte: dateOnly(today) } }, select: { holidayDate: true } });
  const period = resolvePeriod({ period: one(search.period), from: one(search.from), to: one(search.to) }, today, new Set(hol.map((h) => h.holidayDate.toISOString().slice(0, 10))));
  return { scope: { orgId: org.id, tz: org.timezone, firm: org.tradeName, period, rid: randomUUID() }, dim: parseDim(one(search.dim)) };
}
