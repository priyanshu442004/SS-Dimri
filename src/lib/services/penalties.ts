import "server-only";
import { prisma } from "@/lib/db";
import { dateOnly, formatDate, formatDateTime, toIsoDate } from "@/lib/dates";
import { monthsBetween, type PenaltyFilters, type PenaltyKind } from "@/lib/domain/penalties";
import { isLateReview, OVERDUE_HOURS } from "@/lib/domain/timesheet";
import type { AppContext } from "@/lib/session";
import { finesForMonth } from "./daily-plans";
import { exceptionScope } from "./exception-reports";
import { getPolicy } from "./office-rules";
import { timesheetReviewers } from "./timesheet-report";

// Penalty register (client, 18 Dec 2026, S.No. 199): who was fined, on which date, why and how much. Every penalty
// figure in the ERP opens it. Worked out from the same rules as Payroll, never stored.

export type PenaltyRow = {
  key: string; date: string; employeeId: string | null; employee: string; kind: PenaltyKind; reason: string; amount: number;
  client: string | null; clientId: string | null;
  /** EOD and Team Lead fines are taken from the salary; a late review is shown for information. */
  inPayroll: boolean; href: string;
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
  // Fines for the EOD report are per day, not per client: they are left out when a client is chosen.
  if ((wants("EOD") || wants("LEAD")) && !f.clients?.length) {
    const maps = await Promise.all(monthsBetween(f.from, f.to).map((m) => finesForMonth(org, tz, m, policy)));
    const ids = [...new Set(maps.flatMap((m) => [...m.keys()]))];
    const names = new Map((await prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } })).map((e) => [e.id, nameOf(e)]));
    for (const m of maps) for (const [id, fine] of m) {
      if (!picked(id)) continue;
      const base = { employeeId: id, employee: names.get(id) ?? "—", client: null, clientId: null, inPayroll: true };
      if (wants("EOD")) for (const date of fine.eodMissed.filter(inPeriod)) {
        out.push({ ...base, key: `e|${id}|${date}`, date, kind: "EOD", amount: policy.row.eodPenaltyRupees, reason: `EOD report of ${formatDate(dateOnly(date))} not filed within 1 hour of the next working morning's mark-in`, href: `/app/timesheet?tab=team-plans&date=${date}` });
      }
      if (wants("LEAD")) for (const x of fine.leadMissed.filter((y) => inPeriod(y.date))) {
        out.push({ ...base, key: `l|${id}|${x.date}|${x.employee}`, date: x.date, kind: "LEAD", amount: policy.row.leadPenaltyRupees, reason: `Did not escalate ${x.employee}'s missing EOD report of ${formatDate(dateOnly(x.date))}`, href: `/app/timesheet?tab=team-plans&date=${x.date}` });
      }
    }
  }

  if (wants("REVIEW")) {
    const [entries, firm, members] = await Promise.all([
      prisma.timesheetEntry.findMany({
        where: { organizationId: org, status: { not: "DRAFT" }, workDate: { gte: dateOnly(f.from), lte: dateOnly(f.to) }, ...(f.clients?.length ? { clientId: { in: f.clients } } : {}) },
        select: { id: true, employeeId: true, teamAllocationId: true, workDate: true, createdAt: true, reviewedAt: true, reviewedById: true, status: true, clientId: true, clientNameText: true, employee: { select: { firstName: true, lastName: true } }, reviewedBy: { select: { name: true } } },
        take: 20_000,
      }),
      prisma.organization.findUniqueOrThrow({ where: { id: org }, select: { timesheetPenaltyRupees: true } }),
      prisma.organizationMembership.findMany({ where: { organizationId: org, employeeId: { not: null } }, select: { userId: true, employeeId: true } }),
    ]);
    const now = new Date();
    const late = entries.filter((e) => isLateReview({ submittedAt: e.createdAt, reviewedAt: e.reviewedAt, status: e.status }, now));
    const responsible = await timesheetReviewers(org, late);
    const employeeOf = new Map(members.map((m) => [m.userId, m.employeeId!]));
    for (const e of late) {
      const r = responsible.get(e.id);
      const id = e.reviewedById ? employeeOf.get(e.reviewedById) ?? null : r?.reviewerId ?? null;
      if (!picked(id)) continue;
      out.push({
        key: `r|${e.id}`, date: toIsoDate(e.workDate), employeeId: id, employee: e.reviewedBy?.name ?? r?.reviewer ?? "No reviewer set", kind: "REVIEW", amount: firm.timesheetPenaltyRupees,
        reason: `${nameOf(e.employee)}'s timesheet entry sent ${formatDateTime(e.createdAt, tz)} ${e.reviewedAt ? `was reviewed only on ${formatDateTime(e.reviewedAt, tz)}` : "is still not reviewed"} (allowed: ${OVERDUE_HOURS} hours)`,
        client: e.clientNameText, clientId: e.clientId, inPayroll: false, href: `/app/timesheet/${e.id}`,
      });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.employee.localeCompare(b.employee));
}
