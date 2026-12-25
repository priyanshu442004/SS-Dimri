import "server-only";
import { prisma } from "@/lib/db";
import { hhmmToMinutes, isoDateInTz, toIsoDate } from "@/lib/dates";
import { hhmm, TEAM_WORDS } from "@/lib/domain/attendance-policy";
import { getPolicy, scheduleOf } from "./office-rules";

// The firm's Leave, Timing and Office Decorum Rules and Regulations, written out with the values set in
// Settings. One source for the Office rules page and its PDF download (2 Dec 2026), so they never differ.

import { isCustomKey, parseRuleLine, sectionHeading, type Seg } from "@/lib/domain/office-rule-text";

export { isCustomKey, parseRuleLine, ruleLineText, sectionHeading, type Seg } from "@/lib/domain/office-rule-text";
/**
 * A section of the rules. `key` is stable (built-in: "attendance" … "driver"; added by an admin: "custom-…");
 * `title` has no number: sections are numbered on the page in the order shown. `edited` = an administrator
 * rewrote a built-in section (its text no longer follows Settings until it is reset); `custom` = added by one.
 */
export type RuleSection = { key: string; title: string; points: Seg[][]; edited?: boolean; custom?: boolean };

export type RulesContent = {
  firmName: string;
  sections: RuleSection[];
  year: number;
  holidays: { id: string; name: string; date: Date; past: boolean }[];
  declaration: string;
  /** When the values last changed (people are asked to accept the rules again after that). */
  updatedAt: Date;
};

/** 24-hour "HH:MM" as "9:30 AM". */
export const ampm = (v: string) => {
  const [h, m] = v.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

const hoursWords = (min: number) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h} hour${h === 1 ? "" : "s"}${m ? ` ${m} minutes` : ""}`;
};

export async function rulesContent(organizationId: string, firmName: string, tz: string): Promise<RulesContent> {
  const policy = await getPolicy(organizationId);
  const p = policy.row;
  const n = policy.numbers;
  const t = ampm;
  const office = scheduleOf(policy, null);
  const lunchLen = hhmmToMinutes(p.lunchEnd) - hhmmToMinutes(p.lunchStart);
  const otFrom = t(hhmm(hhmmToMinutes(p.leavingGraceUntil) + 1));
  const officeLen = office.end - office.start;
  const todayIso = isoDateInTz(new Date(), tz);
  const year = Number(todayIso.slice(0, 4));
  const holidays = await prisma.holiday.findMany({
    where: { organizationId, holidayDate: { gte: new Date(Date.UTC(year, 0, 1)), lte: new Date(Date.UTC(year, 11, 31)) } },
    orderBy: { holidayDate: "asc" },
    select: { id: true, name: true, holidayDate: true },
  });
  const graceMin = office.graceUntil - office.start;
  const veryLate = n.veryLateAfterMinutes === 60 ? "1 hour" : `${n.veryLateAfterMinutes} minutes`;
  const halfDayGap = office.end - office.halfDayBefore;
  const otGap = office.overtimeAfter - office.end;
  const driverDutyMin = p.driverDutyMinutes > 0 ? p.driverDutyMinutes : 600;
  const driverRate = Number(p.driverOvertimeRate).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const step = p.driverOvertimeStepMinutes;
  const driverStepText = step >= 60 ? "Overtime is counted in full hours." : step <= 1 ? "Overtime is counted to the exact minute, in proportion to the hourly rate." : `Overtime is counted in steps of ${step} minutes, in proportion to the hourly rate (${step} minutes = Rs. ${(Number(p.driverOvertimeRate) * step / 60).toLocaleString("en-IN", { maximumFractionDigits: 2 })}).`;

  const sections: RuleSection[] = [
    {
      key: "attendance", title: "Attendance",
      points: [
        ["Marking attendance in the ERP every day is mandatory for every employee. Regular attendance is a necessary condition of employment."],
        ["Attendance is a system-driven process. ", { b: "No human intervention is allowed" }, " in marking or changing attendance."],
        ["Attendance must be marked with the ", { b: "map location" }, " captured by the ERP. Attendance marked without the map will ", { b: "not be considered" }, " — the ERP does not accept a mark without it."],
        ["Any attendance not marked in the ERP at the time of salary calculation will ", { b: "not be considered" }, ". No exception will be made."],
        ["Not every team member holds a senior position today, but every one is expected to be on the path to becoming a successful and sensible professional. An employee who cannot adopt small updates that build a disciplined working environment will find it difficult to adopt the many more that are in the pipeline, and this holds back the organisation too. The organisation cannot spend its energy again and again to make everyone understand why each rule is important. The ERP is the backbone of our organisation, and this has been communicated clearly. Nothing that creates a problem in implementing the ERP will be accepted. Every employee must adapt, so that the system is followed fully, has an impact on everyone, and its results can be measured."],
      ],
    },
    {
      key: "daily-updates", title: "Daily ERP updates",
      points: [
        [{ b: "Check-in and check-out:" }, ` time-stamped in the ERP, with map location and work location (${p.officeName} / Client Office / Client Visit). `, { link: "/app/attendance", text: "Attendance" }],
        [{ b: "Morning plan:" }, ` each employee enters the day's tasks (client, task, expected completion) by ${t(p.morningPlanBy)}. The Team Lead can approve or edit it. `, { link: "/app/timesheet?tab=plan", text: "Plan & EOD" }],
        [{ b: "Two checks a day:" }, ` the plan is checked at ${t(p.planCheckAt)}, and the progress of the day after lunch at ${t(p.progressCheckAt)}. The employee and the Team Lead are reminded at both times.`],
        [{ b: "EOD report (Timesheet):" }, " filling the EOD report in the ERP is ", { b: "mandatory" }, ". It is our timesheet and is part of the ERP. It records the status of old work and new work, marked Done / Pending / Carried Forward, with a reason for each pending item."],
        [{ b: "Missed EOD report:" }, " if an employee forgets to fill the EOD report, it can still be filed in the ERP ", { b: "the next working morning, within 1 hour of marking in" }, ", without a penalty. After that the penalty below applies."],
        [{ b: "Penalty for non-filing:" }, " if the timesheet is not updated, the employee is fined ", { b: `Rs. ${p.eodPenaltyRupees}` }, " for non-filing of timesheet. If the Team Lead does not escalate the matter immediately the next day, the Team Lead is also penalised ", { b: `Rs. ${p.leadPenaltyRupees}` }, ". Fines are deducted in Payroll."],
        [{ b: "Team Lead responsibility:" }, " the Team Lead must check pending timesheets the next day, tell the employee to update them and escalate the matter immediately (Timesheet → Team plans & EOD → Escalate). Every employee and Team Lead is expected to take the initiative and act with a sense of responsibility."],
        [{ b: "Late or absent intimation:" }, " a form in the ERP, with reason and expected arrival time. ", { link: "/app/attendance?tab=requests", text: "Inform / request" }],
        [{ b: "Overtime request:" }, " a form in the ERP (see “Leaving early and staying late” and “Overtime”)."],
        [{ b: "Auto-flags:" }, ` a missing morning plan or EOD report is flagged to the immediate senior only. If the EOD is still not filed ${hoursWords(p.eodEscalateMinutes)} of office time later, it moves one level up, and so on up to the administrators.`],
        [{ b: "Requests:" }, ` every request goes to one senior: the senior on the client's allocation, or your reporting senior when you are not at a client. If it is not decided within ${hoursWords(p.requestEscalateMinutes)} of office time, it moves one level up. A salary advance request goes only to the administrators.`],
        [{ b: "Client's office closed:" }, " mark it with “Client office closed today” on the check-in card. Once approved the day is a paid client holiday, not leave; you may be given other work for the day instead. ", { link: "/app/attendance", text: "Attendance" }],
      ],
    },
    {
      key: "reporting", title: "Reporting on time",
      points: [
        ["Employees must report as scheduled. If you are going to be late, or have any issue, update it in the ERP ", { b: "before" }, " your reporting time. Do not wait for a senior to ask. ", { b: `At ${t(p.autoAbsentAt)} the ERP marks the employee Absent automatically, and attendance cannot be changed to Present after that` }, " — only an administrator can correct it, and every correction is recorded with its reason."],
        [{ b: "Forgot to mark, or could not mark (phone, location, network)?" }, " Send “Please mark my attendance” in the ERP with the time you reached. It goes to your immediate senior and moves one level up every half hour. ", { b: `Nobody can mark it after ${t(p.autoAbsentAt)}.` }, " ", { link: "/app/attendance?tab=requests&kind=MARK_ATTENDANCE", text: "Ask to mark my attendance" }],
        ["Attendance marked on request is allowed on ", { b: `${p.requestMarksPerMonth} days a month` }, ". Each day after that counts as a ", { b: "half day" }, `; a day not marked by ${t(p.autoAbsentAt)} is absent.`],
      ],
    },
    { key: "team-lead", title: "Team Lead reporting", points: [["It is mandatory to report to your Team Lead: the day's schedule in the morning, and the EOD report on old and new work."]] },
    {
      key: "timings", title: "Office timings and teams",
      points: [
        ["Every employee is in one of three teams. The team decides the working hours, and the ERP works out the day (and the salary) from it:"],
        [{ b: `${TEAM_WORDS.STANDARD}:` }, " office hours, ", { b: `${t(p.officeStart)} – ${t(p.officeEnd)}` }, ` (${hoursWords(officeLen)}).`],
        [{ b: `${TEAM_WORDS.ONSITE}:` }, " the client's timing — ", { b: `${hoursWords(p.onsiteRequiredMinutes)} from the client's opening time` }, ". The Team Lead sets the client and its opening time in the ERP."],
        [{ b: `${TEAM_WORDS.MULTI_CLIENT}:` }, ` on a day at the office, office hours (${hoursWords(officeLen)}); on a day marked in or marked out at a client, `, { b: hoursWords(p.multiClientSiteMinutes) }, " from the start of the day."],
        ["Grace period: ", { b: `${graceMin} minutes` }, ` (office: till ${t(p.reportingGraceUntil)}).`],
        ["Your team and your own hours are shown on your attendance page."],
      ],
    },
    {
      key: "late", title: "Late arrival",
      points: [
        [`Up to ${graceMin} minutes late: grace, no deduction.`],
        [`${n.lateGracePerMonth === 1 ? "One late arrival" : `${n.lateGracePerMonth} late arrivals`} per month ${n.lateGracePerMonth === 1 ? "is" : "are"} permitted as a warning, if there is a genuine reason and the Team Lead is informed in the ERP beforehand.`],
        [`Late by more than ${graceMin} minutes but less than ${veryLate}, `, { b: `on ${n.lateArrivalsPerHalfDay} days in a month:` }, " counted as a half day leave."],
        [`Late by more than ${veryLate}: counted as a half day leave.`],
        ["One half day leave means half of one day's salary is deducted."],
      ],
    },
    { key: "lunch", title: "Lunch", points: [[`Lunch is ${t(p.lunchStart)}–${t(p.lunchEnd)}. The Team Lead may shift it for urgent work, but lunch is never more than ${lunchLen} minutes.`]] },
    {
      key: "leaving", title: "Leaving early and staying late",
      points: [
        [`Leaving before the scheduled time needs the Team Lead's permission. Leaving before ${t(p.halfDayIfLeavingBefore)} counts as a half day leave (on another timing: ${halfDayGap} minutes before the end of your day).`],
        [`Staying after ${t(p.leavingGraceUntil)} needs the Team Lead's prior permission. The request must state `, { b: "what task is being done and why it cannot wait till tomorrow." }],
        ["The manager is answerable for any team member working late."],
        ["Unless it is very urgent, there is no need to stay in the office after hours."],
      ],
    },
    {
      key: "overtime", title: `Overtime (starts from ${otFrom})`,
      points: [
        ["Overtime is calculated on ", { b: "real time only" }, `, from ${otFrom} (on another timing: ${otGap + 1} minutes after the end of your day) to the actual leaving time recorded in the ERP. There are no half-day or full-day slabs.`],
        [`Overtime is paid at one day's salary for every ${hoursWords(n.overtimeMinutesPerDay)} on an office-length day; on a shorter day (for example ${hoursWords(p.multiClientSiteMinutes)}) in proportion to that day's hours.`],
        ["Overtime needs the Team Lead's prior approval (see “Leaving early and staying late”)."],
        ["It is counted only for approved requests in the ERP."],
      ],
    },
    {
      key: "leave", title: "Leave",
      points: [
        ["All leave is processed through the ", { b: "ERP only" }, ". Every employee must raise a leave request in the ERP, and the senior will approve or reject it there. Leave not requested in the ERP is not valid."],
        [`${n.paidLeavesPerMonth === 1 ? "One leave" : `${n.paidLeavesPerMonth} leaves`} per month ${n.paidLeavesPerMonth === 1 ? "is" : "are"} allowed, with intimation (requested before your reporting time).`],
        [`If no leave is taken in a month, ${n.noLeaveBonusDays} extra days are added to salary; each day of leave or absence taken in the month takes one day off it (one day of leave: ${Math.max(0, n.noLeaveBonusDays - 1)} extra day${n.noLeaveBonusDays - 1 === 1 ? "" : "s"}). Half days for late arrival or leaving early do not reduce it. It is added automatically in payroll when the month is complete.`],
        [`Leave without intimation (no request in the ERP) counts as ${n.unrequestedAbsenceDays === 2 ? "double" : `${n.unrequestedAbsenceDays} times`} absent.`],
        [`Planned leave must be requested in the ERP and approved by the senior at least ${p.plannedLeaveNoticeDays} days in advance. It also shows your dedication and commitment to the office.`],
        ["Sundays and office holidays that fall within a continuous leave period are counted as leave. For example, leave on Saturday and Monday makes Sunday a leave day too."],
      ],
    },
    {
      // Driver – Duty & Overtime Policy (client, 3 Dec 2026; shown here from 4 Dec 2026).
      key: "driver",
      title: "Driver – duty and overtime",
      points: [
        [{ b: "Regular duty hours:" }, ` ${hoursWords(driverDutyMin)} per day, from the usual reporting time of ${t(p.driverReportingTime)} (or the driver's own reporting time set on the attendance page).`],
        [{ b: "Overtime:" }, ` applicable after completion of the ${hoursWords(driverDutyMin)} of duty.`],
        [{ b: "Overtime rate:" }, " ", { b: `Rs. ${driverRate} per additional hour` }, `. ${driverStepText}`],
        ["The driver must record the daily ", { b: "check-in and check-out" }, " in the ERP. ", { link: "/app/attendance", text: "Attendance" }],
        ["Overtime is ", { b: "calculated automatically" }, ` from the actual working hours (check-in to check-out) exceeding ${hoursWords(driverDutyMin)}. No overtime request is needed; it is paid in Payroll.`],
        [{ b: "Admin time extension:" }, " if the driver reports late because of late-night duty or work assigned on the previous day, the Admin can extend or adjust the next day's reporting time."],
        ["The Admin can change the reporting time employee-wise, date by date. The adjusted time is shown in the attendance system, and the driver is ", { b: "not marked late" }, " against the revised reporting time."],
        ["Only ", { b: "Admin / Management" }, " can change a driver's reporting time. Every change keeps who made it, when and why."],
      ],
    },
  ];

  // What an administrator rewrote or added (4 Dec 2026): a rewritten built-in section replaces the text above,
  // new sections follow in their order; removed ones are hidden.
  const custom = await prisma.officeRuleSection.findMany({ where: { organizationId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
  const byKey = new Map(custom.map((c) => [c.key, c]));
  const merged: RuleSection[] = sections.map((sec) => {
    const o = byKey.get(sec.key);
    return o ? { key: sec.key, title: o.title, points: o.points.map(parseRuleLine), edited: true } : sec;
  });
  for (const c of custom) {
    if (!isCustomKey(c.key) || c.hidden) continue;
    merged.push({ key: c.key, title: c.title, points: c.points.map(parseRuleLine), custom: true });
  }

  return {
    firmName,
    sections: merged,
    year,
    holidays: holidays.map((h) => ({ id: h.id, name: h.name, date: h.holidayDate, past: toIsoDate(h.holidayDate) < todayIso })),
    declaration: "Every employee is expected to arrive on time, complete their work, leave at the scheduled time and enjoy their personal life.",
    updatedAt: p.updatedAt,
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A segment as HTML for the PDF (links become plain text: they only work inside the ERP). */
function segHtml(s: Seg): string {
  if (typeof s === "string") return esc(s);
  if ("b" in s) return `<strong>${esc(s.b)}</strong>`;
  return esc(s.text);
}

/** The rules as a printable page (A4), with the firm's letterhead, for the PDF download. */
export function rulesHtml(c: RulesContent, head: { name: string; tagline: string | null; lines: string[]; logo: string | null }, printedOn: string): string {
  const pts = (points: Seg[][]) => `<ul>${points.map((p) => `<li>${p.map(segHtml).join("")}</li>`).join("")}</ul>`;
  const holidays = c.holidays.length
    ? `<table><tbody>${c.holidays.map((h) => `<tr><td>${esc(h.name)}</td><td class="r">${esc(h.date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }))}</td></tr>`).join("")}</tbody></table>`
    : `<p class="muted">No office holidays have been set for ${c.year} yet. Sundays are always off.</p>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Leave, Timing and Office Decorum Rules — ${esc(c.firmName)}</title><style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #111827; font-size: 11.5px; line-height: 1.5; margin: 0; }
  .head { display: flex; align-items: center; gap: 14px; border-bottom: 2px solid #1f2937; padding-bottom: 10px; margin-bottom: 14px; }
  .logo { height: 56px; }
  .firm { font-size: 18px; font-weight: 700; }
  .tag, .site, .muted { color: #6b7280; font-size: 10.5px; }
  h1 { font-size: 17px; margin: 0 0 2px; }
  .sub { color: #6b7280; font-size: 10.5px; margin-bottom: 12px; }
  h2 { font-size: 13px; margin: 14px 0 4px; padding-bottom: 2px; border-bottom: 1px solid #e5e7eb; page-break-after: avoid; }
  ul { margin: 0; padding-left: 18px; }
  li { margin: 3px 0; page-break-inside: avoid; }
  table { border-collapse: collapse; width: 100%; }
  td { padding: 3px 4px; border-bottom: 1px solid #f3f4f6; }
  td.r { text-align: right; white-space: nowrap; }
  .sign { margin-top: 28px; display: flex; justify-content: space-between; font-size: 11px; }
  .sign div { border-top: 1px solid #9ca3af; padding-top: 4px; width: 42%; }
</style></head><body>
<div class="head">${head.logo ? `<img class="logo" src="${head.logo}" alt="">` : ""}<div><div class="firm">${esc(head.name)}</div>${head.tagline ? `<div class="tag">${esc(head.tagline)}</div>` : ""}${head.lines.map((l) => `<div class="site">${esc(l)}</div>`).join("")}</div></div>
<h1>Leave, Timing and Office Decorum — Rules and Regulations</h1>
<div class="sub">As applied by the ERP. Values as on ${esc(printedOn)}.</div>
${c.sections.map((s, i) => `<h2>${esc(sectionHeading(i, s.title))}</h2>${pts(s.points)}`).join("")}
<h2>Office holidays ${c.year}</h2>${holidays}
<p class="muted">Holidays and Sundays are not working days: nobody is marked absent, and they count as leave only inside a continuous leave.</p>
<h2>${c.sections.length + 1}. Declaration</h2><p>${esc(c.declaration)}</p>
<p>I have read and accept these rules.</p>
<div class="sign"><div>Employee name and signature</div><div>Date</div></div>
</body></html>`;
}
