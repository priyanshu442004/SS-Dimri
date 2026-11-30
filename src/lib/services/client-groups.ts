import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zOptionalText, zRequiredText } from "@/lib/actions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { clientScope, groupIdFor } from "./clients";

// Client groups (tracker S.No. 109, reopened 28 Nov 2026: "how will a group be picked?"). One page to
// see every group, create one and tick its clients, add / remove clients, rename or delete a group, and
// suggestions: clients that share a PAN (one business registered more than once, e.g. a branch in
// another state) and are not grouped yet. Anyone who may edit clients manages groups.

const nameOf = (s: string) => s.replace(/\s+/g, " ").trim();
/** PAN of a client: its own, else the one inside its first GSTIN (characters 3–12). */
export const panOf = (c: { pan: string | null; gstRegistrations: { gstin: string }[] }) => (c.pan ?? c.gstRegistrations[0]?.gstin.slice(2, 12) ?? "").toUpperCase() || null;

export async function groupsOverview(ctx: AppContext) {
  const [groups, loose] = await Promise.all([
    prisma.clientGroup.findMany({
      where: { organizationId: ctx.organization.id },
      orderBy: { name: "asc" },
      include: { clients: { where: clientScope(ctx), orderBy: { tradeName: "asc" }, select: { id: true, tradeName: true, clientCode: true, state: true, pan: true, status: true, gstRegistrations: { select: { gstin: true, state: true } } } }, _count: { select: { clients: true } } },
    }),
    prisma.client.findMany({
      where: { AND: [clientScope(ctx), { groupId: null, status: { not: "REJECTED" } }] },
      orderBy: { tradeName: "asc" },
      select: { id: true, tradeName: true, clientCode: true, pan: true, gstRegistrations: { select: { gstin: true } } },
    }),
  ]);
  // Same PAN on more than one ungrouped client: suggest a group (named after the first one).
  const byPan = new Map<string, typeof loose>();
  for (const c of loose) {
    const pan = panOf(c);
    if (!pan || pan.length !== 10) continue;
    byPan.set(pan, [...(byPan.get(pan) ?? []), c]);
  }
  const suggestions = [...byPan.entries()].filter(([, cs]) => cs.length > 1).map(([pan, cs]) => ({ pan, clients: cs.map((c) => ({ id: c.id, name: c.tradeName, code: c.clientCode })) }));
  return { groups, loose: loose.map((c) => ({ id: c.id, name: c.tradeName, code: c.clientCode })), suggestions };
}

export const groupCreateSchema = z.object({ name: zRequiredText(120), "clientIds[]": z.array(z.uuid()).max(500).default([]) });
export const groupRenameSchema = z.object({ name: zRequiredText(120) });
export const groupAddSchema = z.object({ "clientIds[]": z.array(z.uuid()).min(1, "Tick at least one client").max(500), note: zOptionalText(10) });

async function editableClients(ctx: AppContext, ids: string[]) {
  const found = await prisma.client.findMany({ where: { AND: [clientScope(ctx), { id: { in: [...new Set(ids)] } }] }, select: { id: true, tradeName: true, groupId: true } });
  if (found.length !== new Set(ids).size) throw new BusinessRuleError("Some of the clients were not found.");
  return found;
}

/** Create a group (or use the one with this name) and put the ticked clients in it. */
export async function createGroup(ctx: AppContext, v: z.infer<typeof groupCreateSchema>) {
  const name = nameOf(v.name);
  const clients = await editableClients(ctx, v["clientIds[]"]);
  return prisma.$transaction(async (tx) => {
    const id = await groupIdFor(tx, ctx.organization.id, name);
    if (clients.length) await tx.client.updateMany({ where: { id: { in: clients.map((c) => c.id) } }, data: { groupId: id } });
    await audit(tx, ctx, "client_group.saved", "organization", ctx.organization.id, { groupId: id, added: clients.length });
    return { id, name, added: clients.length, moved: clients.filter((c) => c.groupId && c.groupId !== id).length };
  });
}

export async function addToGroup(ctx: AppContext, groupId: string, ids: string[]) {
  const g = await prisma.clientGroup.findFirst({ where: { id: groupId, organizationId: ctx.organization.id } });
  if (!g) throw new BusinessRuleError("Group not found.");
  const clients = await editableClients(ctx, ids);
  await prisma.$transaction(async (tx) => {
    await tx.client.updateMany({ where: { id: { in: clients.map((c) => c.id) } }, data: { groupId } });
    await audit(tx, ctx, "client_group.clients_added", "organization", ctx.organization.id, { groupId, added: clients.length });
  });
  return { name: g.name, added: clients.length };
}

export async function removeFromGroup(ctx: AppContext, clientId: string) {
  const [c] = await editableClients(ctx, [clientId]);
  await prisma.$transaction(async (tx) => {
    await tx.client.update({ where: { id: c.id }, data: { groupId: null } });
    await audit(tx, ctx, "client_group.client_removed", "client", c.id, { groupId: c.groupId });
  });
  return c.tradeName;
}

export async function renameGroup(ctx: AppContext, groupId: string, v: z.infer<typeof groupRenameSchema>) {
  const name = nameOf(v.name);
  const g = await prisma.clientGroup.findFirst({ where: { id: groupId, organizationId: ctx.organization.id } });
  if (!g) throw new BusinessRuleError("Group not found.");
  const clash = await prisma.clientGroup.findFirst({ where: { organizationId: ctx.organization.id, name: { equals: name, mode: "insensitive" }, id: { not: groupId } } });
  if (clash) throw new BusinessRuleError(`There is already a group "${clash.name}". Move its clients here or pick another name.`);
  await prisma.$transaction(async (tx) => {
    await tx.clientGroup.update({ where: { id: groupId }, data: { name } });
    await audit(tx, ctx, "client_group.renamed", "organization", ctx.organization.id, { groupId });
  });
}

/** Delete a group: its clients stay, just not grouped. */
export async function deleteGroup(ctx: AppContext, groupId: string) {
  const g = await prisma.clientGroup.findFirst({ where: { id: groupId, organizationId: ctx.organization.id }, select: { id: true, name: true } });
  if (!g) throw new BusinessRuleError("Group not found.");
  await prisma.$transaction(async (tx) => {
    await tx.client.updateMany({ where: { groupId: g.id, organizationId: ctx.organization.id }, data: { groupId: null } });
    await tx.clientGroup.delete({ where: { id: g.id } });
    await audit(tx, ctx, "client_group.deleted", "organization", ctx.organization.id, { groupId: g.id });
  });
  return g.name;
}
