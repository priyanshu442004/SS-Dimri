import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { readTableFile, TableFileError } from "@/lib/table-file";
import { parseHolidayRows } from "@/lib/domain/holiday-import";
import { FIXED_YEARS_AHEAD, fixedOccurrences, isSunday, NATIONAL_HOLIDAYS } from "@/lib/domain/fixed-holidays";
import { BusinessRuleError, zCheckbox, zIsoDate } from "@/lib/actions";
import { dateOnly, formatDate, isoDateInTz, toIsoDate } from "@/lib/dates";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";

// The firm's holiday calendar. One table (`holidays`) is read by attendance, leave, payroll, plans, compliance dates
// and every dashboard. It is filled from two sides: the calendar an administrator uploads (Excel / CSV) or types in,
// and the yearly fixed holidays, which carry forward to every coming year on their own.

type Db = Prisma.TransactionClient;

/** Fills the coming years from the yearly fixed holidays, from `fromIso` on. A date already in the calendar is left as it is. */
export async function fillFixedHolidays(db: Db, organizationId: string, fromIso: string): Promise<number> {
  const rules = await db.fixedHoliday.findMany({ where: { organizationId } });
  if (!rules.length) return 0;
  const data = fixedOccurrences(rules, fromIso).map((o) => ({ organizationId, holidayDate: dateOnly(o.date), name: o.name, fixedHolidayId: o.fixedHolidayId }));
  return data.length ? (await db.holiday.createMany({ data, skipDuplicates: true })).count : 0;
}

/** National holidays for a new firm. */
export async function createNationalHolidays(db: Db, organizationId: string, todayIso: string) {
  await db.fixedHoliday.createMany({ data: NATIONAL_HOLIDAYS.map((h) => ({ ...h, organizationId })), skipDuplicates: true });
  await fillFixedHolidays(db, organizationId, todayIso);
}

const filledOn = new Map<string, string>();
/** From the scheduled call: once a day per firm, so a new year is there long before it starts. */
export async function sweepFixedHolidays(organizationId: string, tz: string): Promise<void> {
  const today = isoDateInTz(new Date(), tz);
  if (filledOn.get(organizationId) === today) return;
  await fillFixedHolidays(prisma, organizationId, today);
  filledOn.set(organizationId, today);
}

export const holidaySchema = z.object({
  holidayDate: zIsoDate,
  name: z.string({ error: "Name the holiday" }).trim().min(2, "Name the holiday").max(120),
  everyYear: zCheckbox.optional(),
});

const ruleOn = (db: Db, organizationId: string, day: Date) =>
  db.fixedHoliday.findUnique({ where: { organizationId_month_day: { organizationId, month: day.getUTCMonth() + 1, day: day.getUTCDate() } } });

/** One holiday typed in, for that date only or for the same date every year. Returns the message to show. */
export async function addHoliday(ctx: AppContext, v: z.infer<typeof holidaySchema>): Promise<string> {
  const organizationId = ctx.organization.id;
  if (v.everyYear) return addFixedHoliday(ctx, v.holidayDate, v.name);
  const day = dateOnly(v.holidayDate);
  if (isSunday(v.holidayDate)) throw new BusinessRuleError("Sundays are always off; add only office holidays on other days.");
  const existing = await prisma.holiday.findUnique({ where: { organizationId_holidayDate: { organizationId, holidayDate: day } } });
  if (existing) throw new BusinessRuleError(`${formatDate(day)} is already a holiday (${existing.name}).`);
  await prisma.$transaction(async (tx) => {
    const h = await tx.holiday.create({ data: { organizationId, holidayDate: day, name: v.name } });
    const rule = await ruleOn(tx, organizationId, day);
    if (rule) await tx.fixedHoliday.update({ where: { id: rule.id }, data: { skippedYears: rule.skippedYears.filter((y) => y !== day.getUTCFullYear()) } });
    await audit(tx, ctx, "holiday.added", "holiday", h.id);
  });
  return `${v.name} added.`;
}

async function addFixedHoliday(ctx: AppContext, iso: string, name: string): Promise<string> {
  const organizationId = ctx.organization.id;
  const day = dateOnly(iso);
  const existing = await ruleOn(prisma, organizationId, day);
  if (existing) throw new BusinessRuleError(`That date is already a yearly holiday (${existing.name}).`);
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  await prisma.$transaction(async (tx) => {
    const rule = await tx.fixedHoliday.create({ data: { organizationId, month: day.getUTCMonth() + 1, day: day.getUTCDate(), name } });
    // Not before today: past attendance and salary stay as they were worked out.
    await fillFixedHolidays(tx, organizationId, today);
    await audit(tx, ctx, "holiday.fixed_added", "fixed_holiday", rule.id, { month: rule.month, day: rule.day, name });
  });
  return `${name} is now a holiday every year on this date.`;
}

/** Makes a holiday of the calendar repeat on its date every year. */
export async function repeatHoliday(ctx: AppContext, id: string): Promise<string> {
  const h = await prisma.holiday.findFirst({ where: { id, organizationId: ctx.organization.id } });
  if (!h) throw new BusinessRuleError("Holiday not found.");
  return addFixedHoliday(ctx, toIsoDate(h.holidayDate), h.name);
}

/** Takes one date out of the calendar. On a yearly holiday the office works that year only; the other years stay. */
export async function removeHoliday(ctx: AppContext, id: string): Promise<string> {
  const organizationId = ctx.organization.id;
  const h = await prisma.holiday.findFirst({ where: { id, organizationId } });
  if (!h) throw new BusinessRuleError("Holiday not found.");
  const year = h.holidayDate.getUTCFullYear();
  const yearly = await prisma.$transaction(async (tx) => {
    const rule = await ruleOn(tx, organizationId, h.holidayDate);
    if (rule && !rule.skippedYears.includes(year)) await tx.fixedHoliday.update({ where: { id: rule.id }, data: { skippedYears: { push: year } } });
    await tx.holiday.delete({ where: { id } });
    await audit(tx, ctx, "holiday.removed", "holiday", id, { date: toIsoDate(h.holidayDate), name: h.name });
    return !!rule;
  });
  return yearly ? `${h.name} removed for ${year} only; it stays a holiday in the other years.` : `${h.name} removed.`;
}

/** Stops a yearly holiday. The coming dates it filled in go; dates in the uploaded calendar and past dates stay. */
export async function removeFixedHoliday(ctx: AppContext, id: string): Promise<string> {
  const organizationId = ctx.organization.id;
  const rule = await prisma.fixedHoliday.findFirst({ where: { id, organizationId } });
  if (!rule) throw new BusinessRuleError("Yearly holiday not found.");
  const today = dateOnly(isoDateInTz(new Date(), ctx.organization.timezone));
  await prisma.$transaction(async (tx) => {
    await tx.holiday.deleteMany({ where: { organizationId, fixedHolidayId: id, holidayDate: { gt: today } } });
    await tx.fixedHoliday.delete({ where: { id } });
    await audit(tx, ctx, "holiday.fixed_removed", "fixed_holiday", id, { name: rule.name });
  });
  return `${rule.name} no longer repeats every year. Dates in your uploaded calendar stay.`;
}

/**
 * Upload of the year's holiday calendar (Excel / CSV). It replaces the holidays of the years in the file, from
 * `effectiveFrom` on; other years and earlier dates stay, so past attendance and salary keep the calendar they were
 * worked out with. Yearly fixed holidays missing from the file are put back, unless the file marks that day "Working".
 */
export async function importHolidays(ctx: AppContext, file: File, effectiveFrom: string) {
  const organizationId = ctx.organization.id;
  let rows;
  try {
    rows = await readTableFile(file, { preferSheet: /erp ?import/i, what: "holiday" });
  } catch (e) {
    if (e instanceof TableFileError) throw new BusinessRuleError(e.message);
    throw e;
  }
  const parsed = parseHolidayRows(rows);
  if (parsed.errors.length) {
    const shown = parsed.errors.slice(0, 5).map((e) => `Row ${e.row}: ${e.message}`).join(" ");
    throw new BusinessRuleError(`Nothing was changed. ${shown}${parsed.errors.length > 5 ? ` …and ${parsed.errors.length - 5} more.` : ""}`);
  }
  const all = [...parsed.holidays, ...parsed.sundays, ...parsed.working];
  const years = [...new Set(all.map((h) => Number(h.date.slice(0, 4))))].sort();
  const apply = parsed.holidays.filter((h) => h.date >= effectiveFrom);
  const before = parsed.holidays.length - apply.length;
  const working = parsed.working.filter((h) => h.date >= effectiveFrom);
  if (!all.some((h) => h.date >= effectiveFrom)) throw new BusinessRuleError(`Nothing was changed. Every date in the file is before ${formatDate(dateOnly(effectiveFrom))}. Choose an earlier “applies from” date.`);
  const result = await prisma.$transaction(async (tx) => {
    let removed = 0;
    for (const y of years) {
      const from = effectiveFrom > `${y}-01-01` ? effectiveFrom : `${y}-01-01`;
      if (from > `${y}-12-31`) continue;
      removed += (await tx.holiday.deleteMany({ where: { organizationId, holidayDate: { gte: dateOnly(from), lte: dateOnly(`${y}-12-31`) } } })).count;
    }
    await tx.holiday.createMany({ data: apply.map((h) => ({ organizationId, holidayDate: dateOnly(h.date), name: h.name })) });
    for (const w of working) {
      const rule = await ruleOn(tx, organizationId, dateOnly(w.date));
      const year = Number(w.date.slice(0, 4));
      if (rule && !rule.skippedYears.includes(year)) await tx.fixedHoliday.update({ where: { id: rule.id }, data: { skippedYears: { push: year } } });
    }
    const kept = await fillFixedHolidays(tx, organizationId, effectiveFrom);
    await audit(tx, ctx, "holiday.list_uploaded", "organization", organizationId, { effectiveFrom, years, added: apply.length, replaced: removed, fixedKept: kept, fileName: file.name.slice(0, 120) });
    return { removed, kept };
  }, { timeout: 30_000 });
  return { years, added: apply.length, replaced: result.removed, kept: result.kept, before, working: working.length, sundays: parsed.sundays.filter((h) => h.date >= effectiveFrom).length };
}

/** The calendar as shown to everyone: this year and the coming ones, and the yearly holidays. */
export async function holidayCalendar(organizationId: string, todayIso: string) {
  const year = Number(todayIso.slice(0, 4));
  const [holidays, fixed] = await Promise.all([
    prisma.holiday.findMany({
      where: { organizationId, holidayDate: { gte: new Date(Date.UTC(year, 0, 1)), lte: new Date(Date.UTC(year + FIXED_YEARS_AHEAD, 11, 31)) } },
      orderBy: { holidayDate: "asc" }, select: { id: true, name: true, holidayDate: true, fixedHolidayId: true },
    }),
    prisma.fixedHoliday.findMany({ where: { organizationId }, orderBy: [{ month: "asc" }, { day: "asc" }] }),
  ]);
  const byYear = new Map<number, typeof holidays>();
  for (const h of holidays) byYear.set(h.holidayDate.getUTCFullYear(), [...(byYear.get(h.holidayDate.getUTCFullYear()) ?? []), h]);
  return { year, byYear, fixed };
}
