import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { dateOnly, isoDateInTz } from "@/lib/dates";
import { AI_REPORTING_EMAILS } from "@/lib/permissions";
import type { Scope } from "./compute";
import { SERVICE_GROUPS, parseFilters, type FilterKey } from "./filters";
import { resolvePeriod, shiftIso } from "./period";

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The firm, period (?period=&from=&to=), filters (?staff=&client=&service=&dept=&work=) and page (?page=2) of one load of /new/dashboard2. */
export async function scope2FromSearch(org: { id: string; tradeName: string; timezone: string }, search: Search): Promise<{ scope: Scope; page: 1 | 2 | 3 }> {
  const today = isoDateInTz(new Date(), org.timezone);
  const hol = await prisma.holiday.findMany({ where: { organizationId: org.id, holidayDate: { gte: dateOnly(shiftIso(today, -60)), lte: dateOnly(today) } }, select: { holidayDate: true } });
  const period = resolvePeriod({ period: one(search.period), from: one(search.from), to: one(search.to) }, today, new Set(hol.map((h) => h.holidayDate.toISOString().slice(0, 10))));
  const f = parseFilters((k: FilterKey) => one(search[k]));
  return { scope: { orgId: org.id, tz: org.timezone, firm: org.tradeName, period, rid: randomUUID(), f }, page: one(search.page) === "3" ? 3 : one(search.page) === "2" ? 2 : 1 };
}

export type FilterOptions = {
  staff: { id: string; name: string }[];
  client: { id: string; name: string }[];
  service: { id: string; name: string }[];
  dept: { id: string; name: string }[];
  work: { id: string; name: string }[];
};

/** The choices of the five filter boxes, from the firm's own masters. */
export async function filterOptions(orgId: string): Promise<FilterOptions> {
  const [staff, clients, depts, work] = await Promise.all([
    prisma.employee.findMany({
      where: { organizationId: orgId, approvalStatus: "APPROVED", employmentStatus: { in: ["ACTIVE", "PROBATION"] }, NOT: { membership: { user: { email: { in: [...AI_REPORTING_EMAILS] } } } } },
      select: { id: true, firstName: true, lastName: true }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    }),
    prisma.client.findMany({ where: { organizationId: orgId, status: { in: ["ACTIVE", "ON_HOLD", "PENDING_APPROVAL"] } }, select: { id: true, tradeName: true }, orderBy: { tradeName: "asc" } }),
    prisma.department.findMany({ where: { organizationId: orgId, employees: { some: { employmentStatus: { in: ["ACTIVE", "PROBATION"] } } } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.workType.findMany({ where: { organizationId: orgId, OR: [{ isActive: true }, { timesheetEntries: { some: {} } }] }, select: { name: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
  ]);
  return {
    staff: staff.map((e) => ({ id: e.id, name: `${e.firstName} ${e.lastName ?? ""}`.trim() })),
    client: clients.map((c) => ({ id: c.id, name: c.tradeName })),
    service: SERVICE_GROUPS.map((g) => ({ id: g, name: g })),
    dept: depts,
    work: [...new Set(work.map((w) => w.name.trim()))].map((n) => ({ id: n, name: n })),
  };
}
