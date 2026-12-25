"use server";

import { forgetAttendanceOnly } from "@/lib/services/attendance-only";
import { can } from "@/lib/permissions";
import { teamOfDepartment } from "@/lib/domain/staff-departments";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { isoDateInTz } from "@/lib/dates";
import { audit } from "@/lib/services/audit";
import {
  createEmployeeLogin,
  createEmployeeSchema,
  decideOnboarding,
  decisionSchema,
  onboardingSchema,
  issueEmployeePasswordLink,
  resendInvitation,
  saveOnboarding,
} from "@/lib/services/employees";
import type { MailResult } from "@/lib/services/mailer";
import { isGrantable, MODULES, REVOCABLE_RIGHTS, type ModuleKey } from "@/lib/permissions";
import { exitSchema, moveToExEmployee, restoreEmployee } from "@/lib/services/ex-employees";

const mailNote = (m: MailResult, to: string) =>
  m.status === "SENT" ? `An email was sent to ${to}.` : m.status === "SKIPPED" ? `No email sent to ${to} (test address).` : `The email to ${to} could NOT be sent (${m.error}). Use “Resend invitation” once email works.`;

export async function createEmployeeAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(createEmployeeSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("employees.invite");
    const r = await createEmployeeLogin(ctx, parsed.data);
    revalidatePath("/app/employees");
    return { ok: r.mail.status !== "FAILED", message: `Invitation created. ${mailNote(r.mail, r.email)}` };
  });
}

/** Self-service onboarding (the signed-in employee) — no capability needed. */
export async function saveMyOnboardingAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(onboardingSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext();
    if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
    await saveOnboarding(ctx, ctx.employee.id, parsed.data, fd);
    revalidatePath("/app/onboarding");
    return { ok: true, message: parsed.data.submit ? "Submitted for approval." : "Saved." };
  });
}

export async function saveEmployeeDetailsAction(employeeId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(onboardingSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("employees.manage");
    await saveOnboarding(ctx, employeeId, { ...parsed.data, submit: false }, fd);
    revalidatePath(`/app/employees/${employeeId}`);
    return { ok: true, message: "Saved." };
  });
}

export async function decideOnboardingAction(employeeId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(decisionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("employees.approve");
    const mail = await decideOnboarding(ctx, employeeId, parsed.data);
    revalidatePath(`/app/employees/${employeeId}`);
    revalidatePath("/app/employees");
    const what = { APPROVE: "Approved", REJECT: "Rejected", HOLD: "Put on hold" }[parsed.data.decision];
    return { ok: true, message: `${what}. ${mail.status === "SENT" ? "The staff member was emailed." : mail.status === "FAILED" ? `The email could not be sent (${mail.error}).` : "No email sent (test address)."}` };
  });
}

export async function resetPasswordAction(employeeId: string, _p: ActionState): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("employees.manage");
    const r = await issueEmployeePasswordLink(ctx, employeeId);
    return { ok: true, message: `Reset link for ${r.loginId} (single use, valid ${r.expiresInHours} hours — share privately): ${r.url}` };
  });
}

export async function resendInvitationAction(employeeId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("employees.invite");
    const mail = await resendInvitation(ctx, employeeId);
    revalidatePath(`/app/employees/${employeeId}`);
    if (mail.status === "FAILED") return { ok: false, message: `The email could not be sent: ${mail.error}` };
    return { ok: true, message: mail.status === "SENT" ? "A new temporary password was emailed." : "New temporary password created (test address: not emailed)." };
  });
}

const accessSchema = z.object({
  role: z.enum(["STAFF", "SENIOR", "MANAGER", "ADMIN"]),
  status: z.enum(["ACTIVE", "DISABLED"]),
  designationId: z.uuid().optional(),
  departmentId: z.uuid().optional(),
  employmentStatus: z.enum(["PROBATION", "ACTIVE"], "Use “Move to Ex-Employee” for someone who has left"),
  attendanceProfile: z.enum(["STANDARD", "ONSITE", "MULTI_CLIENT", "DRIVER"], "Choose the team"),
  "managerIds[]": z.array(z.uuid()).default([]),
});

export async function updateAccessAction(employeeId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(accessSchema, fd);
  if (!parsed.success) return parsed.state;
  const v = parsed.data;
  return safeAction(async () => {
    const ctx = await actionContext("employees.manage");
    const emp = await prisma.employee.findFirst({ where: { id: employeeId, organizationId: ctx.organization.id }, select: { id: true, employmentStatus: true, attendanceProfile: true, departmentId: true } });
    if (!emp) throw new BusinessRuleError("Employee not found.");
    // Staff departments (3 Dec 2026): four of them decide the team; only an administrator makes someone a driver.
    const dept = v.departmentId ? await prisma.department.findFirst({ where: { id: v.departmentId, organizationId: ctx.organization.id }, select: { name: true, forStaff: true } }) : null;
    if (v.departmentId && !dept) throw new BusinessRuleError("Department not found.");
    if (dept && !dept.forStaff && v.departmentId !== emp.departmentId) throw new BusinessRuleError("Choose one of the staff departments.");
    const deptTeam = dept?.forStaff ? teamOfDepartment(dept.name) : null;
    if (deptTeam) v.attendanceProfile = deptTeam;
    if ((v.attendanceProfile === "DRIVER") !== (emp.attendanceProfile === "DRIVER") && !can(ctx, "attendance.reporting_time")) {
      throw new BusinessRuleError("Only an administrator can make someone a driver or change a driver's team.");
    }
    if (emp.employmentStatus === "EXITED") throw new BusinessRuleError("This person is an Ex-Employee. Bring them back first.");
    const managers = v["managerIds[]"].filter((m) => m !== employeeId);
    const valid = await prisma.employee.count({ where: { id: { in: managers }, organizationId: ctx.organization.id } });
    if (valid !== managers.length) throw new BusinessRuleError("Invalid manager selection.");
    await prisma.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id: emp.id },
        data: {
          designationId: v.designationId ?? null,
          departmentId: v.departmentId ?? null,
          employmentStatus: v.employmentStatus,
          attendanceProfile: v.attendanceProfile,
        },
      });
      const m = await tx.organizationMembership.findFirst({ where: { employeeId: emp.id, organizationId: ctx.organization.id } });
      if (m) {
        if (m.role === "OWNER") throw new BusinessRuleError("The owner's role cannot be changed here.");
        // No self-escalation or self-lockout: another administrator must change your own role or status.
        if (m.userId === ctx.user.id && (m.role !== v.role || m.status !== v.status)) {
          throw new BusinessRuleError("You cannot change your own role or access status. Ask another administrator.");
        }
        await tx.organizationMembership.update({ where: { id: m.id }, data: { role: v.role, status: v.status } });
        if (v.status === "DISABLED") await tx.session.deleteMany({ where: { userId: m.userId } });
      }
      // "Whom to report" — multi-select; replace the set.
      await tx.employeeReportingRelationship.deleteMany({ where: { employeeId: emp.id, managerId: { notIn: managers } } });
      for (const [i, managerId] of managers.entries()) {
        await tx.employeeReportingRelationship.upsert({
          where: { employeeId_managerId: { employeeId: emp.id, managerId } },
          update: { isPrimary: i === 0 },
          create: { employeeId: emp.id, managerId, isPrimary: i === 0 },
        });
      }
      await audit(tx, ctx, "employee.access_updated", "employee", emp.id, { role: v.role, status: v.status });
    });
    revalidatePath(`/app/employees/${employeeId}`);
    return { ok: true, message: "Saved." };
  });
}

const rightsSchema = z.object({
  "rights[]": z.array(z.string()).default([]),
  moduleAccess: z.enum(["FULL", "CUSTOM"]),
  "modules[]": z.array(z.string()).default([]),
  /** Role rights listed in the form (switchable off), and the ones left ticked. */
  "revocable[]": z.array(z.string()).default([]),
  "keep[]": z.array(z.string()).default([]),
});

/** Extra rights and module access for one person. Only the owner and administrators can change these. */
export async function updateRightsAction(employeeId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(rightsSchema, fd);
  if (!parsed.success) return parsed.state;
  const v = parsed.data;
  return safeAction(async () => {
    const ctx = await actionContext("access.manage");
    const m = await prisma.organizationMembership.findFirst({ where: { employeeId, organizationId: ctx.organization.id }, select: { id: true, role: true, userId: true, revokedCapabilities: true } });
    if (!m) throw new BusinessRuleError("This person has no login yet.");
    // "Upload resumes" (Careers) and other role rights that can be switched off per person (8 Dec 2026).
    const listed = new Set(v["revocable[]"].filter((c) => (REVOCABLE_RIGHTS as readonly string[]).includes(c)));
    const keep = new Set(v["keep[]"]);
    const revoked = [...new Set([...m.revokedCapabilities.filter((c) => !listed.has(c)), ...[...listed].filter((c) => !keep.has(c))])];
    const today = isoDateInTz(new Date(), ctx.organization.timezone);
    if (m.role === "OWNER") throw new BusinessRuleError("The owner always has full access.");
    if (m.userId === ctx.user.id) throw new BusinessRuleError("You cannot change your own rights. Ask another administrator.");
    const rights = [...new Set(v["rights[]"])].filter(isGrantable);
    // Temporary rights: "Until" date per right (blank = permanent). Removed automatically after that day.
    const until: Record<string, string> = {};
    for (const c of rights) {
      const d = fd.get(`until.${c}`);
      if (typeof d !== "string" || !d) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BusinessRuleError("Enter the end date as a date.");
      if (d < today) throw new BusinessRuleError("An end date for a temporary right cannot be in the past.");
      until[c] = d;
    }
    const modules = [...new Set(v["modules[]"])].filter((k): k is ModuleKey => k in MODULES);
    const restricted = v.moduleAccess === "CUSTOM";
    if (restricted && modules.length === 0) throw new BusinessRuleError("Tick at least one module, or choose “Everything their role allows”.");
    await prisma.$transaction(async (tx) => {
      await tx.organizationMembership.update({
        where: { id: m.id },
        data: { grantedCapabilities: rights, grantExpiries: until, moduleRestricted: restricted, allowedModules: restricted ? modules : [], revokedCapabilities: revoked },
      });
      await audit(tx, ctx, "employee.rights_updated", "employee", employeeId, { rights, until, moduleRestricted: restricted, modules: restricted ? modules : [], revoked });
    });
    forgetAttendanceOnly(ctx.organization.id);
    revalidatePath(`/app/employees/${employeeId}`);
    const temp = Object.keys(until).length;
    return { ok: true, message: temp ? `Rights updated. ${temp} temporary right${temp > 1 ? "s end" : " ends"} automatically after the date given.` : "Rights updated." };
  });
}

export async function moveToExEmployeeAction(employeeId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(exitSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("employees.manage");
    const r = await moveToExEmployee(ctx, employeeId, parsed.data);
    revalidatePath(`/app/employees/${employeeId}`);
    revalidatePath("/app/employees");
    return { ok: true, message: `${r.name} moved to Ex-Employees. Sign-in is disabled${r.allocationsEnded ? ` and ${r.allocationsEnded} client allocation${r.allocationsEnded > 1 ? "s" : ""} ended` : ""}.${r.assetsHeld ? ` ${r.assetsHeld} office asset${r.assetsHeld > 1 ? "s are" : " is"} still with them: take ${r.assetsHeld > 1 ? "them" : "it"} back under Assets.` : ""}` };
  });
}

export async function restoreEmployeeAction(employeeId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("employees.manage");
    await restoreEmployee(ctx, employeeId);
    revalidatePath(`/app/employees/${employeeId}`);
    revalidatePath("/app/employees");
    return { ok: true, message: "Brought back as an active employee. Sign-in is allowed again." };
  });
}
