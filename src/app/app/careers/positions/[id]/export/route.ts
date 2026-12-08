import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { dateOnly, formatDateTime, isoDateInTz } from "@/lib/dates";
import { xlsxResponse, type Cell } from "@/lib/xlsx";
import { POSITION_STATUSES, salaryText } from "@/lib/domain/job-openings";
import { CAREER_STATUSES, MAIL_STATUSES, duplicatesOf } from "@/lib/services/careers";
import { CANDIDATE_HEADERS, candidateCells, PROFILE_HEADERS, profileCells } from "@/lib/careers/profile-shape";

/**
 * One position's candidates as Excel, for administrators (client, 4 Dec 2026): a Summary sheet (the
 * position and how many candidates are at each stage) and a Candidates sheet with everything filled in
 * for each resume — contact, CTC, notice period, interview slots, referral, email and review status.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getContext();
  if (!ctx || ctx.role === "CLIENT" || ctx.mustChangePassword || ctx.access.state === "locked" || !can(ctx, "careers.export")) {
    return new NextResponse("Not found", { status: 404 });
  }
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse("Not found", { status: 404 });
  const p = await prisma.jobOpening.findFirst({ where: { id, organizationId: ctx.organization.id } });
  if (!p) return new NextResponse("Not found", { status: 404 });
  const status = new URL(request.url).searchParams.get("status") ?? "";
  const only = status in CAREER_STATUSES ? status : "";

  const rows = await prisma.resumeSubmission.findMany({
    // Someone given "Download data" who is not an administrator gets only the resumes they uploaded.
    where: { organizationId: ctx.organization.id, positionId: p.id, ...(can(ctx, "careers.manage") ? {} : { uploadedById: ctx.user.id }), ...(only ? { status: only } : {}) },
    orderBy: { createdAt: "asc" },
    take: 5000,
    include: { uploadedBy: { select: { name: true } }, file: { select: { originalFileName: true, deletedAt: true } } },
  });
  const dups = await duplicatesOf(ctx.organization.id, rows);
  const tz = ctx.organization.timezone;
  const today = isoDateInTz(new Date(), tz);
  const day = (d: Date | null) => (d ? dateOnly(isoDateInTz(d, tz)) : null);
  const label = <T extends Record<string, string>>(m: T, k: string) => m[k as keyof T] ?? k;
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);

  const summary: Cell[][] = [
    ["Detail", "Value"],
    ["Position", p.title],
    ["Designation", p.designation],
    ["Salary", salaryText(p.salaryMin, p.salaryMax, p.salaryPeriod)],
    ["Status", label(POSITION_STATUSES, p.status)],
    ["Published on", day(p.publishedAt)],
    ["Closed on", day(p.closedAt)],
    ["Candidates in this file", rows.length],
    ["Replied to our email", rows.filter((r) => r.replyCount > 0).length],
    ...Object.entries(CAREER_STATUSES).map(([k, v]): Cell[] => [`  ${v}`, counts.get(k) ?? 0]),
  ];

  const candidates: Cell[][] = [
    ["S.No.", "Uploaded on", "Ref", "Candidate", "Email", "Phone", ...CANDIDATE_HEADERS, "Duplicate of", ...PROFILE_HEADERS, "Interview slots",
      "Status", "Email to candidate", "Emailed on", "Replies", "Last reply", "Referred by", "Self / other", "Referrer mobile", "Referrer address", "Uploaded by", "Resume file", "Admin note"],
    ...rows.map((r, i): Cell[] => [
      i + 1, day(r.createdAt), r.ref, r.candidateName, r.candidateEmail, r.candidatePhone ?? "", ...candidateCells(r), (dups.get(r.id) ?? []).join(", "), ...profileCells(r.profile),
      r.interviewSlots ?? "", label(CAREER_STATUSES, r.status), label(MAIL_STATUSES, r.mailStatus), day(r.mailedAt), r.replyCount,
      r.lastReplyAt ? formatDateTime(r.lastReplyAt, tz) : "", r.referrerName, r.referredBy === "SELF" ? "Self" : "Other", r.referrerPhone ?? "", r.referrerAddress ?? "",
      r.uploadedBy?.name ?? "", r.file && !r.file.deletedAt ? r.file.originalFileName : "", r.adminNote ?? "",
    ]),
  ];

  const slug = p.title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "position";
  const subtitle = `${p.designation} · ${rows.length} candidate${rows.length === 1 ? "" : "s"}${only ? ` (${label(CAREER_STATUSES, only)} only)` : ""} · exported ${today}`;
  return xlsxResponse(`${slug}-candidates-${today}.xlsx`, [
    { name: "Candidates", title: `${ctx.organization.tradeName} – ${p.title}`, subtitle, banded: true, rows: candidates,
      widths: [7, 13, 12, 24, 28, 15, 40, 36, 14, 26, 50, 18, 16, 16, 16, 18, 40, 30, 34, 40, 30, 30, 18, 34, 26, 14, 16, 13, 9, 18, 22, 11, 15, 28, 20, 30, 34] },
    { name: "Summary", title: `${p.title} – summary`, subtitle: `Exported ${today}`, banded: true, rows: summary, widths: [30, 44] },
  ]);
}
