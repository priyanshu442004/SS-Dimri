import "server-only";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { toIsoDate } from "@/lib/dates";
import { clientScope } from "@/lib/services/clients";
import type { ClientFilesBlock } from "./blocks";
import { QueryError } from "./db-query";
import { fileMatch, searchWords } from "./file-match";

// Client files for the assistant (2 Dec 2026): it finds the documents uploaded on a client's page
// (Documents tab: certificates, ITRs, PAN, GST RC …, plus the MSME / ESI / PF certificates) by their
// title and file name and gives the user download links. It never opens a file or reads what is
// inside one. Access is the same as the client's Documents tab and /api/files/<id>.

export type ClientFileRow = {
  fileId: string;
  title: string;
  fileName: string;
  client: string;
  kind: string;
  uploaded: string | null;
  sizeKb: number;
  type: string;
};

const MAX_FILES = 60;

/** Who may see client documents at all (the Documents tab). */
export const mayUseClientFiles = (ctx: AppContext) => can(ctx, "clients.view_all") || can(ctx, "clients.use");

type ClientWithFiles = Awaited<ReturnType<typeof loadClients>>[number];

/**
 * How the assistant finds a client by what the user typed: `exact` = the trade / legal name, code or PAN
 * exactly; `close` (when nothing is exact) = the name contains the words, ignoring "Pvt", "Ltd", "M/s" …
 */
export function clientNameWhere(clientQ: string) {
  const nameWords = clientQ.split(/\s+/).filter((w) => w.length > 1 && !/^(pvt\.?|ltd\.?|private|limited|llp|the|and|&|m\/s\.?)$/i.test(w));
  const exact = { OR: [{ tradeName: { equals: clientQ, mode: "insensitive" } }, { legalName: { equals: clientQ, mode: "insensitive" } }, { clientCode: { equals: clientQ, mode: "insensitive" } }, { pan: { equals: clientQ.toUpperCase() } }] };
  const close = {
    OR: [
      { tradeName: { contains: clientQ, mode: "insensitive" } },
      { legalName: { contains: clientQ, mode: "insensitive" } },
      ...(nameWords.length ? [{ AND: nameWords.map((w) => ({ OR: [{ tradeName: { contains: w, mode: "insensitive" } }, { legalName: { contains: w, mode: "insensitive" } }] })) }] : []),
    ],
  };
  return { exact, close };
}

async function loadClients(ctx: AppContext, where: object, take: number) {
  return prisma.client.findMany({
    where: { AND: [clientScope(ctx), where] },
    orderBy: { tradeName: "asc" },
    take,
    select: {
      id: true, tradeName: true, legalName: true, clientCode: true,
      msmeCertificate: { select: { id: true, originalFileName: true, mimeType: true, sizeBytes: true, createdAt: true, deletedAt: true } },
      esiCertificate: { select: { id: true, originalFileName: true, mimeType: true, sizeBytes: true, createdAt: true, deletedAt: true } },
      pfCertificate: { select: { id: true, originalFileName: true, mimeType: true, sizeBytes: true, createdAt: true, deletedAt: true } },
      documents: { orderBy: { createdAt: "desc" }, select: { type: true, title: true, file: { select: { id: true, originalFileName: true, mimeType: true, sizeBytes: true, createdAt: true, deletedAt: true } } } },
    },
  });
}

type F = { id: string; originalFileName: string; mimeType: string; sizeBytes: bigint; createdAt: Date; deletedAt: Date | null };

function filesOf(c: ClientWithFiles): ClientFileRow[] {
  const row = (f: F, title: string, kind: string): ClientFileRow => ({
    fileId: f.id, title, fileName: f.originalFileName, client: c.tradeName, kind,
    uploaded: toIsoDate(f.createdAt), sizeKb: Math.max(1, Math.round(Number(f.sizeBytes) / 1024)), type: f.mimeType,
  });
  const out: ClientFileRow[] = [];
  const fixed: [F | null, string][] = [[c.msmeCertificate, "MSME certificate"], [c.esiCertificate, "ESI certificate"], [c.pfCertificate, "PF certificate"]];
  for (const [f, title] of fixed) if (f && !f.deletedAt) out.push({ ...row(f, title, "Certificate"), uploaded: null });
  for (const d of c.documents) if (!d.file.deletedAt) out.push(row(d.file, d.title?.trim() || d.file.originalFileName, d.type === "REGISTRATION_CERTIFICATE" ? "Certificate" : "Other document"));
  return out;
}

/**
 * Find a client's files (or, with no client, files across the clients this user may open) whose title /
 * file name match the search words. A year matches the financial / assessment years around it
 * ("2024" → FY 2024-25 and FY 2023-24), so the answer can name both when it is unclear.
 */
export async function findClientFiles(ctx: AppContext, args: Record<string, unknown>) {
  if (!mayUseClientFiles(ctx)) throw new QueryError("No access to client documents.");
  const clientQ = typeof args.client === "string" ? args.client.trim().slice(0, 120) : "";
  const search = typeof args.search === "string" ? args.search.trim().slice(0, 200) : "";
  const words = searchWords(search);

  let clients: ClientWithFiles[];
  let clientNote: string | undefined;
  if (clientQ) {
    const { exact: exactWhere, close } = clientNameWhere(clientQ);
    const exact = await loadClients(ctx, exactWhere, 5);
    clients = exact.length ? exact : await loadClients(ctx, close, 15);
    if (!clients.length) return { client: clientQ, found: false, note: `No client matching "${clientQ}" that this user can open. Ask for the exact client name.` };
    if (clients.length > 1) {
      // Several clients match: list them (with how many files each has) so the user can say which.
      if (clients.length > 6 || !words.length) {
        return {
          client: clientQ, found: false,
          note: `${clients.length} clients match "${clientQ}". Ask which one (names below).`,
          clients: clients.map((c) => ({ name: c.tradeName, legalName: c.legalName, code: c.clientCode, files: filesOf(c).length })),
        };
      }
      clientNote = `${clients.length} clients match "${clientQ}"; files of all of them are listed — say which client each file belongs to.`;
    }
  } else {
    if (!words.length) throw new QueryError("Give a client name, or search words (e.g. \"MSME certificate\").");
    clients = await loadClients(ctx, { OR: [{ documents: { some: {} } }, { msmeCertificateFileId: { not: null } }, { esiCertificateFileId: { not: null } }, { pfCertificateFileId: { not: null } }] }, 500);
  }

  const all = clients.flatMap(filesOf);
  if (!words.length) {
    return {
      clients: clients.map((c) => c.tradeName), clientNote, totalFiles: all.length,
      files: all.slice(0, MAX_FILES),
      ...(all.length > MAX_FILES ? { more: `${all.length - MAX_FILES} more files not listed; ask for a narrower search.` } : {}),
    };
  }
  const scored = all.map((f) => ({ f, m: fileMatch(`${f.title} ${f.fileName} ${f.kind}`, words) })).filter((x) => x.m.score > 0);
  const best = Math.max(0, ...scored.map((x) => x.m.score));
  // The files matching every search word; else the closest ones, flagged as partial matches.
  const full = scored.filter((x) => x.m.allMatched);
  const picked = (full.length ? full : scored.filter((x) => x.m.score === best)).sort((a, b) => b.m.score - a.m.score || (b.f.uploaded ?? "").localeCompare(a.f.uploaded ?? ""));
  return {
    ...(clientQ ? { clients: clients.map((c) => c.tradeName) } : { clientsSearched: clients.length }),
    clientNote,
    search,
    totalFilesOfClient: clientQ ? all.length : undefined,
    matchQuality: picked.length === 0 ? "none" : full.length ? "all words matched" : "partial — not every word matched; say so",
    files: picked.slice(0, MAX_FILES).map((x) => ({ ...x.f, matched: x.m.matched })),
    ...(picked.length === 0 && clientQ ? { otherFilesOfClient: all.slice(0, 40).map((f) => ({ fileId: f.fileId, title: f.title, fileName: f.fileName })) } : {}),
    ...(picked.length > MAX_FILES ? { more: `${picked.length - MAX_FILES} more matching files not listed.` } : {}),
  };
}

/**
 * The files to show as download cards: only ids of client files this user may open (checked again
 * here, never trusted from the model).
 */
export async function clientFilesBlock(ctx: AppContext, args: Record<string, unknown>): Promise<ClientFilesBlock> {
  if (!mayUseClientFiles(ctx)) throw new QueryError("No access to client documents.");
  const ids = Array.isArray(args.fileIds) ? [...new Set(args.fileIds.filter((x): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x)))].slice(0, 30) : [];
  if (!ids.length) throw new QueryError("fileIds is required: the fileId values returned by client_files.");
  const clients = await loadClients(ctx, {
    OR: [{ documents: { some: { fileId: { in: ids } } } }, { msmeCertificateFileId: { in: ids } }, { esiCertificateFileId: { in: ids } }, { pfCertificateFileId: { in: ids } }],
  }, 30);
  const byId = new Map(clients.flatMap(filesOf).map((f) => [f.fileId, f]));
  const files = ids.map((id) => byId.get(id)).filter((f): f is ClientFileRow => !!f);
  const missing = ids.length - files.length;
  if (!files.length) throw new QueryError("None of these files exist or this user cannot open them. Call client_files again and use its fileId values.");
  const title = typeof args.title === "string" && args.title.trim() ? args.title.trim().slice(0, 100) : undefined;
  return {
    type: "client_files",
    ...(title ? { title } : {}),
    files: files.map((f) => ({ fileId: f.fileId, title: f.title, fileName: f.fileName, client: f.client, kind: f.kind, uploaded: f.uploaded, sizeKb: f.sizeKb, type: f.type })),
    ...(missing ? { note: `${missing} file${missing === 1 ? " is" : "s are"} not available.` } : {}),
  };
}
