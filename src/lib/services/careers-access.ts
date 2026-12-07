import "server-only";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { can, liveGrants } from "@/lib/permissions";
import { isoDateInTz } from "@/lib/dates";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";

// Careers rights per staff member (client feedback 7 Dec 2026), set by an administrator on the Careers
// page: "Upload resumes" (on for everyone unless switched off for the person) and "Download data" (the
// resume Excel sheets — on for owners and administrators, given to others by name). Owners and
// administrators always have both.

export type StaffRightRow = {
  membershipId: string; name: string; email: string; role: string; department: string | null;
  upload: boolean; download: boolean; locked: boolean;
};

const ROLE_ORDER: Record<string, number> = { OWNER: 0, ADMIN: 1, MANAGER: 2, SENIOR: 3, STAFF: 4 };

export async function careersStaffRights(ctx: AppContext): Promise<StaffRightRow[]> {
  if (!can(ctx, "careers.manage")) throw new BusinessRuleError("Only an administrator can do this.");
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  const rows = await prisma.organizationMembership.findMany({
    where: { organizationId: ctx.organization.id, status: "ACTIVE", role: { not: "CLIENT" } },
    select: {
      id: true, role: true, grantedCapabilities: true, grantExpiries: true, revokedCapabilities: true, moduleRestricted: true, allowedModules: true,
      user: { select: { name: true, email: true } },
      employee: { select: { firstName: true, lastName: true, employmentStatus: true, department: { select: { name: true } } } },
    },
  });
  return rows
    .filter((m) => m.employee?.employmentStatus !== "EXITED")
    .map((m) => {
      const member = { role: m.role, grantedCapabilities: liveGrants(m.grantedCapabilities, m.grantExpiries, today), revokedCapabilities: m.revokedCapabilities, moduleRestricted: m.moduleRestricted, allowedModules: m.allowedModules };
      const locked = m.role === "OWNER" || m.role === "ADMIN";
      return {
        membershipId: m.id,
        name: m.employee ? `${m.employee.firstName} ${m.employee.lastName ?? ""}`.trim() : m.user.name,
        email: m.user.email, role: m.role, department: m.employee?.department?.name ?? null,
        upload: can(member, "careers.upload"), download: can(member, "careers.export"), locked,
      };
    })
    .sort((a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || a.name.localeCompare(b.name));
}

/**
 * Saves the ticks for the people listed: `listed` = every membership shown in the form, `upload` and
 * `download` = those ticked. Owners / administrators are never changed. Returns how many changed.
 */
export async function saveCareersStaffRights(ctx: AppContext, v: { listed: string[]; upload: string[]; download: string[] }) {
  if (!can(ctx, "careers.manage")) throw new BusinessRuleError("Only an administrator can do this.");
  const up = new Set(v.upload);
  const down = new Set(v.download);
  const members = await prisma.organizationMembership.findMany({
    where: { organizationId: ctx.organization.id, id: { in: v.listed }, role: { notIn: ["OWNER", "ADMIN", "CLIENT"] } },
    select: { id: true, grantedCapabilities: true, revokedCapabilities: true, grantExpiries: true, user: { select: { name: true } } },
  });
  const changes: { id: string; name: string; upload: boolean; download: boolean }[] = [];
  await prisma.$transaction(async (tx) => {
    for (const m of members) {
      const upload = up.has(m.id);
      const download = down.has(m.id);
      const revoked = new Set(m.revokedCapabilities);
      const granted = new Set(m.grantedCapabilities);
      const hadUpload = !revoked.has("careers.upload");
      const hadDownload = granted.has("careers.export");
      if (hadUpload === upload && hadDownload === download) continue;
      if (upload) revoked.delete("careers.upload"); else revoked.add("careers.upload");
      if (download) granted.add("careers.export"); else granted.delete("careers.export");
      const expiries = { ...((m.grantExpiries as Record<string, string> | null) ?? {}) };
      delete expiries["careers.export"]; // a right given here does not lapse
      await tx.organizationMembership.update({ where: { id: m.id }, data: { revokedCapabilities: [...revoked], grantedCapabilities: [...granted], grantExpiries: expiries } });
      changes.push({ id: m.id, name: m.user.name, upload, download });
    }
    if (changes.length) await audit(tx, ctx, "careers.rights_changed", "organization", ctx.organization.id, { changes });
  });
  return changes.length;
}
