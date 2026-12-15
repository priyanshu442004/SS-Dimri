import { clientNameWhere } from "./text-search";
import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { AppContext } from "@/lib/session";
import { clientScope, ownClientsWhere, splitsClientList } from "./clients";
import { isGstType } from "@/lib/domain/gst-type";
import { appendList, isUuid, listParam } from "@/lib/list-params";

// Filters and sorting of the Clients list, shared with its Excel export so both show the same clients.

export const CLIENT_STATUS_TABS = [
  { key: "all", label: "All" },
  { key: "PENDING_APPROVAL", label: "Pending approval" },
  { key: "ACTIVE", label: "Active" },
  { key: "ON_HOLD", label: "On hold" },
  { key: "INACTIVE", label: "Discontinued" },
  { key: "REJECTED", label: "Rejected" },
] as const;

export const CLIENT_SORTS = { name: "Name A–Z", name_desc: "Name Z–A", code: "Client code", newest: "Newest first", oldest: "Oldest first" } as const;
export type ClientSort = keyof typeof CLIENT_SORTS;

export type ClientView = "mine" | "team";

export type ClientFilters = {
  /** A lead's list (15 Dec 2026): their own clients (default) or their team's other clients. */
  view: ClientView;
  status: string;
  q: string;
  // Each filter takes several values (7 Dec 2026); empty = no filter.
  service: string[];
  department: string[];
  constitution: string[];
  state: string[];
  /** Employee ids, and/or "none" for clients with no team allocated. */
  team: string[];
  /** GST registration types (REGULAR / COMPOSITION / SURRENDERED), and/or "none" for not set. */
  gstType: string[];
  /** Client group ids (tracker S.No. 107). */
  group: string[];
  sort: ClientSort;
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function parseClientFilters(sp: Record<string, string | string[] | undefined>): ClientFilters {
  const status = str(sp.status);
  const sort = str(sp.sort);
  const short = (s: string) => s.length <= 60;
  return {
    view: str(sp.view) === "team" ? "team" : "mine",
    status: CLIENT_STATUS_TABS.some((t) => t.key === status) ? status : "all",
    q: str(sp.q).slice(0, 80),
    service: listParam(sp.service, isUuid),
    department: listParam(sp.dept, short),
    constitution: listParam(sp.con, isUuid),
    state: listParam(sp.state, short),
    team: listParam(sp.team, (t) => t === "none" || isUuid(t)),
    gstType: listParam(sp.gst, (g) => g === "none" || isGstType(g)),
    group: listParam(sp.group, isUuid),
    sort: sort in CLIENT_SORTS ? (sort as ClientSort) : "name",
  };
}

/** The "My clients" / "My team's clients" part of a lead's list; nothing for anyone else. */
export function clientViewWhere(ctx: AppContext, view: ClientView): Prisma.ClientWhereInput {
  if (!splitsClientList(ctx)) return {};
  return view === "team" ? { NOT: ownClientsWhere(ctx) } : ownClientsWhere(ctx);
}

export async function clientListWhere(ctx: AppContext, f: ClientFilters): Promise<Prisma.ClientWhereInput> {
  const q = f.q;
  return {
    AND: [
      clientScope(ctx),
      clientViewWhere(ctx, f.view),
      f.status === "all" ? {} : { status: f.status as Prisma.EnumClientStatusFilter["equals"] },
      q
        ? {
            OR: [
              await clientNameWhere(ctx.organization.id, q),
              { pan: { contains: q.toUpperCase() } },
              { tan: { contains: q.toUpperCase() } },
              { itFileNo: { contains: q, mode: "insensitive" } },
              { gstRegistrations: { some: { gstin: { contains: q.toUpperCase() } } } },
              { group: { name: { contains: q, mode: "insensitive" } } },
              { contacts: { some: { OR: [{ name: { contains: q, mode: "insensitive" } }, { mobile: { contains: q } }, { email: { contains: q, mode: "insensitive" } }] } } },
            ],
          }
        : {},
      f.service.length ? { services: { some: { serviceId: { in: f.service }, status: "ACTIVE" } } } : {},
      f.department.length ? { departments: { hasSome: f.department } } : {},
      f.constitution.length ? { constitutionId: { in: f.constitution } } : {},
      f.state.length
        ? { OR: f.state.flatMap((st) => [{ state: { equals: st, mode: "insensitive" as const } }, { gstRegistrations: { some: { state: { equals: st, mode: "insensitive" as const } } } }]) }
        : {},
      gstWhere(f.gstType),
      f.group.length ? { groupId: { in: f.group } } : {},
      teamWhere(f.team),
    ],
  };
}

function gstWhere(types: string[]): Prisma.ClientWhereInput {
  if (!types.length) return {};
  const real = types.filter((t) => t !== "none");
  const or: Prisma.ClientWhereInput[] = [];
  if (types.includes("none")) or.push({ gstRegistrationType: null });
  if (real.length) or.push({ gstRegistrationType: { in: real } }, { gstRegistrations: { some: { registrationType: { in: real } } } });
  return { OR: or };
}

function teamWhere(team: string[]): Prisma.ClientWhereInput {
  if (!team.length) return {};
  const people = team.filter((t) => t !== "none");
  const or: Prisma.ClientWhereInput[] = [];
  if (team.includes("none")) or.push({ teamAllocations: { none: { status: { in: ["ACTIVE", "PLANNED"] } } } });
  if (people.length) or.push({ teamAllocations: { some: { employeeId: { in: people }, status: { in: ["ACTIVE", "PLANNED"] } } } });
  return { OR: or };
}

export function clientListOrder(sort: ClientSort): Prisma.ClientOrderByWithRelationInput[] {
  switch (sort) {
    case "newest": return [{ createdAt: "desc" }];
    case "oldest": return [{ createdAt: "asc" }];
    case "code": return [{ clientCode: { sort: "asc", nulls: "last" } }, { tradeName: "asc" }];
    case "name_desc": return [{ tradeName: "desc" }];
    default: return [{ tradeName: "asc" }];
  }
}

export function clientFiltersQuery(f: ClientFilters, extra: Record<string, string | number> = {}) {
  const p = new URLSearchParams({
    ...(f.view === "team" && { view: "team" }),
    ...(f.status !== "all" && { status: f.status }),
    ...(f.q && { q: f.q }),
    ...(f.sort !== "name" && { sort: f.sort }),
  });
  appendList(p, "service", f.service);
  appendList(p, "dept", f.department);
  appendList(p, "con", f.constitution);
  appendList(p, "state", f.state);
  appendList(p, "team", f.team);
  appendList(p, "gst", f.gstType);
  appendList(p, "group", f.group);
  for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}
