// Makes a view-only administrator login (sees everything an administrator sees, changes nothing), or gives an
// existing one a new password. It has no staff record on purpose: no attendance, plans, fines or payroll.
//   npx tsx scripts/view-only-login.ts <organizationId> <loginId> "<Name>" [--keep-password]
// Prints the temporary password once; the person sets their own at first sign-in (--keep-password: no change asked).
import Module from "node:module";
const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
(Module as unknown as { _load: unknown })._load = (r: string, ...a: unknown[]) => (r === "server-only" ? {} : load(r, ...a));
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

async function main() {
  const [org, loginRaw, name] = process.argv.slice(2);
  const login = loginRaw?.toLowerCase() ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(org ?? "") || !/^[a-z0-9_.]{3,40}$/.test(login) || !name) throw new Error('Usage: view-only-login <organizationId> <loginId> "<Name>"');
  const mustChange = !process.argv.includes("--keep-password");
  const { prisma } = await import("../src/lib/db");
  const { createCredentialUser, resetCredentialPassword, generateTemporaryPassword, placeholderEmail } = await import("../src/lib/services/accounts");
  const password = generateTemporaryPassword();
  const existing = await prisma.user.findFirst({ where: { username: login }, select: { id: true, memberships: { select: { id: true, organizationId: true, viewOnly: true } } } });
  if (existing && (existing.memberships.length !== 1 || existing.memberships[0].organizationId !== org || !existing.memberships[0].viewOnly)) throw new Error("That login ID belongs to someone else.");
  await prisma.$transaction(async (tx) => {
    let userId = existing?.id;
    if (userId) {
      await resetCredentialPassword(tx, userId, password);
      await tx.organizationMembership.update({ where: { id: existing!.memberships[0].id }, data: { mustChangePassword: mustChange } });
    } else {
      // ".invalid" is never mailed (src/lib/services/mailer.ts): this login has no mailbox.
      userId = (await createCredentialUser(tx, { name, email: placeholderEmail(login, org), username: login, password })).id;
      await tx.organizationMembership.create({ data: { organizationId: org, userId, role: "ADMIN", viewOnly: true, mustChangePassword: mustChange } });
    }
    await tx.auditLog.create({ data: { organizationId: org, actorUserId: null, action: existing ? "account.view_only_password_reset" : "account.view_only_created", entityType: "user", entityId: userId, metadata: { login, by: "operator script" } } });
  });
  console.log(`${existing ? "New password for" : "Created"} ${login}: ${password}`);
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
