/**
 * Access restrictions (client feedback 7 Dec 2026): an administrator hides chosen staff members and
 * clients from everyone of a role, of a team (staff department) or from one person.
 * Owners and administrators are never limited, and nobody is ever hidden from themselves.
 */
export const SCOPE_KINDS = ["ROLE", "DEPARTMENT", "MEMBER"] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];

/** Roles an access rule can be set for (owners and administrators always see everything). */
export const RESTRICTABLE_ROLES = ["MANAGER", "SENIOR", "STAFF"] as const;

export type RestrictionRow = { scopeKind: string; scopeKey: string; hiddenEmployeeIds: readonly string[]; hiddenClientIds: readonly string[] };
export type Viewer = { role: string; departmentId: string | null; membershipId: string; employeeId: string | null };

/** Does this rule apply to the viewer? */
export function ruleApplies(rule: Pick<RestrictionRow, "scopeKind" | "scopeKey">, v: Viewer): boolean {
  if (rule.scopeKind === "ROLE") return rule.scopeKey === v.role;
  if (rule.scopeKind === "DEPARTMENT") return !!v.departmentId && rule.scopeKey === v.departmentId;
  if (rule.scopeKind === "MEMBER") return rule.scopeKey === v.membershipId;
  return false;
}

/** Everything hidden from the viewer: the union of every rule that applies to them. */
export function hiddenFor(rules: readonly RestrictionRow[], v: Viewer): { employeeIds: string[]; clientIds: string[] } {
  if (v.role === "OWNER" || v.role === "ADMIN" || v.role === "CLIENT") return { employeeIds: [], clientIds: [] };
  const employees = new Set<string>();
  const clients = new Set<string>();
  for (const r of rules) {
    if (!ruleApplies(r, v)) continue;
    r.hiddenEmployeeIds.forEach((id) => employees.add(id));
    r.hiddenClientIds.forEach((id) => clients.add(id));
  }
  if (v.employeeId) employees.delete(v.employeeId);
  return { employeeIds: [...employees], clientIds: [...clients] };
}

/**
 * What one person's own manual lists give them (8 Dec 2026): the ticked staff members / clients of their
 * MEMBER rule, less anything another rule (role / team) hides. Only lists set to "Select manually" count.
 */
export function grantedFor(
  rules: readonly (RestrictionRow & { manualEmployees?: boolean; manualClients?: boolean; shownEmployeeIds?: readonly string[]; shownClientIds?: readonly string[] })[],
  membershipId: string,
  hidden: { employeeIds: readonly string[]; clientIds: readonly string[] },
): { employeeIds: string[]; clientIds: string[] } {
  const own = rules.find((r) => r.scopeKind === "MEMBER" && r.scopeKey === membershipId);
  if (!own) return { employeeIds: [], clientIds: [] };
  const hideE = new Set(hidden.employeeIds);
  const hideC = new Set(hidden.clientIds);
  return {
    employeeIds: own.manualEmployees ? (own.shownEmployeeIds ?? []).filter((id) => !hideE.has(id)) : [],
    clientIds: own.manualClients ? (own.shownClientIds ?? []).filter((id) => !hideC.has(id)) : [],
  };
}

/** Values the form may send for a scope; null when invalid. */
export function parseScope(kind: unknown, key: unknown): { kind: ScopeKind; key: string } | null {
  if (typeof kind !== "string" || typeof key !== "string" || !(SCOPE_KINDS as readonly string[]).includes(kind)) return null;
  if (kind === "ROLE") return (RESTRICTABLE_ROLES as readonly string[]).includes(key) ? { kind, key } : null;
  return /^[0-9a-f-]{36}$/i.test(key) ? { kind: kind as ScopeKind, key } : null;
}
