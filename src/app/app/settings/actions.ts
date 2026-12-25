"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { parseForm, safeAction, zInt, zIsoDate, zOptionalText, zRequiredText, type ActionState } from "@/lib/actions";
import { dateOnly } from "@/lib/dates";
import { actionContext } from "@/lib/session";
import { addHoliday, holidaySchema, importHolidays, removeFixedHoliday, removeHoliday, repeatHoliday } from "@/lib/services/holidays";
import { audit } from "@/lib/services/audit";
import { hasFile, storeUpload } from "@/lib/services/files";
import { gstinSchema, intlMobileSchema, panSchema, tanSchema } from "@/lib/validation/identifiers";

const orgSchema = z.object({
  tradeName: zRequiredText(200),
  legalName: zOptionalText(200),
  address: zOptionalText(1000),
  pan: panSchema.optional(),
  gstin: gstinSchema.optional(),
  tan: tanSchema.optional(),
  contactPersonName: zOptionalText(120),
  contactMobile: intlMobileSchema.optional(), // the firm may be registered with a foreign number
  contactEmail: z.email().optional(),
  contactPhone: zOptionalText(20),
  accessMode: z.enum(["SINGLE_USER", "MULTI_USER"]),
  licensedUserLimit: zInt(1, 10000),
  declaredEmployeeCount: zInt(0, 100000).optional(),
  declaredClientCount: zInt(0, 1000000).optional(),
  defaultProbationDays: zInt(0, 365),
});

export async function saveOrganizationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(orgSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const pic = fd.get("profilePicture");
    const picId = hasFile(pic) ? (await storeUpload(ctx, pic, { area: "organizations", ownerId: ctx.organization.id, imagesOnly: true })).id : undefined;
    await prisma.$transaction(async (tx) => {
      const before = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organization.id }, select: { gstin: true } });
      await tx.organization.update({
        where: { id: ctx.organization.id },
        data: {
          ...parsed.data,
          ...(picId ? { profilePictureFileId: picId } : {}),
          // A changed GSTIN needs re-verification.
          ...(before.gstin !== (parsed.data.gstin ?? null) ? { gstVerificationStatus: "NOT_VERIFIED", gstVerifiedAt: null } : {}),
        },
      });
      await audit(tx, ctx, "organization.updated", "organization", ctx.organization.id);
    });
    revalidatePath("/app", "layout");
    return { ok: true, message: "Saved." };
  });
}

const letterheadSchema = z.object({
  letterheadName: zOptionalText(120),
  letterheadTagline: zOptionalText(160),
  letterheadAddress: zOptionalText(300),
  letterheadPhone: zOptionalText(80),
  letterheadWebsite: zOptionalText(120),
  letterheadLogo: z.string().max(600_000, "The logo is too large").regex(/^(data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+)?$/, "The logo could not be read. Choose the image again.").optional(),
});

/** Letterhead on salary slips (tracker S.No. 114): office details and logo, never a personal mobile / e-mail. */
export async function saveLetterheadAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(letterheadSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const v = parsed.data;
    await prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: ctx.organization.id },
        data: {
          letterheadName: v.letterheadName ?? null, letterheadTagline: v.letterheadTagline ?? null, letterheadAddress: v.letterheadAddress ?? null,
          letterheadPhone: v.letterheadPhone ?? null, letterheadWebsite: v.letterheadWebsite ?? null, letterheadLogo: v.letterheadLogo || null,
        },
      });
      await audit(tx, ctx, "organization.letterhead_updated", "organization", ctx.organization.id);
    });
    revalidatePath("/app/settings");
    return { ok: true, message: "Letterhead saved. Salary slips now print it." };
  });
}

const certSchema = z.object({
  certificateName: zOptionalText(200),
  certificateNumber: zOptionalText(100),
  issuedOn: zIsoDate.optional(),
  expiresOn: zIsoDate.optional(),
});

/** One certificate per organization: uploading again replaces the current one. */
export async function saveCertificateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(certSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const file = fd.get("file");
    const existing = await prisma.organizationCertificate.findUnique({ where: { organizationId: ctx.organization.id } });
    if (!hasFile(file) && !existing) return { ok: false, fieldErrors: { file: ["Choose the certificate file"] }, message: "Choose the certificate file." };
    const stored = hasFile(file) ? await storeUpload(ctx, file, { area: "organizations", ownerId: ctx.organization.id }) : null;
    const v = parsed.data;
    const data = {
      certificateName: v.certificateName,
      certificateNumber: v.certificateNumber,
      issuedOn: v.issuedOn ? dateOnly(v.issuedOn) : null,
      expiresOn: v.expiresOn ? dateOnly(v.expiresOn) : null,
      ...(stored ? { fileId: stored.id } : {}),
    };
    await prisma.$transaction(async (tx) => {
      if (existing) await tx.organizationCertificate.update({ where: { id: existing.id }, data });
      else await tx.organizationCertificate.create({ data: { ...data, organizationId: ctx.organization.id, fileId: stored!.id } });
      await audit(tx, ctx, existing ? "organization.certificate_replaced" : "organization.certificate_added", "organization", ctx.organization.id);
    });
    revalidatePath("/app/settings");
    return { ok: true, message: "Certificate saved." };
  });
}

export async function uploadLeavePolicyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, fieldErrors: { file: ["Choose a file"] }, message: "Choose a file." };
    const stored = await storeUpload(ctx, file, { area: "organizations", ownerId: ctx.organization.id });
    const effective = String(fd.get("effectiveFrom") ?? "");
    await prisma.organizationDocument.create({
      data: {
        organizationId: ctx.organization.id,
        type: "LEAVE_POLICY",
        title: String(fd.get("title") || "Leave & Timing Policy").slice(0, 200),
        fileId: stored.id,
        effectiveFrom: /^\d{4}-\d{2}-\d{2}$/.test(effective) ? dateOnly(effective) : null,
      },
    });
    revalidatePath("/app/settings");
    return { ok: true, message: "Uploaded." };
  });
}

const hhmm = z.string().regex(/^\d{2}:\d{2}$/, "HH:MM");
const toMin = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
const policySchema = z.object({
  officeName: z.string().trim().min(2, "Name the office").max(80),
  officeStart: hhmm, reportingGraceUntil: hhmm, lunchStart: hhmm, lunchEnd: hhmm, officeEnd: hhmm, leavingGraceUntil: hhmm, halfDayIfLeavingBefore: hhmm,
  markOutReminderAt: hhmm.optional(), autoAbsentAt: hhmm, morningPlanBy: hhmm,
  /** Shown in hours (8, 8.5 …), stored in minutes. */
  onsiteRequiredHours: z.coerce.number("Enter the hours").min(1, "At least 1 hour").max(16, "At most 16 hours"),
  multiClientSiteHours: z.coerce.number("Enter the hours").min(1, "At least 1 hour").max(16, "At most 16 hours").default(8.5),
  requestMarksPerMonth: zInt(0, 31),
  conveyanceRatePerKm: z.coerce.number().min(0).max(1000),
  salaryPayDay: zInt(1, 28),
  lateArrivalsPerHalfDay: zInt(1, 31), lateGracePerMonth: zInt(0, 31), veryLateAfterMinutes: zInt(15, 600),
  overtimeMinutesPerDay: zInt(60, 1440),
  paidLeavesPerMonth: z.coerce.number().min(0).max(31), plannedLeaveNoticeDays: zInt(0, 365),
  noLeaveBonusDays: z.coerce.number().min(0).max(31), unrequestedAbsenceDays: z.coerce.number().min(1).max(5),
  eodPenaltyRupees: zInt(0, 100_000), leadPenaltyRupees: zInt(0, 100_000),
  attendancePhoto: z.enum(["OFF", "OPTIONAL", "REQUIRED"]).default("OPTIONAL"),
  // Driver duty & overtime policy (3 Dec 2026).
  driverReportingTime: hhmm.default("09:30"),
  driverDutyHours: z.coerce.number("Enter the hours").min(4, "At least 4 hours").max(16, "At most 16 hours").default(10),
  driverOvertimeRate: z.coerce.number().min(0).max(10_000).default(100),
  driverOvertimeStepMinutes: z.coerce.number().pipe(z.union([z.literal(60), z.literal(30), z.literal(15), z.literal(1)])).default(30),
  // Advance policy (tracker S.No. 142): checked before a request goes for approval. Blank / 0 = no limit.
  advanceMinServiceMonths: zInt(0, 120).default(0),
  advanceMaxTimesSalary: z.union([z.literal("").transform(() => null), z.coerce.number().min(0).max(24)]).optional().transform((v) => (v === undefined || v === 0 ? null : v)),
  advanceMaxAmount: z.union([z.literal("").transform(() => null), z.coerce.number().min(0).max(100_000_000)]).optional().transform((v) => (v === undefined || v === 0 ? null : v)),
  advanceMaxInstalments: zInt(0, 120).default(0),
  advanceMaxEmiPercent: zInt(0, 100).default(0),
  advanceOneOpenOnly: z.enum(["yes", "no"]).default("yes").transform((v) => v === "yes"),
  // Attendance geofence and the plan approval reminder (client, 8 Dec 2026).
  geofenceMode: z.enum(["ENFORCE", "FLAG", "OFF"]).default("ENFORCE"),
  geofenceRadiusM: zInt(25, 5000).default(200),
  geofenceUnknown: z.enum(["ALLOW", "BLOCK"]).default("ALLOW"),
  planApprovalRemindAt: hhmm.default("11:00"),
  planCheckAt: hhmm.default("10:00"),
  progressCheckAt: hhmm.default("14:00"),
  // Escalation one level up (client, 25 Dec 2026, S.No. 230, 231, 233): office minutes to act.
  requestEscalateMinutes: zInt(15, 2700).default(240),
  eodEscalateMinutes: zInt(15, 2700).default(120),
})
  // The times must follow each other through the day, or every rule built on them misbehaves.
  .refine((v) => toMin(v.officeStart) < toMin(v.reportingGraceUntil) && toMin(v.reportingGraceUntil) < toMin(v.autoAbsentAt), { message: "Office start, grace and the absent time must be in that order", path: ["autoAbsentAt"] })
  .refine((v) => toMin(v.planCheckAt) <= toMin(v.morningPlanBy), { message: "The first check comes before the plan is late", path: ["planCheckAt"] })
  .refine((v) => toMin(v.progressCheckAt) >= toMin(v.lunchEnd) && toMin(v.progressCheckAt) < toMin(v.officeEnd), { message: "The second check comes after lunch and before the office closes", path: ["progressCheckAt"] })
  .refine((v) => toMin(v.lunchStart) < toMin(v.lunchEnd), { message: "Lunch must end after it starts", path: ["lunchEnd"] })
  .refine((v) => toMin(v.halfDayIfLeavingBefore) <= toMin(v.officeEnd) && toMin(v.officeEnd) <= toMin(v.leavingGraceUntil), { message: "Half-day time, office end and overtime start must be in that order", path: ["leavingGraceUntil"] });

export async function savePolicyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(policySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const { onsiteRequiredHours, multiClientSiteHours, driverDutyHours, ...rest } = parsed.data;
    const data = { ...rest, onsiteRequiredMinutes: Math.round(onsiteRequiredHours * 60), multiClientSiteMinutes: Math.round(multiClientSiteHours * 60), driverDutyMinutes: Math.round(driverDutyHours * 60) };
    await prisma.$transaction(async (tx) => {
      await tx.attendancePolicy.upsert({
        where: { organizationId: ctx.organization.id },
        update: { ...data, overtimeMode: "ACTUAL_MINUTES", policyConfirmed: true },
        create: { ...data, overtimeMode: "ACTUAL_MINUTES", policyConfirmed: true, organizationId: ctx.organization.id },
      });
      await audit(tx, ctx, "attendance_policy.updated", "organization", ctx.organization.id);
    });
    revalidatePath("/app/settings");
    return { ok: true, message: "Policy saved. Staff are asked to read and accept the updated rules." };
  });
}

const showHolidays = () => { for (const path of ["/app/settings", "/app/attendance", "/app/rules"]) revalidatePath(path); };

/** One holiday typed in: that date only, or every year. */
export async function addHolidayAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(holidaySchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const message = await addHoliday(ctx, parsed.data);
    showHolidays();
    return { ok: true, message };
  });
}

/** Upload the holiday calendar: it replaces the years in the file, from the chosen date on. */
export async function uploadHolidaysAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(z.object({ effectiveFrom: zIsoDate }), fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const file = fd.get("file");
    if (!hasFile(file)) return { ok: false, fieldErrors: { file: ["Choose the holiday list file"] }, message: "Choose the holiday list (Excel or CSV)." };
    const r = await importHolidays(ctx, file, parsed.data.effectiveFrom);
    showHolidays();
    return {
      ok: true,
      message: `Holiday calendar updated for ${r.years.join(", ")}: ${r.added} holiday${r.added === 1 ? "" : "s"}${r.replaced ? ` (replacing ${r.replaced} from the old list)` : ""}.`
        + (r.kept ? ` ${r.kept} fixed yearly holiday date${r.kept === 1 ? "" : "s"} not in the file kept.` : "")
        + (r.working ? ` ${r.working} marked as working day${r.working === 1 ? "" : "s"}, not a holiday.` : "")
        + (r.before ? ` ${r.before} earlier date${r.before === 1 ? " was" : "s were"} left as before.` : "")
        + (r.sundays ? ` ${r.sundays} falling on a Sunday ${r.sundays === 1 ? "was" : "were"} not added (Sundays are always off).` : ""),
    };
  });
}

const holidayChange = (change: (ctx: Awaited<ReturnType<typeof actionContext>>) => Promise<string>) =>
  safeAction(async () => {
    const message = await change(await actionContext("org.manage"));
    showHolidays();
    return { ok: true, message };
  });

export async function removeHolidayAction(id: string): Promise<ActionState> {
  return holidayChange((ctx) => removeHoliday(ctx, id));
}
export async function repeatHolidayAction(id: string): Promise<ActionState> {
  return holidayChange((ctx) => repeatHoliday(ctx, id));
}
export async function removeFixedHolidayAction(id: string): Promise<ActionState> {
  return holidayChange((ctx) => removeFixedHoliday(ctx, id));
}

const listItemSchema = z.object({ name: zRequiredText(120), seniorityLevel: z.enum(["JUNIOR", "MID_LEVEL", "SENIOR"]).optional() });

/** Adds a designation or work type. Names are unique per organization. */
export async function addListItemAction(kind: "designation" | "work_type", _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(listItemSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const organizationId = ctx.organization.id;
    const name = parsed.data.name.trim();
    const exists = kind === "designation"
      ? await prisma.designation.findFirst({ where: { organizationId, name: { equals: name, mode: "insensitive" } }, select: { id: true } })
      : await prisma.workType.findFirst({ where: { organizationId, name: { equals: name, mode: "insensitive" } }, select: { id: true } });
    if (exists) return { ok: false, fieldErrors: { name: ["This name already exists"] } };
    await prisma.$transaction(async (tx) => {
      const row = kind === "designation"
        ? await tx.designation.create({ data: { organizationId, name, seniorityLevel: parsed.data.seniorityLevel, sortOrder: await tx.designation.count({ where: { organizationId } }) } })
        : await tx.workType.create({ data: { organizationId, name, sortOrder: await tx.workType.count({ where: { organizationId } }) } });
      await audit(tx, ctx, `${kind}.created`, kind, row.id, { name });
    });
    revalidatePath("/app/settings");
    return { ok: true, message: "Added." };
  });
}

/** Deactivating keeps history intact: existing records keep their value, new forms stop offering it. */
export async function toggleListItemAction(kind: "designation" | "work_type", id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    const where = { id, organizationId: ctx.organization.id };
    const row = kind === "designation"
      ? await prisma.designation.findFirst({ where, select: { id: true, isActive: true } })
      : await prisma.workType.findFirst({ where, select: { id: true, isActive: true } });
    if (!row) return { ok: false, message: "Not found." };
    await prisma.$transaction(async (tx) => {
      if (kind === "designation") await tx.designation.update({ where: { id: row.id }, data: { isActive: !row.isActive } });
      else await tx.workType.update({ where: { id: row.id }, data: { isActive: !row.isActive } });
      await audit(tx, ctx, `${kind}.${row.isActive ? "deactivated" : "activated"}`, kind, row.id);
    });
    revalidatePath("/app/settings");
  });
}

const preferencesSchema = z.object({
  timesheetPenaltyRupees: z.coerce.number().int().min(0).max(100000).default(100), pendingDaysBasis: z.enum(["CALENDAR", "BUSINESS"]), approvalGraceDays: zInt(0, 90) });

export async function savePreferencesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(preferencesSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("org.manage");
    await prisma.$transaction(async (tx) => {
      await tx.organization.update({ where: { id: ctx.organization.id }, data: { timesheetPenaltyRupees: parsed.data.timesheetPenaltyRupees, pendingDaysBasis: parsed.data.pendingDaysBasis, approvalGraceDays: parsed.data.approvalGraceDays } });
      await audit(tx, ctx, "organization.preferences_updated", "organization", ctx.organization.id, parsed.data);
    });
    revalidatePath("/app", "layout");
    return { ok: true, message: "Preferences saved." };
  });
}
