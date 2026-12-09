import "server-only";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { clientScope } from "@/lib/services/clients";
import type { ClientLoginsBlock } from "./blocks";
import { QueryError } from "./db-query";
import { clientNameWhere, mayUseClientFiles } from "./client-files";
import { ALL_PORTALS, PORTAL_LABELS, portalsFor, type ComplianceRef, type PortalKey } from "./portal-match";

// Client portal logins for the assistant (9 Dec 2026). Client: "when the user asks about a particular
// compliance, retrieve that client's ID and password and show them in the response."
//
// The model learns the client, the portal and the user ID, and only WHETHER a password is saved. The
// password itself goes from the ERP to the card in the browser (revealClientPasswordAction: needs the
// "clients.passwords" right and the client in the person's reach, and logs every view). So passwords
// never leave for the AI provider and are never stored in the chat history.

const MAX_CLIENTS = 6;

/** Who may look up logins at all: anyone who may open clients (as on the client page, user IDs are shown to them). */
export const mayUseClientLogins = (ctx: AppContext) => mayUseClientFiles(ctx);

const SELECT = {
  id: true, tradeName: true, legalName: true, clientCode: true, pan: true, departments: true,
  gstUserId: true, gstPasswordEncrypted: true, incomeTaxUserId: true, incomeTaxPasswordEncrypted: true,
  tracesUserId: true, tracesPasswordEncrypted: true, ewayBillUserId: true, ewayBillPasswordEncrypted: true,
  gstRegistrations: { select: { gstin: true, state: true } },
  compliances: { select: { item: { select: { code: true, name: true } } } },
} as const;

type Row = Awaited<ReturnType<typeof load>>[number];

function load(ctx: AppContext, where: object, take: number) {
  return prisma.client.findMany({ where: { AND: [clientScope(ctx), where] }, orderBy: { tradeName: "asc" }, take, select: SELECT });
}

function loginsOf(c: Row, portals: PortalKey[]) {
  const saved: Record<PortalKey, [string | null, string | null]> = {
    gst: [c.gstUserId, c.gstPasswordEncrypted], incomeTax: [c.incomeTaxUserId, c.incomeTaxPasswordEncrypted],
    traces: [c.tracesUserId, c.tracesPasswordEncrypted], ewayBill: [c.ewayBillUserId, c.ewayBillPasswordEncrypted],
  };
  return portals.map((p) => ({ portal: p, label: PORTAL_LABELS[p], userId: saved[p][0]?.trim() || null, hasPassword: !!saved[p][1] }));
}

/**
 * Looks up a client's portal login(s) for a compliance / portal and (show) returns the login card.
 * Several clients matching → their names, so the model asks which one (no card).
 */
export async function findClientLogins(ctx: AppContext, args: Record<string, unknown>): Promise<{ result: Record<string, unknown>; block?: ClientLoginsBlock }> {
  if (!mayUseClientLogins(ctx)) throw new QueryError("No access to clients.");
  const clientQ = typeof args.client === "string" ? args.client.trim().slice(0, 120) : "";
  const about = typeof args.compliance === "string" ? args.compliance.trim().slice(0, 120) : "";
  const show = args.show !== false;
  if (!clientQ) throw new QueryError("client is required: the client's name, code or PAN. If the user did not say which client, ask them.");

  const list: ComplianceRef[] = (await prisma.complianceItem.findMany({
    where: { isActive: true, OR: [{ organizationId: null }, { organizationId: ctx.organization.id }] },
    orderBy: { sortOrder: "asc" },
    select: { code: true, name: true, department: true },
  }));
  const match = portalsFor(about, list);
  const seePasswords = can(ctx, "clients.passwords");

  const { exact, close } = clientNameWhere(clientQ);
  let clients = await load(ctx, exact, MAX_CLIENTS + 1);
  if (!clients.length) clients = await load(ctx, close, 15);
  if (!clients.length) return { result: { client: clientQ, found: false, note: `No client matching "${clientQ}" that this user can open. Ask for the exact client name (or code / PAN).` } };
  if (clients.length > MAX_CLIENTS || (clients.length > 1 && !args.allMatching)) {
    return {
      result: {
        client: clientQ, found: false,
        note: `${clients.length}${clients.length > 6 ? "+" : ""} clients match "${clientQ}". Ask which one (names below); no logins were shown. If the user wants all of them (e.g. a group), call again with allMatching: true.`,
        clients: clients.slice(0, 15).map((c) => ({ name: c.tradeName, legalName: c.legalName, code: c.clientCode })),
      },
    };
  }

  if (match.noLoginKept) {
    return {
      result: {
        clients: clients.map((c) => c.tradeName),
        understoodAs: match.understood,
        logins: "none kept",
        note: `The ERP keeps only GST, Income Tax, TRACES and E-way bill logins for a client; there is no ${match.noLoginKept} portal login to show. Say so in one sentence (no card was shown).`,
      },
    };
  }

  const askedAll = match.portals.length === ALL_PORTALS.length;
  const rows = clients.map((c) => {
    let logins = loginsOf(c, match.portals);
    // "All logins": only the portals with something saved (the rest are named as not saved).
    const notSaved = logins.filter((l) => !l.userId && !l.hasPassword).map((l) => l.label);
    if (askedAll) logins = logins.filter((l) => l.userId || l.hasPassword);
    const applies = match.compliance ? c.compliances.some((x) => x.item.code === match.compliance!.code || x.item.name === match.compliance!.name) : null;
    return { c, logins, notSaved, applies };
  });

  const result = {
    understoodAs: match.understood ?? "all portal logins",
    passwordsVisibleToThisUser: seePasswords,
    clients: rows.map(({ c, logins, notSaved, applies }) => ({
      client: c.tradeName,
      code: c.clientCode,
      departments: c.departments,
      ...(c.gstRegistrations.length > 1 ? { gstins: c.gstRegistrations.map((g) => `${g.gstin}${g.state ? ` (${g.state})` : ""}`) } : {}),
      ...(applies === false ? { complianceNotListedForClient: `${match.compliance!.name} is not in this client's compliance list (it may still apply).` } : {}),
      logins: logins.map((l) => ({
        portal: l.label,
        userId: l.userId ?? "not saved",
        password: !l.hasPassword ? "not saved" : seePasswords ? (show ? "saved — shown to the user in the login card (you cannot see it)" : "saved") : "saved, but this user has no right to see passwords",
      })),
      ...(notSaved.length ? { notSaved } : {}),
    })),
    shownAsCard: show && rows.some((r) => r.logins.length > 0),
    whereToAdd: "Missing logins are added on the client's page: Clients → the client → Details → portal logins.",
    ...(!seePasswords ? { rightNote: "Passwords are shown only to people an administrator allows (Employees → the person → Module access & extra rights → \"See client portal passwords\")." } : {}),
  };

  if (!result.shownAsCard) return { result };
  const block: ClientLoginsBlock = {
    type: "client_logins",
    createdAt: new Date().toISOString(),
    canSeePasswords: seePasswords,
    ...(match.understood ? { about: match.understood } : {}),
    clients: rows.filter((r) => r.logins.length).map(({ c, logins }) => ({ clientId: c.id, client: c.tradeName, code: c.clientCode ?? "", logins })),
    // A login asked for by name stays in the card as "not saved"; for "all logins" the missing ones are named here.
    ...(askedAll && rows.some((r) => r.notSaved.length) ? { note: rows.filter((r) => r.notSaved.length).map((r) => `${rows.length > 1 ? `${r.c.tradeName}: ` : ""}no ${r.notSaved.join(" / ")} login saved`).join(" · ") } : {}),
  };
  return { result, block };
}
