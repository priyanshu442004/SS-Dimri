import { CalendarCheck2, Clock, ListChecks } from "lucide-react";
import { Stat } from "@/components/ui";
import { prisma } from "@/lib/db";
import { addDays, formatTime, minutesToHhmm, todayDateOnly, toIsoDate, zonedDateTime } from "@/lib/dates";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import type { AppContext } from "@/lib/session";
import { BillsToday } from "./utility-bills/bills-today";

/**
 * The three "my day" tiles every dashboard opens with (client, 3 Dec 2026: "for every person there should
 * be attendance, timesheet and task here"): the person's own attendance today, the time in their
 * timesheet today, and their own open tasks (overdue / due today). Always the logged-in person's own
 * figures, whatever their role.
 */
export async function MyStrip({ ctx, children }: { ctx: AppContext; children?: React.ReactNode }) {
  if (!ctx.employee) return children ? <div className="mb-6 flex justify-end">{children}</div> : null;
  const me = ctx.employee.id;
  const tz = ctx.organization.timezone;
  const today = todayDateOnly(tz);
  const now = new Date();
  // Today ends at the start of tomorrow in the firm's time zone.
  const dayEnd = zonedDateTime(toIsoDate(addDays(today, 1)), 0, tz);
  const mineOpen = { organizationId: ctx.organization.id, status: { in: OPEN_STATUSES }, assignments: { some: { employeeId: me, removedAt: null } } };
  const [attendance, logged, open, overdue, dueToday] = await Promise.all([
    prisma.attendanceRecord.findFirst({ where: { employeeId: me, attendanceDate: today }, orderBy: { createdAt: "desc" }, select: { timeIn: true, timeOut: true, status: true } }),
    prisma.timesheetEntry.aggregate({ where: { employeeId: me, workDate: today }, _sum: { approxMinutes: true }, _count: true }),
    prisma.task.count({ where: mineOpen }),
    prisma.task.count({ where: { ...mineOpen, dueAt: { lt: now } } }),
    prisma.task.count({ where: { ...mineOpen, dueAt: { gte: now, lt: dayEnd } } }),
  ]);
  const marked = !!attendance?.timeIn;
  const absent = attendance?.status === "ABSENT" && !marked;
  const minutes = logged._sum.approxMinutes ?? 0;
  return (
    <>
    <div className="mb-6 flex flex-wrap items-stretch gap-3">
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-3">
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
      </div>
      {children && <div className="flex items-center">{children}</div>}
    </div>
    {/* Utility bills to pay / verify today (Maker, Checker, Owner): nothing when there are none. */}
    <div className="mb-6 empty:hidden"><BillsToday ctx={ctx} compact /></div>
    </>
  );
}
