// Names already saved, in the one form the ERP now uses (client, 4 Dec 2026): "RAHUL KUMAR" / "rahul kumar"
// → "Rahul Kumar", for every person and client name in lib/names.ts NAME_FIELDS, in every firm.
// New and changed names are formatted on save (lib/db.ts); this fixes the ones saved before.
// Usage: npx tsx scripts/format-names.ts [--apply]
// Without --apply it only prints what it would change. With --apply it first writes every old value to
// backups/names-before-<time>.json (restore: npx tsx scripts/format-names.ts --restore <file>).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";
import { NAME_FIELDS, properName } from "../src/lib/names";

loadEnvConfig(process.cwd());
const prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });

type Change = { model: string; id: string; before: Record<string, string | null>; after: Record<string, string> };
type Delegate = {
  findMany: (a: unknown) => Promise<Record<string, unknown>[]>;
  update: (a: unknown) => Promise<unknown>;
};
const delegate = (model: string) => (prisma as unknown as Record<string, Delegate>)[model[0].toLowerCase() + model.slice(1)];

async function changes(): Promise<Change[]> {
  const out: Change[] = [];
  for (const [model, fields] of Object.entries(NAME_FIELDS)) {
    const d = delegate(model);
    const select = Object.fromEntries([["id", true], ...fields.map((f) => [f, true])]);
    let cursor: string | undefined;
    for (;;) {
      const rows = await d.findMany({ select, orderBy: { id: "asc" }, take: 2000, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) });
      if (!rows.length) break;
      for (const r of rows) {
        const before: Record<string, string | null> = {};
        const after: Record<string, string> = {};
        for (const f of fields) {
          const v = r[f];
          if (typeof v !== "string") continue;
          const n = properName(v);
          if (n !== v) {
            before[f] = v;
            after[f] = n;
          }
        }
        if (Object.keys(after).length) out.push({ model, id: String(r.id), before, after });
      }
      cursor = String(rows[rows.length - 1].id);
    }
  }
  return out;
}

async function main() {
  const restoreAt = process.argv.indexOf("--restore");
  if (restoreAt > 0) {
    const list = JSON.parse(readFileSync(process.argv[restoreAt + 1], "utf8")) as Change[];
    for (const c of list) await delegate(c.model).update({ where: { id: c.id }, data: c.before });
    console.log(`Restored ${list.length} records.`);
    return;
  }
  const apply = process.argv.includes("--apply");
  const list = await changes();
  const byModel = new Map<string, number>();
  for (const c of list) byModel.set(c.model, (byModel.get(c.model) ?? 0) + 1);
  console.log(`${list.length} records to change:`, Object.fromEntries(byModel));
  for (const c of list.slice(0, 25)) console.log(`  ${c.model} ${c.id.slice(0, 8)}:`, Object.entries(c.after).map(([f, v]) => `${f} "${c.before[f]}" → "${v}"`).join(", "));
  if (!apply) {
    console.log("Dry run. Add --apply to change them.");
    return;
  }
  mkdirSync("backups", { recursive: true });
  const file = `backups/names-before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(file, JSON.stringify(list, null, 1));
  console.log(`Old values saved to ${file}`);
  let done = 0;
  for (const c of list) {
    await delegate(c.model).update({ where: { id: c.id }, data: c.after });
    if (++done % 200 === 0) console.log(`  ${done}/${list.length}`);
  }
  console.log(`Changed ${done} records.`);
}

main().finally(() => prisma.$disconnect());
