import { NextResponse } from "next/server";
import { isoDateInTz } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { payrollForMonth, validMonth } from "@/lib/services/payroll";
import { getContext } from "@/lib/session";
import { xlsxResponse } from "@/lib/xlsx";

export async function GET(request: Request) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !can(ctx, "payroll.manage")) {
    return new NextResponse("Not found", { status: 404 });
  }
  const month = validMonth(new URL(request.url).searchParams.get("month"), isoDateInTz(new Date(), ctx.organization.timezone));
  const p = await payrollForMonth(ctx, month);
  const header = [
    "Employee ID", "Name", "Designation", "Department", "Monthly salary", "Paid by", "Per-day rate", "Days counted", "Present", "Half days",
    "Paid leave", "Leave beyond allowance", "Unpaid leave", "Absent", "Absent without request (x2)", "Sundays/holidays inside leave",
    "Late 15 min-1 h", "Late over 1 h", "Late excused", "Half days from late", "Half days from leaving early", "Marked on request (days)", "Half days from request marks", "Days deducted", "Payable days",
    "Pay for payable days", "Overtime (minutes)", "Overtime pay", "No-leave bonus (days)", "No-leave bonus", "Sunday / holiday worked (days)", "Sunday / holiday pay", "Payable days on the slip", "Salary for those days", "Fixed allowance", "Any other: conveyance", "Advance deducted", "Advance balance", "EOD fines (days)", "Team Lead fines (cases)", "Fines", p.complete ? "Net pay" : "Earned so far", "Driver overtime (hours)", "Driver overtime pay", "Client holidays (paid days)",
  ];
  const rows = p.rows.map((r) => {
    const s = r.score;
    return [
      r.code, r.name, r.designation ?? "", r.department ?? "", r.monthlySalary, r.salaryMode === "CASH" ? "Cash" : r.salaryMode === "TRANSFER" ? "Bank transfer" : "", r.pay.perDay,
      s.employedDays, s.worked, s.halfDays, s.paidLeave, s.excessLeave, s.unpaidLeave, s.absent, s.absentUnrequested, s.sandwichDays,
      s.lateArrivals, s.veryLateArrivals, s.lateExcused, s.lateHalfDays, s.earlyHalfDays, s.requestMarked, s.requestHalfDays * 0.5, s.unpaidDays, s.payableDays,
      r.pay.basePay, s.overtimeMinutes, r.pay.overtimePay, r.pay.bonusDays, r.pay.bonus, r.pay.extraDays, r.pay.extraPay, r.pay.payableDaysTotal, r.pay.salaryForDays, r.pay.fixedAllowance, r.pay.conveyance, r.pay.advanceDeduction, r.advanceBalance, r.fines.eodMissed.length, r.fines.leadMissed.length, r.fines.amount, r.pay.net,
      r.pay.driverOvertimeMinutes ? Math.round((r.pay.driverOvertimeMinutes / 60) * 100) / 100 : null, r.pay.driverOvertimePay || null, s.clientHolidays || null,
    ];
  });
  return xlsxResponse(`payroll-${month}.xlsx`, [
    { name: `Payroll ${month}`, title: `${ctx.organization.tradeName} · Payroll · ${month}${p.complete ? "" : " (to date)"}`, rows: [header, ...rows] },
  ]);
}
