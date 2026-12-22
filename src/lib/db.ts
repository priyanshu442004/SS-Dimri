import "server-only";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "@/generated/prisma/client";
import { serverEnv } from "@/lib/env";
import { applyLocalNeonProxy } from "@/lib/neon-local";
import { formatNameArgs, type RelationMap } from "@/lib/names";

// Single Prisma client per process (reused across hot reloads in development).
// Runtime traffic uses Neon's pooled connection string via the Neon adapter.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

type DataModel = { models: Record<string, { fields: { name: string; kind: string; type: string }[] }> };

/** (model, relation field) → related model, read from the client's own data model (for nested writes). */
function relationMap(client: PrismaClient): RelationMap {
  const dm = (client as unknown as { _runtimeDataModel?: DataModel })._runtimeDataModel;
  const map = new Map<string, string>();
  for (const [model, m] of Object.entries(dm?.models ?? {})) for (const f of m.fields) if (f.kind === "object") map.set(`${model}.${f.name}`, f.type);
  return (model, field) => map.get(`${model}.${field}`);
}

const WRITES = new Set(["create", "update", "upsert", "createMany", "createManyAndReturn", "updateMany", "updateManyAndReturn"]);

/**
 * Names are saved as "Rahul Kumar" however they were typed (client, 4 Dec 2026; lib/names.ts). Done here, on
 * every write — forms, imports, sign-up, scripts — so no path can save "RAHUL KUMAR" or "rahul kumar".
 */
function withProperNames(client: PrismaClient): PrismaClient {
  const rel = relationMap(client);
  return client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          // Any model: a nested write (e.g. organization → employees) can reach a name field.
          if (WRITES.has(operation) && args && typeof args === "object") args = formatNameArgs(model, operation, args as Record<string, unknown>, rel) as typeof args;
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient; // query-only extension: the client's type and API are unchanged
}

function createPrismaClient() {
  applyLocalNeonProxy();
  // The database is in Singapore and the server in Bangalore: a query costs ~42 ms, opening a connection
  // ~200-270 ms (measured 22 Dec 2026). The pool's default closed idle connections after 10 s, so most page
  // loads paid to reopen them; keep them for 10 minutes, and allow more at once for the parallel page queries.
  const adapter = new PrismaNeon({ connectionString: serverEnv().DATABASE_URL, max: 20, idleTimeoutMillis: 600_000 });
  return withProperNames(new PrismaClient({
    adapter,
    // Some transactions hash a password or touch many rows: 5 s (Prisma's default) is too tight on a busy server.
    transactionOptions: { maxWait: 10_000, timeout: 30_000 },
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  }));
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
