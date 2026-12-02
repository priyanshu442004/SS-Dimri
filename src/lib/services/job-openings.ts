import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { readRupees, type PositionStatus } from "@/lib/domain/job-openings";
import { audit } from "./audit";
import { storeUpload } from "./files";
import { notifyUsers } from "./notifications";

// Open positions in Careers (client feedback 1 Dec 2026). Only administrators (careers.manage) create,
// edit, publish and close them. A published (OPEN) position is visible to every team member, who can
// open it — designation, salary, the description and the JD file — and upload a candidate's resume
// against it. Drafts are seen only by administrators; a closed position stays on the resumes put
// forward for it but takes no new ones.

const mustManage = (ctx: AppContext) => { if (!can(ctx, "careers.manage")) throw new BusinessRuleError("Only an administrator can create or change open positions."); };

const amount = (label: string) => z.string().optional().transform((s, c) => {
  const n = readRupees(s);
  if (Number.isNaN(n) || (n !== null && (n < 0 || n > 1_000_000_000))) { c.addIssue({ code: "custom", message: `Enter the ${label} in rupees, e.g. 25000` }); return z.NEVER; }
  return n;
});

export const positionSchema = z.object({
  title: z.string({ error: "Enter the position title" }).trim().min(2, "Enter the position title").max(200),
  designation: z.string({ error: "Enter the designation" }).trim().min(2, "Enter the designation").max(200),
  salaryMode: z.enum(["RANGE", "NONE"]).default("NONE"),
  salaryMin: amount("lowest salary"),
  salaryMax: amount("highest salary"),
  salaryPeriod: z.enum(["MONTH", "YEAR"]).default("MONTH"),
  description: z.string({ error: "Write the job description" }).trim().min(10, "Write the job description (at least a few words)").max(20_000),
  publish: z.literal("on").optional(),
  removeJd: z.literal("on").optional(),
}).superRefine((v, c) => {
  if (v.salaryMode !== "RANGE") return;
  if (v.salaryMin === null && v.salaryMax === null) c.addIssue({ code: "custom", path: ["salaryMin"], message: "Enter the salary range, or choose “Not specified”" });
  if (v.salaryMin !== null && v.salaryMax !== null && v.salaryMin > v.salaryMax) c.addIssue({ code: "custom", path: ["salaryMax"], message: "The highest salary is less than the lowest" });
});
export type PositionInput = z.infer<typeof positionSchema>;

const salaryData = (v: PositionInput) => (v.salaryMode === "RANGE" ? { salaryMin: v.salaryMin, salaryMax: v.salaryMax, salaryPeriod: v.salaryPeriod } : { salaryMin: null, salaryMax: null, salaryPeriod: v.salaryPeriod });

async function storeJd(ctx: AppContext, file: File | null, positionId: string) {
  return file ? storeUpload(ctx, file, { area: "careers", ownerId: positionId }) : null;
}

/** Everyone on the team (not clients), except the person publishing: told when a position is published or opened again. */
async function announce(tx: Prisma.TransactionClient, ctx: AppContext, p: { id: string; title: string; designation: string }, again = false) {
  const members = await tx.organizationMembership.findMany({ where: { organizationId: ctx.organization.id, status: "ACTIVE", role: { not: "CLIENT" }, userId: { not: ctx.user.id } }, select: { userId: true } });
  await notifyUsers(tx, ctx.organization.id, members.map((m) => m.userId), {
    type: "careers.position", title: `${again ? "Open again" : "Open position"}: ${p.title}`,
    body: `${p.designation}. ${again ? "It is taking resumes again — open" : "Open"} it in Careers to see the details and upload a candidate's resume.`, link: `/app/careers/positions/${p.id}`,
  });
}

export async function createPosition(ctx: AppContext, v: PositionInput, jd: File | null) {
  mustManage(ctx);
  const id = crypto.randomUUID();
  const file = await storeJd(ctx, jd, id);
  const publish = !!v.publish;
  return prisma.$transaction(async (tx) => {
    const p = await tx.jobOpening.create({
      data: {
        id, organizationId: ctx.organization.id, title: v.title, designation: v.designation, ...salaryData(v), description: v.description,
        jdFileId: file?.id ?? null, status: publish ? "OPEN" : "DRAFT", publishedAt: publish ? new Date() : null, createdById: ctx.user.id,
      },
    });
    await audit(tx, ctx, "careers.position_created", "job_opening", p.id, { title: p.title, status: p.status });
    if (publish) await announce(tx, ctx, p);
    return p;
  });
}

async function ownPosition(ctx: AppContext, id: string) {
  const p = await prisma.jobOpening.findFirst({ where: { id, organizationId: ctx.organization.id } });
  if (!p) throw new BusinessRuleError("This position was not found. It may have been removed.");
  return p;
}

async function dropFile(fileId: string | null) {
  if (fileId) await prisma.storedFile.update({ where: { id: fileId }, data: { deletedAt: new Date() } }).catch(() => undefined);
}

export async function updatePosition(ctx: AppContext, id: string, v: PositionInput, jd: File | null) {
  mustManage(ctx);
  const old = await ownPosition(ctx, id);
  const file = await storeJd(ctx, jd, id);
  const jdFileId = file ? file.id : v.removeJd ? null : old.jdFileId;
  const p = await prisma.$transaction(async (tx) => {
    const p = await tx.jobOpening.update({ where: { id }, data: { title: v.title, designation: v.designation, ...salaryData(v), description: v.description, jdFileId } });
    await audit(tx, ctx, "careers.position_updated", "job_opening", id, { title: p.title });
    return p;
  });
  if (old.jdFileId && old.jdFileId !== jdFileId) await dropFile(old.jdFileId);
  return p;
}

/**
 * Publish (DRAFT → OPEN), close (OPEN → CLOSED) or open again (CLOSED → OPEN). The team is told when
 * a position is published and when it is opened again. A closed position keeps its resumes: they can
 * still be reviewed, emailed and moved; it only stops taking new ones.
 */
export async function setPositionStatus(ctx: AppContext, id: string, status: Exclude<PositionStatus, "DRAFT">) {
  mustManage(ctx);
  const old = await ownPosition(ctx, id);
  if (old.status === status) return old;
  return prisma.$transaction(async (tx) => {
    const p = await tx.jobOpening.update({
      where: { id },
      data: status === "OPEN" ? { status, publishedAt: old.publishedAt ?? new Date(), closedAt: null } : { status, closedAt: new Date() },
    });
    await audit(tx, ctx, status === "CLOSED" ? "careers.position_closed" : old.publishedAt ? "careers.position_reopened" : "careers.position_published", "job_opening", id, { title: p.title });
    if (status === "OPEN") await announce(tx, ctx, p, !!old.publishedAt);
    return p;
  });
}

/** Remove a position created by mistake. One with resumes against it is closed instead, so the record stays. */
export async function deletePosition(ctx: AppContext, id: string) {
  mustManage(ctx);
  const p = await ownPosition(ctx, id);
  const used = await prisma.resumeSubmission.count({ where: { positionId: id } });
  if (used) throw new BusinessRuleError(`${used} resume${used === 1 ? " was" : "s were"} uploaded for “${p.title}”, so it cannot be removed. Close it instead — it stops taking resumes and the candidates keep their position.`);
  await prisma.$transaction(async (tx) => {
    await tx.jobOpening.delete({ where: { id } });
    await audit(tx, ctx, "careers.position_deleted", "job_opening", id, { title: p.title });
  });
  await dropFile(p.jdFileId);
  return p.title;
}

// ---------------------------------------------------------------- reading

const listInclude = { jdFile: { select: { id: true, originalFileName: true, deletedAt: true } } } as const;

/**
 * Positions for the Careers page. Administrators: every position (open, then drafts, then closed) with
 * how many resumes each has, how many candidates replied and how many are not reviewed yet. Team
 * members: the published (open) ones, with how many they uploaded.
 */
export async function listPositions(ctx: AppContext) {
  const admin = can(ctx, "careers.manage");
  const rows = await prisma.jobOpening.findMany({
    where: { organizationId: ctx.organization.id, ...(admin ? {} : { status: "OPEN" }) },
    orderBy: [{ publishedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
    include: listInclude,
    take: 300,
  });
  const ids = rows.map((r) => r.id);
  const base = { organizationId: ctx.organization.id, positionId: { in: ids }, ...(admin ? {} : { uploadedById: ctx.user.id }) };
  const group = (where: Prisma.ResumeSubmissionWhereInput) => (ids.length
    ? prisma.resumeSubmission.groupBy({ by: ["positionId"], where: { ...base, ...where }, _count: { _all: true }, _max: { createdAt: true } })
    : Promise.resolve([]));
  const [all, replied, fresh] = await Promise.all([group({}), admin ? group({ replyCount: { gt: 0 } }) : [], admin ? group({ status: "NEW" }) : []]);
  const map = (g: Awaited<ReturnType<typeof group>>) => new Map(g.map((c) => [c.positionId, c]));
  const [a, r, f] = [map(all), map(replied), map(fresh)];
  const order = { OPEN: 0, DRAFT: 1, CLOSED: 2 } as Record<string, number>;
  return rows
    .map((p) => ({ ...p, resumes: a.get(p.id)?._count._all ?? 0, lastResumeAt: a.get(p.id)?._max.createdAt ?? null, replied: r.get(p.id)?._count._all ?? 0, toReview: f.get(p.id)?._count._all ?? 0 }))
    .sort((x, y) => (order[x.status] ?? 3) - (order[y.status] ?? 3) || (y.closedAt?.getTime() ?? 0) - (x.closedAt?.getTime() ?? 0));
}

/**
 * One position. Administrators: any. Team members: open and closed ones (a closed one read-only, so the
 * link on their uploads and in old notifications still works); never a draft.
 */
export async function positionDetail(ctx: AppContext, id: string) {
  const admin = can(ctx, "careers.manage");
  return prisma.jobOpening.findFirst({
    where: { id, organizationId: ctx.organization.id, ...(admin ? {} : { status: { in: ["OPEN", "CLOSED"] } }) },
    include: { ...listInclude, createdBy: { select: { name: true } } },
  });
}

/** Every resume is uploaded against a position, which must be this firm's and open. */
export async function positionForUpload(ctx: AppContext, id: string | undefined) {
  if (!id) throw new BusinessRuleError("Choose the open position this resume is for. Open the position in Careers and upload it there.");
  const p = await prisma.jobOpening.findFirst({ where: { id, organizationId: ctx.organization.id }, select: { id: true, title: true, status: true } });
  if (!p) throw new BusinessRuleError("That position was not found. Reload the page and choose it again.");
  if (p.status !== "OPEN") throw new BusinessRuleError(`“${p.title}” ${p.status === "CLOSED" ? "was closed" : "is not published yet"} and is not taking resumes. Reload the page, or choose another open position.`);
  return p;
}
