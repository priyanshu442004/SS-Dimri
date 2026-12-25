import { BirthdaysThisWeek } from "./birthdays-this-week";
import { CalendarCheck2, Clock, Inbox, ListChecks, ListTodo } from "lucide-react";
import { plansApplyTo } from "@/lib/services/office-rules";
import { syncTodoAtWork } from "@/lib/services/plan-timer";
import { Stat } from "@/components/ui";
import { prisma } from "@/lib/db";
import { addDays, formatTime, minutesToHhmm, todayDateOnly, toIsoDate, zonedDateTime } from "@/lib/dates";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import type { AppContext } from "@/lib/session";
import { BillsToday } from "./utility-bills/bills-today";
import { DebtorTiles } from "./dues/debtor-tiles";
import Link from "next/link";
import { requestsWaitingCount } from "@/lib/services/requests-inbox";

/** Requests come to one senior only, on their dashboard (tracker S.No. 231, 25 Dec 2026). */
function WaitingBanner({ n }: { n: number }) {
  if (!n) return null;
  return (
    <Link href="/app/notifications?tab=requests" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-info/30 bg-info-bg px-4 py-3 text-sm text-info hover:underline">
      <Inbox aria-hidden className="size-4" /> <span><strong>{n} request{n === 1 ? "" : "s"}</strong> waiting for your decision. Not decided in time, {n === 1 ? "it moves" : "they move"} one level up.</span>
    </Link>
  );
}

/**
 * The three "my day" tiles every dashboard opens with (client, 3 Dec 2026: "for every person there should
 * be attendance, timesheet and task here"): the person's own attendance today, the time in their
 * timesheet today, and their own open tasks (overdue / due today). Always the logged-in person's own
 * figures, whatever their role.
 */
export async function MyStrip({ ctx, children }: { ctx: AppContext; children?: React.ReactNode }) {
  if (!ctx.employee) return <>{children && <div className="mb-6 flex justify-end">{children}</div>}<WaitingBanner n={await requestsWaitingCount(ctx)} /><BirthdaysThisWeek ctx={ctx} /><DebtorTiles ctx={ctx} /></>;
  const me = ctx.employee.id;
  const tz = ctx.organization.timezone;
  const today = todayDateOnly(tz);
  const now = new Date();
  // Today ends at the start of tomorrow in the firm's time zone.
  const dayEnd = zonedDateTime(toIsoDate(addDays(today, 1)), 0, tz);
  const mineOpen = { organizationId: ctx.organization.id, status: { in: OPEN_STATUSES }, assignments: { some: { employeeId: me, removedAt: null } } };
  const attendanceToday = await prisma.attendanceRecord.findFirst({ where: { employeeId: me, attendanceDate: today }, orderBy: { createdAt: "desc" }, select: { timeIn: true, timeOut: true, status: true } });
  // The to-do list fills itself once the person is at work (tasks, compliances, bills, yesterday's leftovers).
  const todoApplies = plansApplyTo(ctx);
  if (todoApplies) await syncTodoAtWork(ctx, !!attendanceToday?.timeIn && !attendanceToday.timeOut).catch(() => undefined);
  const [attendance, logged, open, overdue, dueToday, todo, waiting] = await Promise.all([
    Promise.resolve(attendanceToday),
    prisma.timesheetEntry.aggregate({ where: { employeeId: me, workDate: today }, _sum: { approxMinutes: true }, _count: true }),
    prisma.task.count({ where: mineOpen }),
    prisma.task.count({ where: { ...mineOpen, dueAt: { lt: now } } }),
    prisma.task.count({ where: { ...mineOpen, dueAt: { gte: now, lt: dayEnd } } }),
    todoApplies ? prisma.dailyPlanItem.groupBy({ by: ["status"], where: { plan: { employeeId: me, planDate: today } }, _count: true }) : Promise.resolve(null),
    requestsWaitingCount(ctx),
  ]);
  const todoTotal = todo?.reduce((n, g) => n + g._count, 0) ?? 0;
  const todoDone = todo?.find((g) => g.status === "DONE")?._count ?? 0;
  const marked = !!attendance?.timeIn;
  const absent = attendance?.status === "ABSENT" && !marked;
  const minutes = logged._sum.approxMinutes ?? 0;
  return (
    <>
    <WaitingBanner n={waiting} />
    <BirthdaysThisWeek ctx={ctx} />
    <div className="mb-6 flex flex-wrap items-stretch gap-3">
      <div className={`grid min-w-0 flex-1 grid-cols-1 gap-3 ${todo ? "sm:grid-cols-2 xl:grid-cols-4" : "sm:grid-cols-3"}`}>
        <Stat
          label="My attendance"
          value={absent ? "Absent" : marked ? (attendance!.timeOut ? "Done for today" : `In ${formatTime(attendance!.timeIn!, tz)}`) : "Not marked"}
          hint={absent ? "Marked by the ERP" : marked ? (attendance!.timeOut ? `Out ${formatTime(attendance!.timeOut, tz)}` : "Mark out when you leave") : "Open to mark in"}
          href="/app/attendance"
          icon={<CalendarCheck2 />}
          tone={absent ? "danger" : marked ? "ok" : "warn"}
        />
        <Stat
          label="My timesheet today"
          value={minutesToHhmm(minutes)}
          hint={logged._count ? `${logged._count} ${logged._count === 1 ? "entry" : "entries"} · open to log time` : "Nothing logged yet · open to log time"}
          href="/app/timesheet?tab=daily"
          icon={<Clock />}
          tone={minutes > 0 ? "ok" : "neutral"}
        />
        <Stat
          label="My tasks"
          value={open}
          hint={open === 0 ? "No open tasks" : [overdue && `${overdue} overdue`, dueToday && `${dueToday} due today`].filter(Boolean).join(" · ") || "open — none due today"}
          href="/app/tasks?scope=mine"
          icon={<ListChecks />}
          tone={overdue ? "danger" : dueToday ? "warn" : "neutral"}
        />
        {todo && (
          <Stat
            label="My to-do today"
            value={todoTotal ? `${todoDone} / ${todoTotal}` : "Empty"}
            hint={todoTotal ? (todoDone === todoTotal ? "All done" : `${todoTotal - todoDone} to do · tasks and compliances join by themselves`) : marked ? "Nothing yet · add your plan" : "Fills itself when you mark in"}
            href="/app/timesheet?tab=plan"
            icon={<ListTodo />}
            tone={todoTotal && todoDone === todoTotal ? "ok" : todoTotal ? "info" : "neutral"}
          />
        )}
      </div>
      {children && <div className="flex items-center">{children}</div>}
    </div>
    <DebtorTiles ctx={ctx} />
    {/* Utility bills to pay / verify today (Maker, Checker, Owner): nothing when there are none. */}
    <div className="mb-6 empty:hidden"><BillsToday ctx={ctx} compact /></div>
    </>
  );
}
