import "server-only";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { clientKey, matchClient, notAClient } from "@/lib/domain/client-names";
import { comboWarnings, type ComboWarning } from "@/lib/domain/compliance-combos";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { removedComplianceTasks } from "./compliance-cleanup";

// Set-up checks (client, 26 Dec 2026): what an administrator should put right so the ERP's figures are correct —
// clients without a location for attendance, compliances that cannot stand together, open tasks of a compliance
// the client no longer has, and client names typed by hand.

const ACTIVE = (organizationId: string) => ({ organizationId, status: "ACTIVE" as const });

export type NoPlaceClient = { id: string; name: string; code: string | null; city: string | null; team: string[] };

export const noPlaceCount = (organizationId: string) => prisma.client.count({ where: { ...ACTIVE(organizationId), geoPlaces: { none: {} } } });

/** Active clients nobody can mark attendance at with a location check: no location is set. */
export async function clientsWithoutPlace(organizationId: string): Promise<NoPlaceClient[]> {
  const rows = await prisma.client.findMany({
    where: { ...ACTIVE(organizationId), geoPlaces: { none: {} } },
    orderBy: { tradeName: "asc" },
    select: {
      id: true, tradeName: true, clientCode: true, address: true, state: true,
      teamAllocations: { where: { status: { in: ["ACTIVE", "PLANNED"] } }, select: { employee: { select: { firstName: true, lastName: true } } } },
    },
  });
  return rows.map((c) => ({
    id: c.id, name: c.tradeName, code: c.clientCode, city: c.address?.trim() || c.state || null,
    team: [...new Set(c.teamAllocations.map((a) => `${a.employee.firstName} ${a.employee.lastName ?? ""}`.trim()))],
  }));
}

export type ComboClient = { id: string; name: string; code: string | null; warnings: ComboWarning[] };

/** Active clients whose ticked compliances cannot stand together. */
export async function wrongCombinations(organizationId: string): Promise<ComboClient[]> {
  const rows = await prisma.client.findMany({
    where: ACTIVE(organizationId), orderBy: { tradeName: "asc" },
    select: { id: true, tradeName: true, clientCode: true, compliances: { select: { item: { select: { code: true } } } } },
  });
  return rows
    .map((c) => ({ id: c.id, name: c.tradeName, code: c.clientCode, warnings: comboWarnings(c.compliances.map((x) => x.item.code)) }))
    .filter((c) => c.warnings.length);
}

export type TypedName = { key: string; names: string[]; records: number; suggested: { id: string; name: string } | null };

async function typedRows(organizationId: string) {
  const [entries, items, lines] = await Promise.all([
    prisma.timesheetEntry.groupBy({ by: ["clientNameText"], where: { organizationId, clientId: null, clientNameText: { not: null } }, _count: { _all: true } }),
    prisma.dailyPlanItem.groupBy({ by: ["clientName"], where: { plan: { organizationId }, clientId: null, clientName: { not: null } }, _count: { _all: true } }),
    prisma.trackerLine.groupBy({ by: ["clientName"], where: { organizationId, clientId: null }, _count: { _all: true } }),
  ]);
  return [
    ...entries.map((r) => ({ name: r.clientNameText!, n: r._count._all })),
    ...items.map((r) => ({ name: r.clientName!, n: r._count._all })),
    ...lines.map((r) => ({ name: r.clientName, n: r._count._all })),
  ].filter((r) => r.name.trim() && !notAClient(r.name));
}

/** Client names typed by hand in the timesheet, the plan and the tracker, one line per name however it was written. */
export async function typedClientNames(organizationId: string): Promise<TypedName[]> {
  const [rows, clients] = await Promise.all([typedRows(organizationId), prisma.client.findMany({ where: { organizationId, status: { not: "REJECTED" } }, select: { id: true, tradeName: true } })]);
  const by = new Map<string, { names: Set<string>; records: number }>();
  for (const r of rows) {
    const g = by.get(clientKey(r.name)) ?? { names: new Set<string>(), records: 0 };
    g.names.add(r.name.trim());
    g.records += r.n;
    by.set(clientKey(r.name), g);
  }
  return [...by].map(([key, g]) => {
    const hit = matchClient(clients, [...g.names][0]);
    return { key, names: [...g.names].sort(), records: g.records, suggested: hit && { id: hit.id, name: hit.tradeName } };
  }).sort((a, b) => Number(!!b.suggested) - Number(!!a.suggested) || b.records - a.records);
}

/** Joins typed names to clients: their timesheet entries, plan lines and tracker lines carry the client from now on. */
export async function joinTypedNames(ctx: AppContext, pairs: { key: string; clientId: string }[]): Promise<number> {
  if (!can(ctx, "org.manage")) throw new BusinessRuleError("Only an administrator joins client names.");
  const organizationId = ctx.organization.id;
  const [rows, clients] = await Promise.all([typedRows(organizationId), prisma.client.findMany({ where: { organizationId, id: { in: pairs.map((p) => p.clientId) } }, select: { id: true, tradeName: true } })]);
  const names = new Map<string, Set<string>>();
  for (const r of rows) names.set(clientKey(r.name), (names.get(clientKey(r.name)) ?? new Set()).add(r.name));
  return prisma.$transaction(async (tx) => {
    let total = 0;
    for (const p of pairs) {
      const client = clients.find((c) => c.id === p.clientId), written = [...(names.get(p.key) ?? [])];
      if (!client) throw new BusinessRuleError("Client not found.");
      if (!written.length) continue;
      const [entries, items, lines] = await Promise.all([
        tx.timesheetEntry.updateManyAndReturn({ where: { organizationId, clientId: null, clientNameText: { in: written } }, data: { clientId: client.id, clientNameText: client.tradeName }, select: { id: true } }),
        tx.dailyPlanItem.updateManyAndReturn({ where: { plan: { organizationId }, clientId: null, clientName: { in: written } }, data: { clientId: client.id, clientName: client.tradeName }, select: { id: true } }),
        tx.trackerLine.updateManyAndReturn({ where: { organizationId, clientId: null, clientName: { in: written } }, data: { clientId: client.id, clientName: client.tradeName }, select: { id: true } }),
      ]);
      total += entries.length + items.length + lines.length;
      // Which records were changed, and from which spelling: enough to undo it.
      await audit(tx, ctx, "client.typed_names_joined", "client", client.id, { names: written, timesheet: entries.map((x) => x.id), plan: items.map((x) => x.id), tracker: lines.map((x) => x.id) });
    }
    return total;
  }, { timeout: 60_000 });
}

/** Figures of the tabs. */
export async function checkCounts(ctx: AppContext) {
  const org = ctx.organization.id;
  const [places, combos, removed, names] = await Promise.all([noPlaceCount(org), wrongCombinations(org), removedComplianceTasks(ctx), typedClientNames(org)]);
  return { places, combos: combos.length, removed: removed.length, names: names.length };
}
