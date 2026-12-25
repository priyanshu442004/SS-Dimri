// Writes the compliance master with its rules (domain/compliance-catalogue.ts) into compliance_items.
// Idempotent: a row is found by its code, else (first run) by the "Department|Name" of the earlier master
// row it replaces, else created. Rows are never deleted, so every client keeps the compliances chosen for it.
// Used by prisma/seed.ts and scripts/sync-compliance-rules.ts.

// Relative imports: also run by tsx from prisma/seed.ts and scripts/.
import { Prisma, type PrismaClient } from "../generated/prisma/client";
import { COMPLIANCE_CATALOGUE } from "./domain/compliance-catalogue";

export async function syncComplianceCatalogue(prisma: PrismaClient) {
  const existing = await prisma.complianceItem.findMany({ where: { organizationId: null }, select: { id: true, code: true, department: true, name: true, sortOrder: true } });
  const byCode = new Map(existing.filter((e) => e.code).map((e) => [e.code!, e]));
  const byName = new Map(existing.filter((e) => !e.code).map((e) => [`${e.department}|${e.name}`, e]));
  let created = 0;
  let updated = 0;
  for (const [i, c] of COMPLIANCE_CATALOGUE.entries()) {
    const data = {
      code: c.code, department: c.department, name: c.name, form: c.form, frequency: c.frequency, dueDateRule: c.dueDateRule, applicableTo: c.applicableTo,
      workflowCode: c.workflow, schedule: c.schedule ? (c.schedule as Prisma.InputJsonValue) : Prisma.DbNull, taskLeadDays: c.leadDays, fallbackHint: c.fallback,
      isOptional: !!c.optional, isFirmOnly: !!c.firmOnly, isActive: true, sortOrder: i + 1,
      internalDueDays: c.internalDays ?? 2,
      ...(c.remarks !== undefined ? { remarks: c.remarks } : {}),
    };
    const row = byCode.get(c.code) ?? (c.was ? byName.get(c.was) : undefined);
    if (row) {
      await prisma.complianceItem.update({ where: { id: row.id }, data });
      if (c.was) byName.delete(c.was);
      updated++;
    } else {
      await prisma.complianceItem.create({ data });
      created++;
    }
  }
  // Earlier master rows the catalogue does not mention stay as they are, after the catalogue's.
  const leftover = [...byName.values()];
  for (const [i, e] of leftover.entries()) await prisma.complianceItem.update({ where: { id: e.id }, data: { sortOrder: COMPLIANCE_CATALOGUE.length + i + 1 } });
  // Tax audits not started yet follow the client's eight steps; the ones under way or closed keep theirs (S.No. 219).
  const audits = await prisma.task.updateMany({ where: { workflowCode: "WF_AUDIT", stageNo: 0, status: { notIn: ["COMPLETED", "CANCELLED"] }, complianceEntry: { item: { code: "TAR" } } }, data: { workflowCode: "WF_TAXAUDIT" } });
  return { created, updated, untouched: leftover.length, audits: audits.count };
}
