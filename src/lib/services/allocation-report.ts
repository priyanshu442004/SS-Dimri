import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { clientNameWhere } from "./text-search";
import { prisma } from "@/lib/db";
import { dateOnly } from "@/lib/dates";
import { capacityFromPolicy, describeHours, spanHours } from "@/lib/domain/allocation";
import { ALLOCATION_ROLES } from "@/lib/domain/allocation-import";
import { describeSchedule } from "@/lib/domain/allocation-schedule";
import { getPolicy, leadNamesOf } from "./office-rules";
import { appendList, isUuid, listParam } from "@/lib/list-params";

const statusWhere = (f: ReportFilters): Prisma.ClientWhereInput => (f.status.length ? { status: { in: f.status as Prisma.EnumClientStatusFilter["in"] } } : {});
const notHiddenClient = (hide: ReportHide): Prisma.ClientWhereInput => (hide.clientIds?.length ? { id: { notIn: [...hide.clientIds] } } : {});

// Allocation reports (tracker S.No. 80 and 81, 21 Nov 2026): which clients are allocated and which are
// not (client-wise), and which clients each person has (team-wise) with role, days and hours. "Allocated"
// = an active or planned allocation that has not ended by today. Shared by the page and its Excel export.

/** Multi-value filters (7 Dec 2026): status [] = any status (not given = active clients); allocated [] = both. */
export type ReportFilters = { tab: "clients" | "team"; allocated: ("yes" | "no")[]; status: string[]; q: string; member: string[] };
export const REPORT_CLIENT_STATUSES = { ACTIVE: "Active", ON_HOLD: "On hold", PENDING_APPROVAL: "Pending approval", INACTIVE: "Discontinued" } as const;
/** Staff and clients hidden from the viewer (access restrictions). */
export type ReportHide = { clientIds?: readonly string[]; employeeIds?: readonly string[] };
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function parseReportFilters(sp: Record<string, unknown>): ReportFilters {
  const q = sp as Record<string, string | string[] | undefined>;
  const status = listParam(q.status);
  const allocated = listParam(q.allocated, (a) => a === "yes" || a === "no") as ("yes" | "no")[];
  return {
    tab: sp.tab === "team" ? "team" : "clients",
    allocated: allocated.length === 2 ? [] : allocated,
    status: !status.length ? ["ACTIVE"] : status.includes("all") ? [] : status.filter((s) => s in REPORT_CLIENT_STATUSES),
    q: str(sp.q).slice(0, 80),
    member: listParam(q.member, isUuid),
  };
}

export function reportQuery(f: ReportFilters, extra: Record<string, string> = {}) {
  const p = new URLSearchParams({ tab: f.tab, ...(f.q && { q: f.q }), ...extra });
  appendList(p, "allocated", f.allocated);
  if (!f.status.length) p.set("status", "all");
  else if (!(f.status.length === 1 && f.status[0] === "ACTIVE")) appendList(p, "status", f.status);
  appendList(p, "member", f.member);
  return `?${p}`;
}

const person = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

function liveAllocation(today: Date): Prisma.TeamAllocationWhereInput {
  return { status: { in: ["ACTIVE", "PLANNED"] }, OR: [{ endDate: null }, { endDate: { gte: today } }] };
}

/**
 * Client-wise: every client with its team (or none). `line` = a Team Leader's people (hierarchy rule):
 * then only the clients they handle, with only their people, and no firm-wide "not allocated" count.
 */
export async function clientAllocationReport(organizationId: string, f: ReportFilters, todayIso: string, line: string[] | null = null, hide: ReportHide = {}) {
  const today = dateOnly(todayIso);
  const hiddenPeople: Prisma.TeamAllocationWhereInput = hide.employeeIds?.length ? { employeeId: { notIn: [...hide.employeeIds] } } : {};
  const live: Prisma.TeamAllocationWhereInput = line ? { ...liveAllocation(today), AND: [{ employeeId: { in: line } }, hiddenPeople] } : { ...liveAllocation(today), ...hiddenPeople };
  const clients = await prisma.client.findMany({
    where: {
      organizationId,
      ...notHiddenClient(hide),
      ...(line ? { teamAllocations: { some: live } } : {}),
      ...statusWhere(f),
      ...(f.q ? await clientNameWhere(organizationId, f.q) : {}),
      ...(f.allocated.length === 1 ? (f.allocated[0] === "yes" ? { teamAllocations: { some: live } } : { teamAllocations: { none: live } }) : {}),
    },
    orderBy: { tradeName: "asc" },
    take: 5000,
    select: {
      id: true, tradeName: true, clientCode: true, status: true, departments: true,
      services: { where: { status: "ACTIVE" }, select: { service: { select: { name: true } } } },
      teamAllocations: { where: live, orderBy: { startDate: "asc" }, select: { seniorityLevel: true, startDate: true, employee: { select: { firstName: true, lastName: true, designation: { select: { name: true } } } } } },
    },
  });
  const rows = clients.map((c) => ({
    id: c.id, client: c.tradeName, code: c.clientCode ?? "", status: c.status,
    services: c.services.map((s) => s.service.name).join(", "),
    departments: c.departments.join(", "),
    team: c.teamAllocations.map((a) => `${person(a.employee)}${a.seniorityLevel ? ` (${ALLOCATION_ROLES[a.seniorityLevel]})` : ""}`),
    people: new Set(c.teamAllocations.map((a) => person(a.employee))).size,
  }));
  if (line) return { rows, allocatedCount: rows.length, notAllocated: 0, total: rows.length };
  const [allocatedCount, total] = await Promise.all([
    prisma.client.count({ where: { organizationId, ...notHiddenClient(hide), ...statusWhere(f), teamAllocations: { some: live } } }),
    prisma.client.count({ where: { organizationId, ...notHiddenClient(hide), ...statusWhere(f) } }),
  ]);
  return { rows, allocatedCount, notAllocated: total - allocatedCount, total };
}

/** Team-wise: each person's clients with role, days and hours. */
export async function teamAllocationReport(organizationId: string, f: ReportFilters, todayIso: string, line: string[] | null = null, hide: ReportHide = {}) {
  const hideE = hide.employeeIds?.length ? [...hide.employeeIds] : null;
  const today = dateOnly(todayIso);
  const cap = capacityFromPolicy((await getPolicy(organizationId)).row);
  const allocations = await prisma.teamAllocation.findMany({
    where: {
      organizationId, ...liveAllocation(today),
      AND: [
        f.member.length ? { employeeId: { in: f.member } } : {},
        line ? { employeeId: { in: line } } : {},
        hideE ? { employeeId: { notIn: hideE } } : {},
        hide.clientIds?.length ? { clientId: { notIn: [...hide.clientIds] } } : {},
      ],
      ...(f.q ? { client: await clientNameWhere(organizationId, f.q) } : {}),
    },
    orderBy: [{ employee: { firstName: "asc" } }, { client: { tradeName: "asc" } }],
    take: 10000,
    select: {
      id: true, employeeId: true, seniorityLevel: true, resourceType: true, startDate: true, endDate: true, status: true,
      weekDays: true, frequency: true, visitDays: true, firstHalfHours: true, secondHalfHours: true,
      client: { select: { tradeName: true, clientCode: true } },
      employee: { select: { firstName: true, lastName: true, permanentEmployeeCode: true, temporaryEmployeeCode: true, designation: { select: { name: true } } } },
      reportsTo: { select: { firstName: true, lastName: true } },
    },
  });
  // No reviewer set on the allocation: the person's usual Team Lead / Manager (S.No. 192).
  const leads = await leadNamesOf([...new Set(allocations.map((a) => a.employeeId))]);
  const num = (d: unknown) => (d === null || d === undefined ? null : Number(d));
  const rows = allocations.map((a) => {
    const span = { firstHalfHours: num(a.firstHalfHours), secondHalfHours: num(a.secondHalfHours) };
    const h = spanHours(span, cap);
    return {
      id: a.id, employeeId: a.employeeId, member: person(a.employee), code: a.employee.permanentEmployeeCode ?? a.employee.temporaryEmployeeCode ?? "",
      designation: a.employee.designation?.name ?? "", client: a.client.tradeName, clientCode: a.client.clientCode ?? "",
      role: a.seniorityLevel ? ALLOCATION_ROLES[a.seniorityLevel] : "", resourceType: a.resourceType ?? "",
      days: describeSchedule(a), hours: describeHours(span, cap), hoursPerDay: Math.round((h.first + h.second) * 100) / 100,
      from: a.startDate, to: a.endDate, planned: a.status === "PLANNED", reportsTo: a.reportsTo ? person(a.reportsTo) : leads.get(a.employeeId) ?? "",
    };
  });
  const people = await prisma.employee.findMany({
    where: { organizationId, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" }, AND: [line ? { id: { in: line } } : {}, hideE ? { id: { notIn: hideE } } : {}] },
    orderBy: { firstName: "asc" },
    select: { id: true, firstName: true, lastName: true, designation: { select: { name: true } } },
  });
  const byMember = new Map<string, number>();
  for (const r of rows) byMember.set(r.employeeId, (byMember.get(r.employeeId) ?? 0) + 1);
  const withoutClients = f.member.length || f.q ? [] : people.filter((p) => !byMember.has(p.id)).map((p) => ({ member: person(p), designation: p.designation?.name ?? "" }));
  return { rows, members: byMember.size, people: people.map((p) => ({ value: p.id, label: person(p) })), withoutClients };
}
