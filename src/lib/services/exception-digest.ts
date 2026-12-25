import "server-only";
import { prisma } from "@/lib/db";
import { addDays, dateOnly, formatDate, hhmmToMinutes, isoDateInTz, toIsoDate, todayDateOnly, zonedDateTime } from "@/lib/dates";
import { eodRuleApplies } from "@/lib/domain/daily-plan";
import { eodExceptions, locationExceptions, pendingPlanApprovals, type ExceptionFilters } from "./exception-reports";
import { attendanceOnlyPeople } from "./attendance-only";
import { notifyEmployees, notifyUsers } from "./notifications";
import { holidaySet, leadsOf, ruleSubjects } from "./office-rules";

// Daily exception summary (client, 12 Dec 2026: "notifications for the Exception reports"): once a day, after
// the next morning's EOD window has closed, the owner / administrators get yesterday's exceptions of the firm
// and every Team Lead those of the people who report to them. Nothing is sent when there is nothing to report.

const DIGEST_AT = "12:00";
const TYPE = "exception.digest";

type Counts = { notFiled: number; late: number; afterCheckout: number; plans: number; location: number; names: Set<string> };
const empty = (): Counts => ({ notFiled: 0, late: 0, afterCheckout: 0, plans: 0, location: 0, names: new Set() });
const total = (c: Counts) => c.notFiled + c.late + c.afterCheckout + c.plans + c.location;

/** The last working day before `today` (Sundays and office holidays skipped). */
function lastWorkingDay(today: Date, holidays: ReadonlySet<string>): string {
  let d = addDays(today, -1);
  for (let i = 0; i < 14 && (d.getUTCDay() === 0 || holidays.has(toIsoDate(d))); i++) d = addDays(d, -1);
  return toIsoDate(d);
}

export async function sendExceptionDigest(organizationId: string, tz: string, now = new Date()): Promise<number> {
  const todayIso = isoDateInTz(now, tz);
  if (now < zonedDateTime(todayIso, hhmmToMinutes(DIGEST_AT), tz)) return 0;
  const today = todayDateOnly(tz);
  if (today.getUTCDay() === 0) return 0;
  const since = zonedDateTime(todayIso, 0, tz);
  if (await prisma.notification.findFirst({ where: { organizationId, type: TYPE, createdAt: { gte: since } }, select: { id: true } })) return 0;
  const holidays = await holidaySet(organizationId, addDays(today, -15), today);
  if (holidays.has(todayIso)) return 0;
  const day = lastWorkingDay(today, holidays);
  if (!eodRuleApplies(day)) return 0;

  const viewer = { organization: { id: organizationId, timezone: tz } } as Parameters<typeof eodExceptions>[0];
  const f: ExceptionFilters = { from: day, to: day, departments: [], employees: [], approvers: [] };
  const [eods, plans, places] = await Promise.all([eodExceptions(viewer, "ALL", f), pendingPlanApprovals(viewer, "ALL", f), locationExceptions(viewer, "ALL", f)]);
  const subjects = [...(await ruleSubjects(organizationId)).keys()];
  const leads = await leadsOf(subjects);

  const firm = empty();
  const byLead = new Map<string, Counts>();
  const add = (employeeId: string, name: string, k: keyof Omit<Counts, "names">, leadIds?: string[]) => {
    firm[k]++;
    firm.names.add(name);
    for (const l of leadIds ?? leads.get(employeeId) ?? []) {
      const c = byLead.get(l) ?? empty();
      c[k]++;
      c.names.add(name);
      byLead.set(l, c);
    }
  };
  for (const r of eods) if (r.kind !== "DUE") add(r.employeeId, r.employee, r.kind === "MISSED" ? "notFiled" : r.kind === "FILED_LATE" ? "late" : "afterCheckout");
  for (const r of plans) add(r.employeeId, r.employee, "plans", r.approverIds);
  const quiet = (await attendanceOnlyPeople(organizationId)).employeeIds;
  for (const r of places) if (!quiet.has(r.employeeId)) add(r.employeeId, r.employee, "location");

  const admins = (await prisma.organizationMembership.findMany({ where: { organizationId, status: "ACTIVE", role: { in: ["OWNER", "ADMIN"] } }, select: { userId: true, employeeId: true } }));
  const adminEmployees = new Set(admins.map((a) => a.employeeId).filter(Boolean));
  let sent = 0;
  await prisma.$transaction(async (tx) => {
    if (total(firm)) {
      await notifyUsers(tx, organizationId, admins.map((a) => a.userId), note(firm, day, "the firm"));
      sent += admins.length;
    }
    for (const [lead, c] of byLead) {
      if (!total(c) || adminEmployees.has(lead)) continue;
      await notifyEmployees(tx, organizationId, [lead], note(c, day, "your team"));
      sent++;
    }
  }, { timeout: 30_000 });
  return sent;
}

function note(c: Counts, day: string, whose: string) {
  const parts = [
    c.notFiled && `${c.notFiled} EOD not filed`,
    c.late && `${c.late} EOD filed late`,
    c.afterCheckout && `${c.afterCheckout} EOD after check-out`,
    c.plans && `${c.plans} plan${c.plans === 1 ? "" : "s"} not approved`,
    c.location && `${c.location} mark${c.location === 1 ? "" : "s"} outside the range`,
  ].filter(Boolean);
  const names = [...c.names];
  const tab = c.notFiled || c.late || c.afterCheckout ? "eod" : c.plans ? "plans" : "location";
  return {
    type: TYPE,
    title: `Exceptions of ${formatDate(dateOnly(day))} in ${whose}: ${parts.join(" · ")}`,
    body: `${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}.`,
    link: `/app/exceptions?tab=${tab}&from=${day}&to=${day}`,
  };
}
