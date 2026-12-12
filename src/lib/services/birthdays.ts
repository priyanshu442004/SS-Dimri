import "server-only";
import { prisma } from "@/lib/db";
import { isoDateInTz, toIsoDate } from "@/lib/dates";
import { BIRTHDAY_NOTICE_DAYS, nextBirthday } from "@/lib/domain/birthdays";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";

export type BirthdayPerson = { id: string; name: string; role: string | null; photoFileId: string | null; years: number | null };
export type UpcomingBirthday = Omit<BirthdayPerson, "years"> & { date: string; inDays: number; wished: boolean };

/** Everyone in the firm with a birthday within `days` days, nearest first; the viewer's own is left out. */
async function birthdaysWithin(ctx: AppContext, days: number) {
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  const rows = await prisma.employee.findMany({
    where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" }, dateOfBirth: { not: null }, ...(ctx.employee ? { id: { not: ctx.employee.id } } : {}) },
    select: { id: true, firstName: true, lastName: true, dateOfBirth: true, profilePictureFileId: true, designation: { select: { name: true } }, department: { select: { name: true } } },
    orderBy: { firstName: "asc" },
  });
  return rows
    .map((e) => ({
      id: e.id,
      name: `${e.firstName} ${e.lastName ?? ""}`.trim(),
      role: [e.designation?.name, e.department?.name].filter(Boolean).join(" · ") || null,
      photoFileId: e.profilePictureFileId,
      years: Number(today.slice(0, 4)) - e.dateOfBirth!.getUTCFullYear(),
      ...nextBirthday(toIsoDate(e.dateOfBirth!), today),
    }))
    .filter((e) => e.inDays <= days)
    .sort((a, b) => a.inDays - b.inDays);
}

/**
 * Staff whose birthday is today in the firm's time zone (client, 4 Dec 2026: a pop-up for the
 * administrators). `years` is the age they turn, for the administrator's eyes only.
 */
export async function birthdaysToday(ctx: AppContext): Promise<BirthdayPerson[]> {
  return (await birthdaysWithin(ctx, 0)).map(({ id, name, role, photoFileId, years }) => ({ id, name, role, photoFileId, years }));
}

/**
 * Birthdays of the coming week for every colleague's dashboard (client, 12 Dec 2026), whoever they are and
 * whatever their team: never the viewer's own, and never an age or year of birth. Profile pictures are
 * private files of the administrators, so others see initials.
 */
export async function upcomingBirthdays(ctx: AppContext): Promise<UpcomingBirthday[]> {
  const people = await birthdaysWithin(ctx, BIRTHDAY_NOTICE_DAYS);
  if (!people.length) return [];
  const wished = await wishedToday(ctx, people.filter((p) => p.inDays === 0).map((p) => p.id));
  const photos = can(ctx, "employees.manage") || can(ctx, "employees.approve");
  return people.map(({ id, name, role, photoFileId, date, inDays }) => ({ id, name, role, date, inDays, photoFileId: photos ? photoFileId : null, wished: wished.has(id) }));
}

/** Of these colleagues, the ones this person has already wished today. */
export async function wishedToday(ctx: AppContext, employeeIds: string[]): Promise<Set<string>> {
  if (!employeeIds.length) return new Set();
  const rows = await prisma.auditLog.findMany({
    where: { organizationId: ctx.organization.id, actorUserId: ctx.user.id, action: "birthday.wished", entityId: { in: employeeIds }, createdAt: { gte: new Date(Date.now() - 20 * 3600_000) } },
    select: { entityId: true },
  });
  return new Set(rows.flatMap((r) => (r.entityId ? [r.entityId] : [])));
}
