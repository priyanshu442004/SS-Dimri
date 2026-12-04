import "server-only";
import { prisma } from "@/lib/db";
import { isoDateInTz } from "@/lib/dates";
import type { AppContext } from "@/lib/session";

export type BirthdayPerson = { id: string; name: string; role: string | null; photoFileId: string | null; years: number | null };

/** "MM-DD" of a date-of-birth stored as a date (UTC midnight). */
const monthDay = (d: Date) => d.toISOString().slice(5, 10);

/**
 * Staff whose birthday is today in the firm's time zone (client, 4 Dec 2026: a pop-up for the
 * administrators). 29 February birthdays are wished on 28 February in other years. `years` is the
 * age they turn, for the administrator's eyes only.
 */
export async function birthdaysToday(ctx: AppContext): Promise<BirthdayPerson[]> {
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  const md = today.slice(5, 10);
  const leap = Number(today.slice(0, 4)) % 4 === 0 && (Number(today.slice(0, 4)) % 100 !== 0 || Number(today.slice(0, 4)) % 400 === 0);
  const rows = await prisma.employee.findMany({
    where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" }, dateOfBirth: { not: null } },
    select: { id: true, firstName: true, lastName: true, dateOfBirth: true, profilePictureFileId: true, designation: { select: { name: true } }, department: { select: { name: true } } },
    orderBy: { firstName: "asc" },
  });
  return rows
    .filter((e) => {
      const d = monthDay(e.dateOfBirth!);
      return d === md || (!leap && d === "02-29" && md === "02-28");
    })
    .map((e) => ({
      id: e.id,
      name: `${e.firstName} ${e.lastName ?? ""}`.trim(),
      role: [e.designation?.name, e.department?.name].filter(Boolean).join(" · ") || null,
      photoFileId: e.profilePictureFileId,
      years: Number(today.slice(0, 4)) - e.dateOfBirth!.getUTCFullYear(),
    }));
}
