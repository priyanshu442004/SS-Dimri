import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate, zOptionalText, zRequiredText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { describeWeek, parseWeek, WEEK, weekProblem, type WeekDay } from "@/lib/domain/client-week";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { clientScope } from "./clients";

// The calendar kept in the client profile (25 Dec 2026): client holiday list (S.No. 229) and the fixed weekly
// timing of a dedicated client with its history (S.No. 234), e-invoice applicability (215) and LUT witnesses (224).

const visible = async (ctx: AppContext, clientId: string) => {
  const c = z.uuid().safeParse(clientId).success ? await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] }, select: { id: true, tradeName: true } }) : null;
  if (!c) throw new BusinessRuleError("Client not found.");
  return c;
};

/** Holiday list: those who manage allocations, and the team leader of this client's allocation. */
export async function mayKeepHolidays(ctx: AppContext, clientId: string) {
  if (ctx.viewOnly || ctx.role === "CLIENT") return false;
  if (can(ctx, "allocations.view_all")) return true;
  const me = ctx.employee?.id;
  return !!me && (await prisma.teamAllocation.count({ where: { clientId, status: "ACTIVE", OR: [{ teamLeaderEmployeeId: me }, { reportsToEmployeeId: me }] } })) > 0;
}

export const holidaySchema = z.object({ name: zRequiredText(120), from: zIsoDate, to: zIsoDate.optional() });

export async function addClientHolidays(ctx: AppContext, clientId: string, v: z.infer<typeof holidaySchema>) {
  const c = await visible(ctx, clientId);
  if (!(await mayKeepHolidays(ctx, clientId))) throw new BusinessRuleError("The client's team leader or an administrator keeps this list.");
  const from = dateOnly(v.from), to = v.to ? dateOnly(v.to) : from, today = todayDateOnly(ctx.organization.timezone);
  if (to < from) throw new BusinessRuleError("The last date is before the first date.");
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  if (days > 31) throw new BusinessRuleError("Add at most 31 days at a time.");
  // Pay of earlier months may be made already.
  if (from < new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))) throw new BusinessRuleError("Only dates from the 1st of this month can be added.");
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  return prisma.$transaction(async (tx) => {
    const r = await tx.clientHoliday.createMany({ data: dates.map((holidayDate) => ({ organizationId: ctx.organization.id, clientId, holidayDate, name: v.name, createdById: ctx.user.id })), skipDuplicates: true });
    await audit(tx, ctx, "client.holiday_added", "client", clientId, { name: v.name, from: v.from, to: toIsoDate(to) });
    if (!r.count) throw new BusinessRuleError(`${days === 1 ? formatDate(from) : "Every one of these dates"} is already on the list.`);
    return `${r.count === 1 ? formatDate(from) : `${r.count} days`} added to the holiday list of ${c.tradeName}.`;
  });
}

export async function removeClientHoliday(ctx: AppContext, clientId: string, id: string) {
  await visible(ctx, clientId);
  if (!(await mayKeepHolidays(ctx, clientId))) throw new BusinessRuleError("The client's team leader or an administrator keeps this list.");
  const h = await prisma.clientHoliday.findFirst({ where: { id, clientId } });
  if (!h) throw new BusinessRuleError("This date is no longer on the list.");
  const today = todayDateOnly(ctx.organization.timezone);
  if (h.holidayDate < new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))) throw new BusinessRuleError("Dates of earlier months stay on the list: attendance was counted with them.");
  await prisma.$transaction(async (tx) => {
    await tx.clientHoliday.delete({ where: { id } });
    await audit(tx, ctx, "client.holiday_removed", "client", clientId, { date: toIsoDate(h.holidayDate), name: h.name });
  });
}

/** Reads "opens0 … closes6, off0 …" of the form. */
export function weekFromForm(fd: FormData): WeekDay[] {
  const text = (k: string) => { const v = fd.get(k); return typeof v === "string" ? v.slice(0, 5) : ""; };
  return WEEK.map((_, i) => {
    const off = fd.get(`off${i}`) === "on";
    return { opens: text(`opens${i}`) || (off ? "00:00" : ""), closes: text(`closes${i}`) || (off ? "00:00" : ""), off };
  });
}

export async function saveWeeklyTiming(ctx: AppContext, clientId: string, effectiveFrom: string, days: WeekDay[]) {
  const c = await visible(ctx, clientId);
  if (!can(ctx, "clients.edit")) throw new BusinessRuleError("Only an administrator or manager can change the weekly timing.");
  const problem = weekProblem(days);
  if (problem) throw new BusinessRuleError(problem);
  const from = dateOnly(effectiveFrom), today = todayDateOnly(ctx.organization.timezone);
  if (from < new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))) throw new BusinessRuleError("The timing can start from the 1st of this month at the earliest: earlier attendance is already counted.");
  await prisma.$transaction(async (tx) => {
    const t = await tx.clientWeeklyTiming.upsert({
      where: { clientId_effectiveFrom: { clientId, effectiveFrom: from } },
      create: { organizationId: ctx.organization.id, clientId, effectiveFrom: from, days, createdById: ctx.user.id }, update: { days, createdById: ctx.user.id },
    });
    await audit(tx, ctx, "client.weekly_timing_saved", "client", clientId, { timingId: t.id, effectiveFrom, days: describeWeek(days) });
  });
  return `Weekly timing of ${c.tradeName} saved from ${formatDate(from)}.`;
}

/** A change that has not started yet can be taken back; started ones are the history. */
export async function removeWeeklyTiming(ctx: AppContext, clientId: string, id: string) {
  await visible(ctx, clientId);
  if (!can(ctx, "clients.edit")) throw new BusinessRuleError("Only an administrator or manager can change the weekly timing.");
  const t = await prisma.clientWeeklyTiming.findFirst({ where: { id, clientId } });
  if (!t) throw new BusinessRuleError("This timing is no longer there.");
  if (t.effectiveFrom <= todayDateOnly(ctx.organization.timezone)) throw new BusinessRuleError("A timing that has started stays as history. Save a new one with its own start date.");
  await prisma.$transaction(async (tx) => {
    await tx.clientWeeklyTiming.delete({ where: { id } });
    await audit(tx, ctx, "client.weekly_timing_removed", "client", clientId, { effectiveFrom: toIsoDate(t.effectiveFrom) });
  });
}

export const taxProfileSchema = z.object({
  einvoice: z.enum(["", "yes", "no"]).optional(), einvoiceFrom: zIsoDate.optional(),
  witness1: zOptionalText(120), address1: zOptionalText(300), witness2: zOptionalText(120), address2: zOptionalText(300),
});

export async function saveTaxProfile(ctx: AppContext, clientId: string, v: z.infer<typeof taxProfileSchema>) {
  await visible(ctx, clientId);
  if (!can(ctx, "clients.edit")) throw new BusinessRuleError("Only those who edit clients can change this.");
  if (v.einvoice === "yes" && !v.einvoiceFrom) throw new BusinessRuleError("Enter the date from which e-invoicing applies.");
  const lutWitnesses = [{ name: v.witness1, address: v.address1 }, { name: v.witness2, address: v.address2 }].filter((w) => w.name).map((w) => ({ name: w.name!, address: w.address ?? "" }));
  await prisma.$transaction(async (tx) => {
    await tx.client.update({ where: { id: clientId }, data: { einvoiceApplicable: v.einvoice ? v.einvoice === "yes" : null, einvoiceFrom: v.einvoice === "yes" ? dateOnly(v.einvoiceFrom!) : null, lutWitnesses } });
    await audit(tx, ctx, "client.tax_profile_saved", "client", clientId, { einvoice: v.einvoice || null, witnesses: lutWitnesses.length });
  });
}

/** Everything the "Portal logins & timings" tab shows besides the logins. */
export async function clientCalendar(ctx: AppContext, clientId: string) {
  const today = todayDateOnly(ctx.organization.timezone);
  const [timings, holidays, placed] = await Promise.all([
    prisma.clientWeeklyTiming.findMany({ where: { clientId }, orderBy: { effectiveFrom: "desc" }, take: 30 }),
    prisma.clientHoliday.findMany({ where: { clientId, holidayDate: { gte: new Date(Date.UTC(today.getUTCFullYear() - 1, today.getUTCMonth(), 1)) } }, orderBy: { holidayDate: "desc" }, take: 200 }),
    prisma.teamAllocation.count({ where: { clientId, status: "ACTIVE", resourceType: { contains: "dedicated", mode: "insensitive" } } }),
  ]);
  const by = [...new Set([...timings, ...holidays].map((x) => x.createdById).filter((x): x is string => !!x))];
  const names = new Map((by.length ? await prisma.user.findMany({ where: { id: { in: by } }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name]));
  const current = timings.find((t) => t.effectiveFrom <= today)?.id;
  return {
    dedicated: placed > 0,
    timings: timings.flatMap((t) => { const days = parseWeek(t.days); return days ? [{ id: t.id, from: t.effectiveFrom, days, text: describeWeek(days), by: names.get(t.createdById ?? "") ?? null, state: t.id === current ? "current" as const : t.effectiveFrom > today ? "future" as const : "past" as const }] : []; }),
    holidays: holidays.map((h) => ({ id: h.id, date: h.holidayDate, name: h.name, by: names.get(h.createdById ?? "") ?? null, past: h.holidayDate < today })),
  };
}

/**
 * Client-wise client holiday report (S.No. 229): dates on the clients' lists and the days approved for one person.
 * Leads see the clients in their view; everyone else the clients they may open.
 */
export async function clientHolidayReport(ctx: AppContext, from: Date, to: Date) {
  const [listed, approved] = await Promise.all([
    prisma.clientHoliday.findMany({ where: { organizationId: ctx.organization.id, holidayDate: { gte: from, lte: to }, client: clientScope(ctx) }, orderBy: [{ client: { tradeName: "asc" } }, { holidayDate: "asc" }], take: 5000, select: { id: true, clientId: true, holidayDate: true, name: true, client: { select: { tradeName: true, clientCode: true } } } }),
    prisma.attendanceRequest.findMany({
      where: { organizationId: ctx.organization.id, kind: "CLIENT_HOLIDAY", status: "APPROVED", requestDate: { gte: from, lte: to }, client: clientScope(ctx) }, orderBy: { requestDate: "asc" }, take: 5000,
      select: { id: true, requestDate: true, reason: true, proofFileId: true, clientId: true, client: { select: { tradeName: true, clientCode: true } }, employee: { select: { firstName: true, lastName: true } }, decidedBy: { select: { name: true } } },
    }),
  ]);
  return [
    ...listed.map((h) => ({ key: h.id, clientId: h.clientId, client: h.client.tradeName, code: h.client.clientCode, date: h.holidayDate, reason: h.name, who: "Everyone placed at the client", source: "Holiday list", by: null as string | null, proof: null as string | null })),
    ...approved.map((r) => ({ key: r.id, clientId: r.clientId!, client: r.client?.tradeName ?? "—", code: r.client?.clientCode ?? null, date: r.requestDate, reason: r.reason, who: [r.employee.firstName, r.employee.lastName].filter(Boolean).join(" "), source: "Approved request", by: r.decidedBy?.name ?? null, proof: r.proofFileId })),
  ].sort((a, b) => a.client.localeCompare(b.client) || a.date.getTime() - b.date.getTime());
}
