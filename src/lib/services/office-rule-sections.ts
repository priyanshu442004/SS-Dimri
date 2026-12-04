import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zRequiredText } from "@/lib/actions";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { isCustomKey, splitRuleLines } from "@/lib/domain/office-rule-text";

// Office rules an administrator adds or rewrites (client, 4 Dec 2026: "let admin add another rule or edit
// any existing rule"). Each change also moves the policy's "last changed" date, so every employee is asked
// to read and accept the rules again. The text does not change what the ERP calculates: those values are
// still set in Settings → Leave & timing policy.

const BUILT_IN_KEYS = ["attendance", "daily-updates", "reporting", "team-lead", "timings", "late", "lunch", "leaving", "overtime", "leave", "driver"] as const;

export const ruleSectionSchema = z.object({
  key: z.string().max(60).optional(),
  title: zRequiredText(200),
  points: zRequiredText(20000),
});

function assertAdmin(ctx: AppContext) {
  if (!can(ctx, "org.manage")) throw new BusinessRuleError("Only an administrator can change the office rules.");
}

/** People accept the rules again after this. */
async function touchPolicy(tx: Prisma.TransactionClient, organizationId: string) {
  await tx.attendancePolicy.upsert({ where: { organizationId }, update: { updatedAt: new Date() }, create: { organizationId } });
}

/** Saves a rewritten built-in section, a changed added section, or (no key) a new section. Returns its key. */
export async function saveRuleSection(ctx: AppContext, v: z.infer<typeof ruleSectionSchema>): Promise<string> {
  assertAdmin(ctx);
  const organizationId = ctx.organization.id;
  const points = splitRuleLines(v.points);
  if (!points.length) throw new BusinessRuleError("Write at least one rule.");
  if (points.length > 60) throw new BusinessRuleError("A section can hold up to 60 rules.");
  if (points.some((p) => p.length > 2000)) throw new BusinessRuleError("Keep each rule under 2,000 characters.");
  const title = v.title.trim().replace(/^\d+\s*[.)]\s*/, "");
  let key = v.key?.trim();
  if (key) {
    if (!isCustomKey(key) && !(BUILT_IN_KEYS as readonly string[]).includes(key)) throw new BusinessRuleError("Rule section not found.");
    if (isCustomKey(key)) {
      const row = await prisma.officeRuleSection.findUnique({ where: { organizationId_key: { organizationId, key } } });
      if (!row || row.hidden) throw new BusinessRuleError("Rule section not found.");
    }
  } else key = `custom-${randomUUID().slice(0, 8)}`;
  const isNew = !v.key;
  const position = isNew ? ((await prisma.officeRuleSection.aggregate({ where: { organizationId }, _max: { position: true } }))._max.position ?? 0) + 1 : undefined;
  const k = key;
  await prisma.$transaction(async (tx) => {
    const before = await tx.officeRuleSection.findUnique({ where: { organizationId_key: { organizationId, key: k } } });
    await tx.officeRuleSection.upsert({
      where: { organizationId_key: { organizationId, key: k } },
      update: { title, points, updatedById: ctx.user.id },
      create: { organizationId, key: k, title, points, position: position ?? 0, updatedById: ctx.user.id },
    });
    await touchPolicy(tx, organizationId);
    await audit(tx, ctx, isNew ? "office_rules.section_added" : "office_rules.section_changed", "organization", organizationId, {
      key: k, title, before: before ? { title: before.title, points: before.points } : null, rules: points.length,
    });
  });
  return k;
}

/** A rewritten built-in section goes back to the standard text (which follows Settings again). */
export async function resetRuleSection(ctx: AppContext, key: string) {
  assertAdmin(ctx);
  if (isCustomKey(key)) throw new BusinessRuleError("Only a standard section can be reset. Remove an added section instead.");
  const organizationId = ctx.organization.id;
  const row = await prisma.officeRuleSection.findUnique({ where: { organizationId_key: { organizationId, key } } });
  if (!row) return;
  await prisma.$transaction(async (tx) => {
    await tx.officeRuleSection.delete({ where: { id: row.id } });
    await touchPolicy(tx, organizationId);
    await audit(tx, ctx, "office_rules.section_reset", "organization", organizationId, { key, title: row.title, points: row.points });
  });
}

/** Removes a section an administrator added (kept hidden, so the change stays on record). */
export async function removeRuleSection(ctx: AppContext, key: string) {
  assertAdmin(ctx);
  if (!isCustomKey(key)) throw new BusinessRuleError("A standard section cannot be removed. Edit its text instead.");
  const organizationId = ctx.organization.id;
  const row = await prisma.officeRuleSection.findUnique({ where: { organizationId_key: { organizationId, key } } });
  if (!row || row.hidden) return;
  await prisma.$transaction(async (tx) => {
    await tx.officeRuleSection.update({ where: { id: row.id }, data: { hidden: true, updatedById: ctx.user.id } });
    await touchPolicy(tx, organizationId);
    await audit(tx, ctx, "office_rules.section_removed", "organization", organizationId, { key, title: row.title });
  });
}
