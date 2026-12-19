import { isUuid, listParam } from "@/lib/list-params";
import { monthRange, toIsoDate } from "@/lib/dates";
import { PENALTY_KINDS, type PenaltyFilters, type PenaltyKind } from "@/lib/domain/penalties";

type Params = Record<string, string | string[] | undefined>;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Filters of the penalty register, from the address: this month so far unless a period is given. */
export function parsePenaltyFilters(sp: Params, today: string): Required<PenaltyFilters> {
  const start = toIsoDate(monthRange(`${today.slice(0, 7)}-01`).start);
  const from = typeof sp.from === "string" && ISO.test(sp.from) ? sp.from : start;
  const to = typeof sp.to === "string" && ISO.test(sp.to) ? sp.to : today;
  return {
    from: from <= to ? from : to, to: from <= to ? to : from,
    employees: listParam(sp.employee, isUuid), clients: listParam(sp.client, isUuid),
    kinds: listParam(sp.kind, (k) => k in PENALTY_KINDS) as PenaltyKind[],
  };
}

export function penaltyQuery(f: Required<PenaltyFilters>, change: Partial<Required<PenaltyFilters>> = {}) {
  const v = { ...f, ...change };
  const p = new URLSearchParams({ from: v.from, to: v.to });
  v.employees.forEach((x) => p.append("employee", x));
  v.clients.forEach((x) => p.append("client", x));
  v.kinds.forEach((x) => p.append("kind", x));
  return p.toString();
}
