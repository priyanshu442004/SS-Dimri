import "server-only";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { can, liveGrants, type Role } from "@/lib/permissions";
import { isoDateInTz } from "@/lib/dates";
import { employeeScope } from "@/lib/hierarchy";
import type { Prisma } from "@/generated/prisma/client";
import { clientScope } from "./clients";
import type { AppContext } from "@/lib/session";
import { RESTRICTABLE_ROLES, type ScopeKind } from "@/lib/domain/access-restrictions";
import { audit } from "./audit";

// Client & team access (client feedback 7 Dec 2026): an administrator unticks staff members and clients
// that everyone of a role, of a team, or one person must not see. Applied on every request in
// session.ts (ctx.hiddenEmployeeIds / ctx.hiddenClientIds) and from there in clientScope, inLine,
// employeeScope, allocationScope and the pickers.

export const ROLE_LABELS: Record<(typeof RESTRICTABLE_ROLES)[number], string> = { MANAGER: "Team Leaders / Managers", SENIOR: "Seniors", STAFF: "Staff" };

const mustManage = (ctx: AppContext) => { if (!can(ctx, "access.manage")) throw new BusinessRuleError("Only an administrator can do this."); };

export type Scope = { kind: ScopeKind; key: string; label: string; detail: string; hiddenEmployees: number; hiddenClients: number };

/** Everything the admin page lists: roles, teams (staff departments) and people, with what each has hidden. */
export async function accessScopes(ctx: AppContext) {
  mustManage(ctx);
  const org = ctx.organization.id;
  const [rules, departments, members] = await Promise.all([
    prisma.accessRestriction.findMany({ where: { organizationId: org } }),
    prisma.department.findMany({ where: { organizationId: org, forStaff: true }, orderBy: [{ code: "asc" }, { name: "asc" }], select: { id: true, name: true, _count: { select: { employees: { where: { employmentStatus: { not: "EXITED" } } } } } } }),
    prisma.organizationMembership.findMany({
      where: { organizationId: org, status: "ACTIVE", role: { in: [...RESTRICTABLE_ROLES] } },
      select: { id: true, role: true, user: { select: { name: true } }, employee: { select: { firstName: true, lastName: true, employmentStatus: true, department: { select: { name: true } } } } },
    }),
  ]);
  const rule = (kind: string, key: string) => rules.find((r) => r.scopeKind === kind && r.scopeKey === key);
  const counts = (kind: string, key: string) => { const r = rule(kind, key); return { hiddenEmployees: r?.hiddenEmployeeIds.length ?? 0, hiddenClients: r?.hiddenClientIds.length ?? 0 }; };
  const byRole = (role: string) => members.filter((m) => m.role === role).length;
  const roles: Scope[] = RESTRICTABLE_ROLES.map((r) => ({ kind: "ROLE", key: r, label: ROLE_LABELS[r], detail: `${byRole(r)} people`, ...counts("ROLE", r) }));
  const teams: Scope[] = departments.map((d) => ({ kind: "DEPARTMENT", key: d.id, label: d.name, detail: `${d._count.employees} people`, ...counts("DEPARTMENT", d.id) }));
  const people: Scope[] = members
    .filter((m) => m.employee?.employmentStatus !== "EXITED")
    .map((m) => ({
      kind: "MEMBER" as const, key: m.id,
      label: m.employee ? `${m.employee.firstName} ${m.employee.lastName ?? ""}`.trim() : m.user.name,
      detail: [ROLE_LABELS[m.role as keyof typeof ROLE_LABELS]?.replace(/s$/, "").replace("Team Leaders / Managers", "Team Leader / Manager"), m.employee?.department?.name].filter(Boolean).join(" · "),
      ...counts("MEMBER", m.id),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { roles, teams, people };
}

/**
 * What one person sees by their role and line, before any access rule (8 Dec 2026). The employee page lists
 * every client and staff member of the firm and marks these "in their line"; one ticked outside it is given
 * to them by name (shown_*_ids). Null when the person is not found.
 */
async function reachOf(ctx: AppContext, membershipId: string): Promise<{ employees: Prisma.EmployeeWhereInput; clients: Prisma.ClientWhereInput } | null> {
  const m = await prisma.organizationMembership.findFirst({
    where: { id: membershipId, organizationId: ctx.organization.id },
    select: { role: true, userId: true, grantedCapabilities: true, grantExpiries: true, revokedCapabilities: true, moduleRestricted: true, allowedModules: true, user: { select: { name: true, email: true } }, employee: { select: { id: true, firstName: true, lastName: true, approvalStatus: true, onboardingSubmittedAt: true } } },
  });
  if (!m) return null;
  const as = {
    ...ctx,
    user: { id: m.userId, name: m.user.name, email: m.user.email, username: null },
    role: m.role as Role,
    grantedCapabilities: liveGrants(m.grantedCapabilities, m.grantExpiries, isoDateInTz(new Date(), ctx.organization.timezone)),
    revokedCapabilities: m.revokedCapabilities,
    moduleRestricted: m.moduleRestricted,
    allowedModules: m.allowedModules,
    membershipId,
    employee: m.employee,
    hiddenEmployeeIds: [],
    hiddenClientIds: [],
    grantedEmployeeIds: [],
    grantedClientIds: [],
  } as AppContext;
  return { employees: employeeScope(as), clients: clientScope(as) };
}

/** The staff members and clients the form lists, and what this scope hides now. */
export async function accessRule(ctx: AppContext, kind: ScopeKind, key: string) {
  mustManage(ctx);
  const org = ctx.organization.id;
  // Every client and staff member of the firm is listed (client, 8 Dec 2026); for one person, the ones
  // in their own line are marked.
  const reach = kind === "MEMBER" ? await reachOf(ctx, key) : null;
  const empWhere: Prisma.EmployeeWhereInput = { organizationId: org, employmentStatus: { not: "EXITED" }, approvalStatus: { not: "REJECTED" } };
  const clientWhere: Prisma.ClientWhereInput = { organizationId: org, status: { in: ["ACTIVE", "ON_HOLD", "PENDING_APPROVAL"] } };
  const [rule, employees, clients, lineEmployees, lineClients] = await Promise.all([
    prisma.accessRestriction.findUnique({ where: { organizationId_scopeKind_scopeKey: { organizationId: org, scopeKind: kind, scopeKey: key } } }),
    prisma.employee.findMany({
      where: empWhere,
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      select: { id: true, firstName: true, lastName: true, department: { select: { name: true } }, designation: { select: { name: true } } },
    }),
    prisma.client.findMany({
      where: clientWhere,
      orderBy: { tradeName: "asc" },
      select: { id: true, tradeName: true, clientCode: true, status: true },
    }),
    reach ? prisma.employee.findMany({ where: { AND: [empWhere, reach.employees] }, select: { id: true } }) : null,
    reach ? prisma.client.findMany({ where: { AND: [clientWhere, reach.clients] }, select: { id: true } }) : null,
  ]);
  const inLineE = lineEmployees ? new Set(lineEmployees.map((x) => x.id)) : null;
  const inLineC = lineClients ? new Set(lineClients.map((x) => x.id)) : null;
  return {
    hiddenEmployeeIds: rule?.hiddenEmployeeIds ?? [],
    hiddenClientIds: rule?.hiddenClientIds ?? [],
    // A rule from before 8 Dec that hides something counts as a manual selection.
    manualEmployees: !!rule && (rule.manualEmployees || rule.hiddenEmployeeIds.length > 0),
    manualClients: !!rule && (rule.manualClients || rule.hiddenClientIds.length > 0),
    updatedAt: rule?.updatedAt ?? null,
    /** For one person: how many of each list are in their own line (null for a role / team rule). */
    lineCounts: inLineE && inLineC ? { employees: inLineE.size, clients: inLineC.size } : null,
    employees: employees.map((e) => ({ id: e.id, label: `${e.firstName} ${e.lastName ?? ""}`.trim(), hint: [e.designation?.name, e.department?.name].filter(Boolean).join(" · "), group: e.department?.name ?? "No team", inLine: inLineE ? inLineE.has(e.id) : undefined })),
    clients: clients.map((c) => ({ id: c.id, label: c.tradeName, hint: [c.clientCode, c.status === "ON_HOLD" ? "On hold" : c.status === "PENDING_APPROVAL" ? "Pending approval" : null].filter(Boolean).join(" · "), group: "", inLine: inLineC ? inLineC.has(c.id) : undefined })),
  };
}

/** Does the scope exist in this firm (a role, one of its staff teams, or one of its staff logins)? */
async function scopeExists(org: string, kind: ScopeKind, key: string) {
  if (kind === "ROLE") return (RESTRICTABLE_ROLES as readonly string[]).includes(key);
  if (kind === "DEPARTMENT") return !!(await prisma.department.findFirst({ where: { id: key, organizationId: org, forStaff: true }, select: { id: true } }));
  return !!(await prisma.organizationMembership.findFirst({ where: { id: key, organizationId: org, role: { in: [...RESTRICTABLE_ROLES] } }, select: { id: true } }));
}

export type AccessChoice = { showEmployees: string[]; showClients: string[]; manualEmployees: boolean; manualClients: boolean };

/**
 * Saves a scope's rule. "Select All" hides nothing from that list; "Select Manually" hides every staff
 * member / client of the firm that is not ticked (also ones not listed), and keeps hiding ones added later
 * (hideFromManualRules).
 */
export async function saveAccessRule(ctx: AppContext, kind: ScopeKind, key: string, v: AccessChoice) {
  mustManage(ctx);
  const org = ctx.organization.id;
  if (!(await scopeExists(org, kind, key))) throw new BusinessRuleError("Choose a role, team or person first.");
  const showE = new Set(v.showEmployees);
  const showC = new Set(v.showClients);
  const [emps, clients] = await Promise.all([
    v.manualEmployees ? prisma.employee.findMany({ where: { organizationId: org }, select: { id: true } }) : [],
    v.manualClients ? prisma.client.findMany({ where: { organizationId: org }, select: { id: true } }) : [],
  ]);
  const hiddenEmployeeIds = emps.map((e) => e.id).filter((id) => !showE.has(id));
  const hiddenClientIds = clients.map((c) => c.id).filter((id) => !showC.has(id));
  const shown = { employees: emps.length - hiddenEmployeeIds.length, clients: clients.length - hiddenClientIds.length };
  // For one person the ticked ones are also kept as given to them (even outside their line, 8 Dec 2026).
  const member = kind === "MEMBER";
  const data = {
    hiddenEmployeeIds, hiddenClientIds, manualEmployees: v.manualEmployees, manualClients: v.manualClients, updatedById: ctx.user.id,
    shownEmployeeIds: member && v.manualEmployees ? emps.map((e) => e.id).filter((id) => showE.has(id)) : [],
    shownClientIds: member && v.manualClients ? clients.map((c) => c.id).filter((id) => showC.has(id)) : [],
  };
  const where = { organizationId_scopeKind_scopeKey: { organizationId: org, scopeKind: kind, scopeKey: key } };
  await prisma.$transaction(async (tx) => {
    if (!v.manualEmployees && !v.manualClients) await tx.accessRestriction.deleteMany({ where: { organizationId: org, scopeKind: kind, scopeKey: key } });
    else await tx.accessRestriction.upsert({ where, create: { organizationId: org, scopeKind: kind, scopeKey: key, ...data }, update: data });
    await audit(tx, ctx, "access.restriction_saved", "access_restriction", null, { kind, key, manualEmployees: v.manualEmployees, manualClients: v.manualClients, shownEmployees: shown.employees, shownClients: shown.clients });
  });
  return { ...shown, manualEmployees: v.manualEmployees, manualClients: v.manualClients };
}

type Tx = Pick<typeof prisma, "accessRestriction">;

/**
 * A staff member or client just added: hidden from every scope whose list is "Select manually", so they
 * see it only once an administrator ticks it. Call inside the transaction that creates the record.
 */
export async function hideFromManualRules(tx: Tx, organizationId: string, add: { employeeId?: string; clientId?: string }) {
  if (add.employeeId) {
    await tx.accessRestriction.updateMany({ where: { organizationId, manualEmployees: true, NOT: { hiddenEmployeeIds: { has: add.employeeId } } }, data: { hiddenEmployeeIds: { push: add.employeeId } } });
  }
  if (add.clientId) {
    await tx.accessRestriction.updateMany({ where: { organizationId, manualClients: true, NOT: { hiddenClientIds: { has: add.clientId } } }, data: { hiddenClientIds: { push: add.clientId } } });
  }
}
