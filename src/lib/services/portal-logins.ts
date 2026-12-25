import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zIsoDate, zOptionalText } from "@/lib/actions";
import { dateOnly, todayDateOnly } from "@/lib/dates";
import { can } from "@/lib/permissions";
import { CLIENT_ROW_PORTALS, LOGIN_STATUS, PORTAL_KEYS, PORTAL_LABELS, type PortalKey } from "@/lib/domain/tracker-registers";
import { encryptField } from "@/lib/security/encryption";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";

// Portal logins of a client (S.No. 214): one encrypted master copy in Client master, shown masked in every tracker.
// GST, Income Tax, TRACES and E-way bill stay on the client row; E-invoice, DGFT, MCA and Income Tax (TAN) and the
// check of every login (OK / password incorrect / not available) are in client_portal_logins.

/** Clients whose passwords this person may see: all with the right, else the ones they are allocated to (or lead). */
export async function mayRevealFor(ctx: AppContext, clientIds: string[]): Promise<Set<string>> {
  if (!clientIds.length || ctx.viewOnly || ctx.role === "CLIENT") return new Set();
  if (can(ctx, "clients.passwords")) return new Set(clientIds);
  const me = ctx.employee?.id;
  if (!me) return new Set();
  const today = todayDateOnly(ctx.organization.timezone);
  const rows = await prisma.teamAllocation.findMany({
    where: { organizationId: ctx.organization.id, clientId: { in: clientIds }, status: "ACTIVE", startDate: { lte: today }, AND: [{ OR: [{ endDate: null }, { endDate: { gte: today } }] }, { OR: [{ employeeId: me }, { reportsToEmployeeId: me }, { teamLeaderEmployeeId: me }] }] },
    select: { clientId: true },
  });
  return new Set(rows.map((r) => r.clientId));
}

export type LoginInfo = { portal: PortalKey; loginId: string | null; hasPassword: boolean; status: string | null; checkedOn: Date | null };

/** Login ID, whether a password is saved, and the last check — never the password itself. */
export async function loginInfo(clientIds: string[], portals: PortalKey[] = PORTAL_KEYS): Promise<Map<string, Record<string, LoginInfo>>> {
  const rows = clientIds.length ? await prisma.client.findMany({
    where: { id: { in: clientIds } },
    select: {
      id: true, gstUserId: true, incomeTaxUserId: true, tracesUserId: true, ewayBillUserId: true, gstPasswordEncrypted: true, incomeTaxPasswordEncrypted: true, tracesPasswordEncrypted: true, ewayBillPasswordEncrypted: true,
      portalLogins: { where: { portal: { in: portals } } },
    },
  }) : [];
  return new Map(rows.map((c) => {
    const row: Record<string, [string | null, string | null]> = { gst: [c.gstUserId, c.gstPasswordEncrypted], incomeTax: [c.incomeTaxUserId, c.incomeTaxPasswordEncrypted], traces: [c.tracesUserId, c.tracesPasswordEncrypted], ewayBill: [c.ewayBillUserId, c.ewayBillPasswordEncrypted] };
    return [c.id, Object.fromEntries(portals.map((portal) => {
      const x = c.portalLogins.find((l) => l.portal === portal);
      const [loginId, pw] = row[portal] ?? [x?.loginId ?? null, x?.passwordEncrypted ?? null];
      return [portal, { portal, loginId, hasPassword: !!pw, status: x?.status ?? null, checkedOn: x?.checkedOn ?? null }];
    }))];
  }));
}

export const portalSchema = z.object({
  loginId: zOptionalText(120), password: zOptionalText(200),
  status: z.enum(Object.keys(LOGIN_STATUS) as [string, ...string[]]).optional(), checkedOn: zIsoDate.optional(),
});

/** Saves the login of one portal (those who edit clients) and / or its check (also the allocated team). */
export async function savePortalLogin(ctx: AppContext, clientId: string, portal: PortalKey, v: z.infer<typeof portalSchema>) {
  const edit = can(ctx, "clients.edit");
  if (!edit && !(await mayRevealFor(ctx, [clientId])).has(clientId)) throw new BusinessRuleError("Only the team allocated to this client can update its logins.");
  const today = todayDateOnly(ctx.organization.timezone);
  const checkedOn = v.checkedOn ? dateOnly(v.checkedOn) : v.status ? today : null;
  if (checkedOn && checkedOn > today) throw new BusinessRuleError("The check date cannot be in the future.");
  await prisma.$transaction(async (tx) => {
    const onRow = (CLIENT_ROW_PORTALS as readonly string[]).includes(portal);
    if (edit && onRow) {
      await tx.client.update({ where: { id: clientId }, data: { [`${portal}UserId`]: v.loginId ?? null, ...(v.password ? { [`${portal}PasswordEncrypted`]: encryptField(v.password) } : {}) } });
    }
    const own = edit && !onRow ? { loginId: v.loginId ?? null, ...(v.password ? { passwordEncrypted: encryptField(v.password) } : {}) } : {};
    const check = v.status ? { status: v.status, checkedOn, checkedById: ctx.user.id } : {};
    await tx.clientPortalLogin.upsert({ where: { clientId_portal: { clientId, portal } }, create: { clientId, portal, ...own, ...check }, update: { ...own, ...check } });
    await audit(tx, ctx, "client.portal_login_saved", "client", clientId, { portal, passwordChanged: edit && !!v.password, status: v.status ?? null });
  });
  return `${PORTAL_LABELS[portal]} login saved.`;
}
