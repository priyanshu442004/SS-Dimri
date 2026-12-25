import "server-only";
import { prisma } from "@/lib/db";
import { isAttendanceOnly, type Role } from "@/lib/permissions";

// People who only mark attendance (caretaker, driver): no notice goes to them and none is raised about them
// (client, 25 Dec 2026). Set per person in Employees → Access & rights.

type Quiet = { employeeIds: ReadonlySet<string>; userIds: ReadonlySet<string> };
const TTL_MS = 30_000;
const cache = new Map<string, { at: number; p: Promise<Quiet> }>();

export function attendanceOnlyPeople(organizationId: string): Promise<Quiet> {
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.p;
  const p = prisma.organizationMembership
    .findMany({ where: { organizationId, status: "ACTIVE", moduleRestricted: true }, select: { userId: true, employeeId: true, role: true, moduleRestricted: true, allowedModules: true } })
    .then((rows) => {
      const quiet = rows.filter((m) => isAttendanceOnly({ role: m.role as Role, moduleRestricted: m.moduleRestricted, allowedModules: m.allowedModules }));
      return { userIds: new Set(quiet.map((m) => m.userId)), employeeIds: new Set(quiet.map((m) => m.employeeId).filter((x): x is string => !!x)) };
    });
  cache.set(organizationId, { at: Date.now(), p });
  p.catch(() => cache.delete(organizationId));
  return p;
}

/** After an administrator changes someone's module access. */
export const forgetAttendanceOnly = (organizationId: string) => void cache.delete(organizationId);
