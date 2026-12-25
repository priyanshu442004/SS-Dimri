// Who decides a request (tracker S.No. 230, 231, 233; client, 25 Dec 2026), as pure functions.
//
// Every request goes to ONE senior: the senior of the client the person works for (that client's
// allocation: "Reports to", then the team leader), or — not at a client — the person they report to.
// When that senior does not act in the set office time, it moves one level up: Junior → Mid-level →
// Senior → Manager → Administrators. Nobody ever decides their own request.

export type RouteRole = "OWNER" | "ADMIN" | "MANAGER" | "SENIOR" | "STAFF";
const RANK: Record<RouteRole, number> = { STAFF: 0, SENIOR: 1, MANAGER: 2, ADMIN: 3, OWNER: 4 };

export type AllocationLine = { clientId: string; clientName: string; reportsTo: string | null; teamLeader: string | null };

export type RouteGraph = {
  /** People with a working login (employee id → role). Nobody else can be sent a request. */
  roles: ReadonlyMap<string, RouteRole>;
  /** Reporting line: employee → the people they report to, the primary one first. */
  managers: ReadonlyMap<string, readonly string[]>;
  /** Active client allocations of each person. */
  allocations: ReadonlyMap<string, readonly AllocationLine[]>;
};

/** After this many levels a request is always with the administrators (guards against circular data). */
export const MAX_LEVELS = 4;

const usable = (g: RouteGraph, id: string | null | undefined, not: readonly string[]) => !!id && g.roles.has(id) && !not.includes(id);

/** The seniors named on this person's allocation of a client: "Reports to" first, then the team leader. */
function clientSeniors(g: RouteGraph, employeeId: string, clientId: string | null | undefined): string[] {
  if (!clientId) return [];
  const lines = (g.allocations.get(employeeId) ?? []).filter((a) => a.clientId === clientId);
  return [...lines.map((a) => a.reportsTo), ...lines.map((a) => a.teamLeader)].filter((x): x is string => !!x);
}

/** The first senior for a request: the client's senior, else the reporting senior. Null = the administrators. */
export function firstApprover(g: RouteGraph, employeeId: string, clientId?: string | null): string | null {
  const line = [...clientSeniors(g, employeeId, clientId), ...(g.managers.get(employeeId) ?? [])];
  return line.find((id) => usable(g, id, [employeeId])) ?? null;
}

/** One level above `current` for this person's request. Null = the administrators. */
export function nextApprover(g: RouteGraph, employeeId: string, current: string, clientId: string | null | undefined, level: number): string | null {
  if (level + 1 >= MAX_LEVELS) return null;
  const rank = RANK[g.roles.get(current) ?? "STAFF"];
  if (rank >= RANK.ADMIN) return null;
  const own = clientSeniors(g, employeeId, clientId);
  const at = own.indexOf(current);
  const line = [
    // The team leader above the "Reports to" of the same allocation, then the senior's own seniors.
    ...(at >= 0 ? own.slice(at + 1) : []),
    ...clientSeniors(g, current, clientId),
    ...(g.managers.get(current) ?? []),
  ];
  // Never sideways or down to a lower role (data that points the wrong way).
  return line.find((id) => usable(g, id, [employeeId, current]) && RANK[g.roles.get(id)!] >= rank) ?? null;
}

export type SeniorChoice = { id: string; why: string };

/** Everyone the person may send a request to: the seniors of their clients and the people they report to. */
export function seniorChoices(g: RouteGraph, employeeId: string): SeniorChoice[] {
  const why = new Map<string, Set<string>>();
  const add = (id: string | null, text: string) => { if (id && usable(g, id, [employeeId])) why.set(id, (why.get(id) ?? new Set()).add(text)); };
  for (const id of g.managers.get(employeeId) ?? []) add(id, "Reporting senior");
  for (const a of g.allocations.get(employeeId) ?? []) { add(a.reportsTo, a.clientName); add(a.teamLeader, a.clientName); }
  return [...why].map(([id, texts]) => {
    const t = [...texts];
    return { id, why: t.length > 3 ? `${t.slice(0, 2).join(", ")} +${t.length - 2} more` : t.join(", ") };
  });
}

// ---------------------------------------------------------------- time to act

export type OfficeClock = {
  /** Office day in minutes (570–1110). */
  start: number;
  end: number;
  /** Sunday or office holiday ("YYYY-MM-DD"). */
  isOff: (iso: string) => boolean;
};

const DAY = 1440;
const isoOf = (dayNumber: number) => new Date(dayNumber * 86_400_000).toISOString().slice(0, 10);

/**
 * Office minutes between two moments, each given as a day ("YYYY-MM-DD") and a minute of that day: nights,
 * Sundays and holidays are not counted, so a request sent in the evening does not climb to the administrators overnight.
 */
export function officeMinutes(from: { iso: string; minute: number }, to: { iso: string; minute: number }, clock: OfficeClock): number {
  const day = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
  const first = day(from.iso);
  const last = day(to.iso);
  let total = 0;
  for (let d = first; d <= last && d - first < 60; d++) {
    if (clock.isOff(isoOf(d))) continue;
    const a = Math.max(clock.start, d === first ? from.minute : 0);
    const b = Math.min(clock.end, d === last ? to.minute : DAY);
    total += Math.max(0, b - a);
  }
  return total;
}
