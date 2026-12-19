import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate, zOptionalText } from "@/lib/actions";
import { addDays, dateOnly, formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { letterheadLines, safeLogo, type SlipFirm } from "@/lib/domain/salary-slip";
import { htmlToPdfs } from "@/lib/pdf";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { performExit } from "./ex-employees";
import { notifyEmployees, notifyRoles } from "./notifications";
import { firmLetterhead } from "./salary-slips";

// Resignation from the ERP (tracker S.No. 190, 18 Dec 2026): a staff member applies with the date of resignation,
// the last working day asked for and the reason; an administrator (Owner / Admin, or whoever may manage
// employees) approves it — keeping or changing the last working day — or rejects it. On approval the employee
// record carries the exit (Resigned, last working day) and the acceptance / relieving letter can be downloaded
// on the letterhead. The person keeps working and signing in until the last working day; the next day the ERP
// moves them to Ex-Employees (sign-in off, client allocations ended) by itself.

export const RESIGNATION_STATUS = { PENDING: "Waiting for approval", APPROVED: "Accepted", REJECTED: "Not accepted", WITHDRAWN: "Withdrawn" } as const;

export const applySchema = z.object({ resignedOn: zIsoDate, lastWorkingDay: zIsoDate, reason: z.string({ error: "Give the reason" }).trim().min(3, "Give the reason").max(2000) });
export const decideSchema = z.object({ decision: z.enum(["approve", "reject"]), lastWorkingDay: zIsoDate.optional(), note: zOptionalText(1000) });

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
export const canDecideResignations = (ctx: AppContext) => can(ctx, "employees.manage");

export async function applyResignation(ctx: AppContext, v: z.infer<typeof applySchema>) {
  const me = ctx.employee;
  if (!me) throw new BusinessRuleError("Only staff with an employee record can apply for resignation.");
  if (ctx.role === "OWNER") throw new BusinessRuleError("The owner cannot resign from the ERP.");
  const resigned = dateOnly(v.resignedOn), last = dateOnly(v.lastWorkingDay);
  const today = todayDateOnly(ctx.organization.timezone);
  if (resigned > today) throw new BusinessRuleError("The date of resignation cannot be in the future.");
  if (resigned < addDays(today, -30)) throw new BusinessRuleError("The date of resignation is too far back.");
  if (last < resigned) throw new BusinessRuleError("The last working day cannot be before the date of resignation.");
  if (last > addDays(today, 365)) throw new BusinessRuleError("The last working day is too far ahead.");
  const open = await prisma.resignation.findFirst({ where: { employeeId: me.id, status: { in: ["PENDING", "APPROVED"] }, exitedAt: null }, select: { status: true } });
  if (open) throw new BusinessRuleError(open.status === "PENDING" ? "Your resignation is already waiting for approval." : "Your resignation is already accepted.");
  await prisma.$transaction(async (tx) => {
    const r = await tx.resignation.create({ data: { organizationId: ctx.organization.id, employeeId: me.id, resignedOn: resigned, lastWorkingDay: last, reason: v.reason } });
    await audit(tx, ctx, "resignation.applied", "resignation", r.id, { lastWorkingDay: v.lastWorkingDay });
    await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], {
      type: "resignation.applied", title: `Resignation: ${nameOf(me)}`, body: `Last working day asked: ${formatDate(last)}. ${v.reason.slice(0, 160)}`, link: "/app/notifications?tab=requests",
    }, ctx.user.id);
  });
}

export async function withdrawResignation(ctx: AppContext, id: string) {
  const r = await prisma.resignation.findFirst({ where: { id, organizationId: ctx.organization.id, employeeId: ctx.employee?.id ?? "-" } });
  if (!r) throw new BusinessRuleError("Resignation not found.");
  if (r.status !== "PENDING") throw new BusinessRuleError("Only a resignation still waiting for approval can be withdrawn. Talk to the administrator.");
  await prisma.$transaction(async (tx) => {
    await tx.resignation.update({ where: { id: r.id }, data: { status: "WITHDRAWN" } });
    await audit(tx, ctx, "resignation.withdrawn", "resignation", r.id);
  });
}

export async function decideResignation(ctx: AppContext, id: string, v: z.infer<typeof decideSchema>) {
  if (!canDecideResignations(ctx)) throw new BusinessRuleError("Only an administrator can decide a resignation.");
  const r = await prisma.resignation.findFirst({
    where: { id, organizationId: ctx.organization.id },
    include: { employee: { select: { id: true, firstName: true, lastName: true, dateOfJoining: true, employmentStatus: true, membership: { select: { id: true, userId: true, role: true } } } } },
  });
  if (!r) throw new BusinessRuleError("Resignation not found.");
  if (r.status !== "PENDING") throw new BusinessRuleError("This resignation is already decided.");
  if (r.employee.membership?.userId === ctx.user.id) throw new BusinessRuleError("You cannot decide your own resignation.");
  if (v.decision === "reject" && !v.note) throw new BusinessRuleError("Give the reason for not accepting.");
  const last = v.lastWorkingDay ? dateOnly(v.lastWorkingDay) : r.lastWorkingDay;
  if (last < r.resignedOn) throw new BusinessRuleError("The last working day cannot be before the date of resignation.");
  if (r.employee.dateOfJoining && last < r.employee.dateOfJoining) throw new BusinessRuleError("The last working day cannot be before the date of joining.");
  const approve = v.decision === "approve";
  await prisma.$transaction(async (tx) => {
    await tx.resignation.update({ where: { id: r.id }, data: { status: approve ? "APPROVED" : "REJECTED", lastWorkingDay: last, decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: v.note ?? null } });
    // The employee record shows the exit to come (status stays Active until the last working day has passed).
    if (approve) await tx.employee.update({ where: { id: r.employeeId }, data: { exitDate: last, exitType: "RESIGNED", exitReason: r.reason } });
    await audit(tx, ctx, approve ? "resignation.approved" : "resignation.rejected", "resignation", r.id, { lastWorkingDay: toIsoDate(last) });
    await notifyEmployees(tx, ctx.organization.id, [r.employeeId], {
      type: "resignation.decided",
      title: approve ? `Your resignation is accepted: last working day ${formatDate(last)}` : "Your resignation is not accepted",
      body: v.note ?? (approve ? "Your acceptance / relieving letter is ready to download." : undefined),
      link: "/app/resignation",
    });
  });
  // Last working day already past: the exit is done at once.
  if (approve && last < todayDateOnly(ctx.organization.timezone)) await completeOne(r.id);
}

/** Approved resignations whose last working day has passed: the person moves to Ex-Employees. */
export async function completeDueResignations(): Promise<number> {
  const due = await prisma.resignation.findMany({ where: { status: "APPROVED", exitedAt: null }, select: { id: true, lastWorkingDay: true, organization: { select: { timezone: true } } }, take: 200 });
  let n = 0;
  for (const r of due) {
    if (r.lastWorkingDay < todayDateOnly(r.organization.timezone)) { await completeOne(r.id); n++; }
  }
  return n;
}

async function completeOne(id: string) {
  const r = await prisma.resignation.findUnique({
    where: { id },
    include: { employee: { select: { id: true, firstName: true, lastName: true, employmentStatus: true, membership: { select: { id: true, userId: true } } } } },
  });
  if (!r || r.exitedAt) return;
  if (r.employee.employmentStatus !== "EXITED") {
    await performExit(r.organizationId, r.decidedById, r.employee, { exitType: "RESIGNED", exitDate: toIsoDate(r.lastWorkingDay), exitReason: r.reason });
  }
  await prisma.resignation.update({ where: { id: r.id }, data: { exitedAt: new Date() } });
}

/** The person's own resignations, newest first. */
export function myResignations(ctx: AppContext) {
  if (!ctx.employee) return Promise.resolve([]);
  return prisma.resignation.findMany({ where: { employeeId: ctx.employee.id }, orderBy: { createdAt: "desc" }, take: 10, include: { decidedBy: { select: { name: true } } } });
}

/** Every resignation of the firm (administrators): waiting ones first. */
export function firmResignations(ctx: AppContext, onlyPending = false) {
  if (!canDecideResignations(ctx)) return Promise.resolve([]);
  return prisma.resignation.findMany({
    where: { organizationId: ctx.organization.id, ...(onlyPending ? { status: "PENDING" } : {}) },
    orderBy: [{ status: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: { employee: { select: { id: true, firstName: true, lastName: true, designation: { select: { name: true } } } }, decidedBy: { select: { name: true } } },
  });
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const longDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export type LetterInput = {
  firm: SlipFirm; letterDate: Date; name: string; code: string | null; designation: string | null; department: string | null;
  joined: Date | null; resignedOn: Date; lastWorkingDay: Date; signatory: string | null; relieved: boolean;
};

/** Acceptance of resignation / relieving letter (A4, on the letterhead). Exported for tests. */
export function resignationLetterHtml(i: LetterInput): string {
  const f = i.firm;
  const logo = safeLogo(f.logo);
  const role = [i.designation, i.department].filter(Boolean).join(", ");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${i.relieved ? "Relieving letter" : "Acceptance of resignation"} – ${esc(i.name)}</title>
<style>
  @page { size: A4; }
  body { margin: 0; font-family: "DejaVu Sans", "Segoe UI", Arial, sans-serif; color: #1f2937; font-size: 12.5px; line-height: 1.6; }
  .head { display: flex; align-items: center; gap: 14px; border-bottom: 3px solid #1f3a5f; padding-bottom: 8px; }
  .logo { width: 96px; max-height: 72px; object-fit: contain; }
  .firm { font-size: 22px; font-weight: 700; color: #1f3a5f; line-height: 1.15; }
  .tag { font-size: 12.5px; font-weight: 700; color: #334155; } .site { color: #6b7280; font-size: 11px; }
  .meta { display: flex; justify-content: space-between; margin-top: 22px; }
  h1 { text-align: center; font-size: 15px; letter-spacing: 1px; color: #1f3a5f; text-decoration: underline; margin: 26px 0 18px; }
  p { margin: 0 0 12px; } .sign { margin-top: 56px; }
</style></head><body>
<div class="head">${logo ? `<img class="logo" src="${logo}" alt="">` : ""}<div><div class="firm">${esc(f.name)}</div>${f.tagline ? `<div class="tag">${esc(f.tagline)}</div>` : ""}${letterheadLines(f).map((l) => `<div class="site">${esc(l)}</div>`).join("")}</div></div>
<div class="meta"><div>To,<br><b>${esc(i.name)}</b>${i.code ? `<br>Employee No. ${esc(i.code)}` : ""}${role ? `<br>${esc(role)}` : ""}</div><div>Date: ${esc(longDate(i.letterDate))}</div></div>
<h1>${i.relieved ? "RELIEVING LETTER" : "ACCEPTANCE OF RESIGNATION"}</h1>
<p>Dear ${esc(i.name)},</p>
<p>This is with reference to your resignation dated <b>${esc(longDate(i.resignedOn))}</b>. We accept your resignation, and your last working day with ${esc(f.name)} ${i.relieved ? "was" : "will be"} <b>${esc(longDate(i.lastWorkingDay))}</b>.</p>
${i.relieved ? `<p>You are relieved from your duties with effect from the close of working hours on ${esc(longDate(i.lastWorkingDay))}.${i.joined ? ` You worked with us from ${esc(longDate(i.joined))} to ${esc(longDate(i.lastWorkingDay))}${role ? ` as ${esc(role)}` : ""}.` : ""}</p>` : `<p>Please hand over your work, files, client records and the office assets in your care before your last working day. Your full and final settlement will be made as per the firm's policy after the handover.</p>`}
<p>We thank you for your contribution and wish you success in your future endeavours.</p>
<div class="sign">For <b>${esc(f.name)}</b><br><br><br>${esc(i.signatory ?? "Authorised Signatory")}<br>Authorised Signatory</div>
</body></html>`;
}

/** The letter as a PDF: the person themself, or an administrator. Null when not accepted / not allowed. */
export async function resignationLetterPdf(ctx: AppContext, id: string) {
  const r = await prisma.resignation.findFirst({
    where: { id, organizationId: ctx.organization.id, status: "APPROVED" },
    include: {
      employee: { select: { id: true, firstName: true, lastName: true, permanentEmployeeCode: true, temporaryEmployeeCode: true, dateOfJoining: true, designation: { select: { name: true } }, department: { select: { name: true } } } },
      decidedBy: { select: { name: true } },
    },
  });
  if (!r || (r.employeeId !== ctx.employee?.id && !canDecideResignations(ctx))) return null;
  const today = todayDateOnly(ctx.organization.timezone);
  const relieved = r.lastWorkingDay < today;
  const html = resignationLetterHtml({
    firm: await firmLetterhead(ctx.organization.id), letterDate: relieved ? r.lastWorkingDay : r.decidedAt ? dateOnly(toIsoDate(r.decidedAt)) : today,
    name: nameOf(r.employee), code: r.employee.permanentEmployeeCode ?? r.employee.temporaryEmployeeCode, designation: r.employee.designation?.name ?? null,
    department: r.employee.department?.name ?? null, joined: r.employee.dateOfJoining, resignedOn: r.resignedOn, lastWorkingDay: r.lastWorkingDay,
    signatory: r.decidedBy?.name ?? null, relieved,
  });
  const [pdf] = await htmlToPdfs([html], { margin: "16mm" });
  return { pdf, fileName: `${relieved ? "Relieving-letter" : "Resignation-acceptance"}-${nameOf(r.employee).replace(/[^A-Za-z0-9]+/g, "-")}.pdf` };
}
