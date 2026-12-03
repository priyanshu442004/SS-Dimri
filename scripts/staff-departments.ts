// Staff departments (client, 3 Dec 2026): creates the six departments of the employee record and moves every
// current employee into one of them.
//   Backend Team · Multi-Client Visit Team · Outsourcing – Full Time · Driver · Office boy · Audit department
// The old departments stay as work areas of the services (GST, TDS, Audit …) and no longer show on employees.
// Who goes where: someone in the old "Audit" department → Audit department; anyone else by their team
// (Backend → Backend Team, Outsourcing → Outsourcing – Full Time, Multi-client → Multi-Client Visit Team,
// Driver → Driver). Name a person to override: "Amit Paswan=Office boy" "Deepak Kumar=Driver".
// Choosing Driver also puts the person in the Driver team (10 h duty, overtime per hour).
// Usage: npx tsx scripts/staff-departments.ts <organization id> ["First Last=Department" …] [--apply]
// Without --apply it only prints what it would do.
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";
import { departmentForTeam, STAFF_DEPARTMENTS, teamOfDepartment } from "../src/lib/domain/staff-departments";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });

async function main() {
  const apply = process.argv.includes("--apply");
  const args = process.argv.slice(2).filter((a) => a !== "--apply");
  const orgId = args[0];
  if (!orgId) throw new Error("Usage: <organization id> [\"Name=Department\" …] [--apply]");
  const overrides = new Map<string, string>();
  for (const a of args.slice(1)) {
    const [who, dept] = a.split("=").map((x) => x.trim());
    if (!who || !dept) throw new Error(`Bad override "${a}": use "First Last=Department"`);
    if (!STAFF_DEPARTMENTS.some((d) => d.name.toLowerCase() === dept.toLowerCase())) throw new Error(`Unknown department "${dept}"`);
    overrides.set(who.toLowerCase(), STAFF_DEPARTMENTS.find((d) => d.name.toLowerCase() === dept.toLowerCase())!.name);
  }

  // 1. The six departments.
  const ids = new Map<string, string>();
  for (const d of STAFF_DEPARTMENTS) {
    const existing = await prisma.department.findFirst({ where: { organizationId: orgId, name: d.name } });
    if (existing) {
      if (apply && !existing.forStaff) await prisma.department.update({ where: { id: existing.id }, data: { forStaff: true, isActive: true } });
      ids.set(d.name, existing.id);
    } else if (apply) {
      ids.set(d.name, (await prisma.department.create({ data: { organizationId: orgId, code: d.code, name: d.name, forStaff: true } })).id);
    } else ids.set(d.name, `(new) ${d.name}`);
    console.log(`${existing ? "exists " : apply ? "created" : "create "} ${d.name}`);
  }

  // 2. Every current employee into one of them (the owner and logins without a staff role are left out).
  const employees = await prisma.employee.findMany({
    where: { organizationId: orgId, employmentStatus: { not: "EXITED" }, membership: { role: { notIn: ["OWNER", "CLIENT"] } } },
    select: { id: true, firstName: true, lastName: true, attendanceProfile: true, department: { select: { name: true, forStaff: true } } },
    orderBy: { firstName: "asc" },
  });
  const used = new Set<string>();
  for (const e of employees) {
    const name = `${e.firstName} ${e.lastName ?? ""}`.trim();
    if (name.toLowerCase() === "demo account") continue;
    const forced = overrides.get(name.toLowerCase());
    if (forced) used.add(name.toLowerCase());
    const target = forced
      ?? (e.department?.forStaff ? e.department.name : e.department?.name.toLowerCase() === "audit" ? "Audit department" : departmentForTeam(e.attendanceProfile));
    const team = teamOfDepartment(target);
    const teamChange = team && team !== e.attendanceProfile ? team : null;
    console.log(`${name.padEnd(22)} ${(e.department?.name ?? "—").padEnd(22)} → ${target}${teamChange ? `  (team ${e.attendanceProfile} → ${teamChange})` : ""}`);
    if (apply) {
      await prisma.employee.update({ where: { id: e.id }, data: { departmentId: ids.get(target)!, ...(teamChange ? { attendanceProfile: teamChange } : {}) } });
    }
  }
  for (const k of overrides.keys()) if (!used.has(k)) console.warn(`! No current employee named "${k}"`);
  console.log(apply ? "Done." : "Dry run: nothing written. Add --apply to save.");
}

main().finally(() => prisma.$disconnect());
