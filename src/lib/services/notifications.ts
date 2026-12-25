import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { Role } from "@/lib/permissions";
import { attendanceOnlyPeople } from "./attendance-only";
import { queueExternal } from "./messaging";

type Note = { type: string; title: string; body?: string; link?: string };

export async function notifyUsers(tx: Prisma.TransactionClient, organizationId: string, userIds: string[], note: Note) {
  if (!userIds.length) return;
  // People who only mark attendance get no notices, in the app or by email / WhatsApp.
  const quiet = (await attendanceOnlyPeople(organizationId)).userIds;
  const unique = [...new Set(userIds)].filter((id) => !quiet.has(id));
  if (!unique.length) return;
  const rows = await tx.notification.createManyAndReturn({ data: unique.map((userId) => ({ organizationId, userId, ...note })), select: { id: true } });
  // Email / WhatsApp for the events the firm chose (Settings → Email & WhatsApp); sent after this is saved.
  queueExternal(organizationId, rows.map((r) => r.id), note);
}

export async function notifyEmployees(tx: Prisma.TransactionClient, organizationId: string, employeeIds: string[], note: Note) {
  if (!employeeIds.length) return;
  const members = await tx.organizationMembership.findMany({
    where: { organizationId, status: "ACTIVE", employeeId: { in: employeeIds } },
    select: { userId: true },
  });
  await notifyUsers(tx, organizationId, members.map((m) => m.userId), note);
}

/** Notify the portal logins of a client. */
export async function notifyClientUsers(tx: Prisma.TransactionClient, organizationId: string, clientId: string, note: Note) {
  const members = await tx.organizationMembership.findMany({ where: { organizationId, clientId, role: "CLIENT", status: "ACTIVE" }, select: { userId: true } });
  await notifyUsers(tx, organizationId, members.map((m) => m.userId), note);
}

export async function notifyRoles(tx: Prisma.TransactionClient, organizationId: string, roles: Role[], note: Note, exceptUserId?: string) {
  const members = await tx.organizationMembership.findMany({
    where: { organizationId, status: "ACTIVE", role: { in: roles } },
    select: { userId: true },
  });
  await notifyUsers(tx, organizationId, members.map((m) => m.userId).filter((id) => id !== exceptUserId), note);
}
