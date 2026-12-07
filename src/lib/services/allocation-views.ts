import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { FREQUENCY_KEYS, type Frequency } from "@/lib/domain/allocation-schedule";
import { lineIds, seesFirm } from "@/lib/hierarchy";
import { NO_EMPLOYEE } from "@/lib/ids";
import { appendList, isUuid, listParam } from "@/lib/list-params";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { clientScope } from "./clients";

/**
 * Who sees which allocations (tracker S.No. 110, hierarchy rule of S.No. 97): the owner / administrators
 * (or "see everyone's allocation" given by name) everything; a Team Leader / Manager their own line
 * (everyone reporting to them, all levels); anyone else only their own — where they are the team member,
 * the reviewer (Reports to) or the Team Leader.
 */
export async function allocationScope(ctx: AppContext): Promise<{ where: Prisma.TeamAllocationWhereInput; firm: boolean; line: string[] | null }> {
  // Access restrictions (7 Dec 2026): allocations of a hidden staff member or a hidden client are left out.
  const hideE = ctx.hiddenEmployeeIds ?? [];
  const hideC = ctx.hiddenClientIds ?? [];
  const hidden: Prisma.TeamAllocationWhereInput = { ...(hideE.length ? { employeeId: { notIn: hideE } } : {}), ...(hideC.length ? { clientId: { notIn: hideC } } : {}) };
  if (seesFirm(ctx, "allocations.view_all")) return { where: hidden, firm: true, line: null };
  const me = ctx.employee?.id ?? NO_EMPLOYEE;
  const line = can(ctx, "allocations.view_all") ? await lineIds(ctx) : [me];
  const ids = line.length ? line : [me];
  return { where: { OR: [{ employeeId: { in: ids } }, { reportsToEmployeeId: { in: ids } }, { teamLeaderEmployeeId: { in: ids } }], ...hidden }, firm: false, line: ids };
}

// Filters of the Team allocation page, shared with its Excel export so both show the same rows.

/** Status filter (several can be ticked); none ticked = all (not cancelled); not given = current & planned. */
export const ALLOCATION_STATUS_FILTERS = {
  ACTIVE: "Active now",
  PLANNED: "Starting later",
  ENDED: "Ended (history)",
} as const;
export type AllocationStatusFilter = keyof typeof ALLOCATION_STATUS_FILTERS;
const CURRENT: AllocationStatusFilter[] = ["ACTIVE", "PLANNED"];
export const isCurrentStatus = (s: readonly string[]) => s.length === 2 && CURRENT.every((c) => s.includes(c));

export type AllocationFilters = {
  // Several values each (7 Dec 2026); empty = no filter.
  client: string[];
  person: string[];
  type: string[];
  frequency: Frequency[];
  /** Empty = every status (cancelled left out). */
  status: AllocationStatusFilter[];
  q: string;
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function parseAllocationFilters(sp: Record<string, string | string[] | undefined>): AllocationFilters {
  const raw = listParam(sp.status);
  // Old links: ?status=current / ?status=all.
  const status: AllocationStatusFilter[] = !raw.length || raw.includes("current")
    ? [...CURRENT]
    : raw.includes("all") ? [] : (raw.filter((s) => s in ALLOCATION_STATUS_FILTERS) as AllocationStatusFilter[]);
  return {
    client: listParam(sp.client, isUuid),
    person: listParam(sp.person, isUuid),
    type: listParam(sp.type, (t) => t.length <= 60),
    frequency: listParam(sp.freq, (k) => (FREQUENCY_KEYS as string[]).includes(k)) as Frequency[],
    status,
    q: str(sp.q).slice(0, 80),
  };
}

export function allocationWhere(organizationId: string, f: AllocationFilters, scope: Prisma.TeamAllocationWhereInput = {}): Prisma.TeamAllocationWhereInput {
  return {
    organizationId,
    // The person's view (see allocationScope) AND the filters.
    AND: [scope, f.person.length ? { employeeId: { in: f.person } } : {}],
    ...(f.client.length ? { clientId: { in: f.client } } : {}),
    ...(f.type.length ? { resourceType: { in: f.type } } : {}),
    ...(f.frequency.length ? { frequency: { in: f.frequency } } : {}),
    status: f.status.length ? { in: f.status } : { not: "CANCELLED" },
    ...(f.q
      ? {
          OR: [
            { client: { tradeName: { contains: f.q, mode: "insensitive" } } },
            { client: { clientCode: { contains: f.q, mode: "insensitive" } } },
            { employee: { firstName: { contains: f.q, mode: "insensitive" } } },
            { employee: { lastName: { contains: f.q, mode: "insensitive" } } },
            { remark: { contains: f.q, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

export const filtersQuery = (f: AllocationFilters, extra: Record<string, string> = {}) => {
  const p = new URLSearchParams({
    ...(f.q && { q: f.q }),
    ...extra,
  });
  if (!f.status.length) p.set("status", "all");
  else if (!isCurrentStatus(f.status)) appendList(p, "status", f.status);
  appendList(p, "client", f.client);
  appendList(p, "person", f.person);
  appendList(p, "type", f.type);
  appendList(p, "freq", f.frequency);
  const s = p.toString();
  return s ? `?${s}` : "";
};

/**
 * Clients a person may allocate (client, 4 Dec 2026: a Senior sees only what is related to them): every active
 * client for the owner / administrators (or the right given by name); for anyone else the clients they see
 * plus the ones nobody is allocated to yet, so a newly added client can still be given to the team.
 */
export function allocatableClientWhere(ctx: AppContext): Prisma.ClientWhereInput {
  const active: Prisma.ClientWhereInput = { organizationId: ctx.organization.id, status: { in: ["ACTIVE", "ON_HOLD"] } };
  const hide = ctx.hiddenClientIds ?? [];
  if (hide.length) active.id = { notIn: hide };
  if (seesFirm(ctx, "allocations.view_all")) return active;
  return { AND: [active, { OR: [clientScope(ctx), { teamAllocations: { none: { status: { in: ["ACTIVE", "PLANNED"] } } } }] }] };
}
