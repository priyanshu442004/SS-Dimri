// Opening list of the utility bill tracker (client, 3 Dec 2026: "import the attached tracker as the opening
// list"): reads the "Bills Master" sheet of SSDA_Due_Date_Reminder.xlsx (or our template) and adds every bill
// not already in the tracker. Bills with no date yet (IGL every 45 days) are added as "Due date needed".
// Rows without an Owner get the firm owner. Maker / Checker are matched by name ("Ginish" → Ginish Anand).
// Usage: npx tsx scripts/utility-bills-import.ts <organization id> <file.xlsx> [--apply]
// Without --apply it only prints what it would do.
import { readFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";
import { billKey, internalDueOf, mapBillHeaders, readBillRow } from "../src/lib/domain/utility-bills";
import { readFirstSheetNumbered } from "../src/lib/xlsx";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });

async function main() {
  const apply = process.argv.includes("--apply");
  const [orgId, file] = process.argv.slice(2).filter((a) => a !== "--apply");
  if (!orgId || !file) throw new Error("Usage: <organization id> <file.xlsx> [--apply]");
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { id: true, timezone: true, tradeName: true } });
  const rows = readFirstSheetNumbered(new Uint8Array(readFileSync(file)), /bills master/i);
  let h = -1;
  let map: Record<string, number> | null = null;
  for (let i = 0; i < Math.min(rows.length, 15) && !map; i++) { map = mapBillHeaders(rows[i].cells); if (map) h = i; }
  if (!map) throw new Error("Headings not found");
  const todayIso = new Intl.DateTimeFormat("en-CA", { timeZone: org.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const today = new Date(`${todayIso}T00:00:00.000Z`);

  const [employees, existing, owner] = await Promise.all([
    prisma.employee.findMany({ where: { organizationId: orgId, employmentStatus: { not: "EXITED" } }, select: { id: true, firstName: true, lastName: true } }),
    prisma.utilityBill.findMany({ where: { organizationId: orgId }, select: { name: true, accountNumber: true } }).catch((e) => { if (apply) throw e; console.warn("(utility_bills table not there yet: run the migration first)"); return []; }),
    prisma.organizationMembership.findFirst({ where: { organizationId: orgId, role: "OWNER", status: "ACTIVE", employeeId: { not: null } }, select: { employeeId: true, user: { select: { name: true } } } }),
  ]);
  const nm = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
  const find = (t: string) => {
    const k = t.trim().toLowerCase();
    const hits = employees.filter((e) => nm(e).toLowerCase() === k || e.firstName.trim().toLowerCase() === k);
    if (hits.length !== 1) throw new Error(`"${t}" matches ${hits.length} people`);
    return hits[0];
  };
  const taken = new Set(existing.map((b) => billKey(b.name, b.accountNumber)));
  console.log(`${org.tradeName}: ${existing.length} bills already; owner ${owner?.user.name ?? "—"}`);

  let added = 0;
  for (const r of rows.slice(h + 1)) {
    const res = readBillRow(r.cells, map, r.n, today, { leadDays: 2 }, { allowNoDate: true });
    if ("skip" in res) continue;
    if ("errors" in res) { console.warn(`row ${r.n}: ${res.errors.join("; ")}`); continue; }
    const b = res.bill;
    // "Sunil Sir- Mobile No.9312254545": the number after the dash is the account / consumer number.
    const acct = b.accountNumber ?? (b.name.match(/(?:no\.?|-)\s*([0-9][0-9 ]{3,})\s*$/i)?.[1]?.replace(/\s+/g, "") ?? null);
    const key = billKey(b.name, acct);
    if (taken.has(key)) { console.log(`skip (already there) ${b.name}`); continue; }
    taken.add(key);
    const maker = find(b.maker);
    const checker = find(b.checker);
    const ownerId = b.owner ? find(b.owner).id : owner?.employeeId ?? null;
    console.log(`${b.name.padEnd(42)} ${b.frequency.padEnd(13)} ${b.nextDueDate ? `last ${b.nextDueDate.toISOString().slice(0, 10)} internal ${internalDueOf(b.nextDueDate, b.leadDays).toISOString().slice(0, 10)}` : "DATE NEEDED"}  ${nm(maker)} / ${nm(checker)}${b.usualAmount ? `  ₹${b.usualAmount}` : ""}`);
    if (apply) {
      await prisma.utilityBill.create({
        data: {
          organizationId: orgId, name: b.name, provider: b.provider, accountNumber: acct, location: b.location, frequency: b.frequency, everyNDays: b.everyNDays,
          dueDay: b.dueDay, nextDueDate: b.nextDueDate, leadDays: b.leadDays, usualAmount: b.usualAmount, makerId: maker.id, checkerId: checker.id, ownerId,
          remark: b.remark ? `As per bill: ${b.remark}` : null,
        },
      });
    }
    added++;
  }
  console.log(apply ? `Added ${added} bills.` : `Dry run: ${added} bills would be added. Add --apply to save.`);
}

main().finally(() => prisma.$disconnect());
