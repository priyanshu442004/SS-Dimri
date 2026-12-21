import "server-only";
import { prisma } from "@/lib/db";
import { dateOnly, formatDate } from "@/lib/dates";
import { monthsBetween, type PenaltyFilters, type PenaltyKind } from "@/lib/domain/penalties";
import type { AppContext } from "@/lib/session";
import { finesForMonth } from "./daily-plans";
import { exceptionScope } from "./exception-reports";
import { getPolicy } from "./office-rules";

// Penalty register (client, 18 Dec 2026, S.No. 199): who was fined, on which date, why and how much. Every penalty
// figure in the ERP opens it. The late timesheet review was taken out on 21 Dec 2026 (client). Worked out from the same rules as Payroll, never stored.

export type PenaltyRow = {
  key: string; date: string; employeeId: string | null; employee: string; kind: PenaltyKind; reason: string; amount: number;
  href: string;
};
const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

/** The penalties the viewer may see: everyone's (owner / administrators), a Team Lead's own line, else one's own. */
export async function penaltyRows(ctx: AppContext, f: PenaltyFilters): Promise<PenaltyRow[]> {
  const org = ctx.organization.id;
  const tz = ctx.organization.timezone;
  const scope = await exceptionScope(ctx);
  const own = ctx.employee?.id;
  const sees = (id: string | null) => scope === "ALL" || (!!id && (id === own || !!scope?.includes(id)));
  const wants = (k: PenaltyKind) => !f.kinds?.length || f.kinds.includes(k);
  const inPeriod = (d: string) => d >= f.from && d <= f.to;
  const picked = (id: string | null) => sees(id) && (!f.employees?.length || (!!id && f.employees.includes(id)));
  const out: PenaltyRow[] = [];

  const policy = await getPolicy(org);
  if (wants("EOD") || wants("LEAD")) {
    const maps = await Promise.all(monthsBetween(f.from, f.to).map((m) => finesForMonth(org, tz, m, policy)));
    const ids = [...new Set(maps.flatMap((m) => [...m.keys()]))];
    const names = new Map((await prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } })).map((e) => [e.id, nameOf(e)]));
    for (const m of maps) for (const [id, fine] of m) {
      if (!picked(id)) continue;
      const base = { employeeId: id, employee: names.get(id) ?? "—" };
      if (wants("EOD")) for (const date of fine.eodMissed.filter(inPeriod)) {
        out.push({ ...base, key: `e|${id}|${date}`, date, kind: "EOD", amount: policy.row.eodPenaltyRupees, reason: `EOD report of ${formatDate(dateOnly(date))} not filed within 1 hour of the next working morning's mark-in`, href: `/app/timesheet?tab=team-plans&date=${date}` });
      }
      if (wants("LEAD")) for (const x of fine.leadMissed.filter((y) => inPeriod(y.date))) {
        out.push({ ...base, key: `l|${id}|${x.date}|${x.employee}`, date: x.date, kind: "LEAD", amount: policy.row.leadPenaltyRupees, reason: `Did not escalate ${x.employee}'s missing EOD report of ${formatDate(dateOnly(x.date))}`, href: `/app/timesheet?tab=team-plans&date=${x.date}` });
      }
    }
  }

  return out.sort((a, b) => b.date.localeCompare(a.date) || a.employee.localeCompare(b.employee));
}
