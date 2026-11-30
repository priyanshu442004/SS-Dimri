import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowUpRight, BriefcaseBusiness, FileText, IndianRupee, PencilLine, Send, Users } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { dateOnly, formatDate, formatDateTime, isoDateInTz } from "@/lib/dates";
import { ActionButton } from "@/components/action-button";
import { Avatar, Badge, Card, EmptyState, LinkButton, Notice, PageHeader, Table, Td, Th } from "@/components/ui";
import { POSITION_STATUSES, salaryText } from "@/lib/domain/job-openings";
import { positionDetail } from "@/lib/services/job-openings";
import { CAREER_STATUSES, MAIL_STATUSES, canManageCareers } from "@/lib/services/careers";
import { UploadForm } from "../../upload-form";
import { deletePositionAction, setPositionStatusAction } from "../actions";

export const metadata: Metadata = { title: "Open position" };

const TONE = { OPEN: "ok", DRAFT: "neutral", CLOSED: "danger" } as const;

// One open position (feedback 1 Dec 2026): the details and JD for everyone, the "Upload candidate
// resume" form while it is open, and the resumes put forward for it — all of them for administrators,
// your own for everyone else.
export default async function PositionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("careers.use");
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const p = await positionDetail(ctx, id);
  if (!p) notFound();
  const admin = canManageCareers(ctx);
  const tz = ctx.organization.timezone;
  const selfName = ctx.employee ? `${ctx.employee.firstName} ${ctx.employee.lastName ?? ""}`.trim() : ctx.user.name;

  const [resumes, team] = await Promise.all([
    prisma.resumeSubmission.findMany({
      where: { organizationId: ctx.organization.id, positionId: p.id, ...(admin ? {} : { uploadedById: ctx.user.id }) },
      orderBy: { createdAt: "desc" }, take: 200,
      select: { id: true, candidateName: true, candidateEmail: true, candidatePhone: true, referredBy: true, referrerName: true, referrerPhone: true, status: true, mailStatus: true, createdAt: true, replyCount: true, uploadedBy: { select: { name: true } } },
    }),
    prisma.employee.findMany({ where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, orderBy: { firstName: "asc" }, select: { firstName: true, lastName: true } }),
  ]);
  const jd = p.jdFile && !p.jdFile.deletedAt ? p.jdFile : null;

  return (
    <>
      <PageHeader icon={<BriefcaseBusiness />} title={p.title} back={{ href: "/app/careers?tab=positions", label: "Open positions" }}
        description={<>{p.designation} · {salaryText(p.salaryMin, p.salaryMax, p.salaryPeriod)}</>}
        actions={admin ? <>
          <LinkButton href={`/app/careers/positions/${p.id}/edit`} variant="secondary"><PencilLine className="size-4" aria-hidden /> Edit</LinkButton>
          {p.status !== "OPEN" && <ActionButton variant="primary" size="md" action={setPositionStatusAction.bind(null, p.id, "OPEN")}
            confirm={p.publishedAt ? undefined : `Publish “${p.title}”? Every team member sees it in Careers and gets a notification.`}>{p.status === "DRAFT" ? "Publish" : "Open again"}</ActionButton>}
          {p.status === "OPEN" && <ActionButton size="md" action={setPositionStatusAction.bind(null, p.id, "CLOSED")} confirm={`Close “${p.title}”? The team no longer sees it or uploads resumes for it; the resumes already uploaded keep it.`}>Close position</ActionButton>}
        </> : undefined} />

      {sp.saved === "published" && <div className="mb-4"><Notice tone="ok">Position created and published. Every team member can see it in Careers and has been notified.</Notice></div>}
      {sp.saved === "updated" && <div className="mb-4"><Notice tone="ok">Changes saved.</Notice></div>}
      {sp.saved === "draft" && <div className="mb-4"><Notice tone="info">Saved as a draft — only administrators can see it. Publish it when it is ready.</Notice></div>}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]">
        <div className="min-w-0 space-y-6">
          <Card title="About the role" icon={<FileText />} actions={admin ? <Badge tone={TONE[p.status as keyof typeof TONE] ?? "neutral"}>{POSITION_STATUSES[p.status as keyof typeof POSITION_STATUSES] ?? p.status}</Badge> : undefined}>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              <div><dt className="text-xs text-muted">Designation</dt><dd className="font-medium text-ink">{p.designation}</dd></div>
              <div><dt className="text-xs text-muted">Expected salary</dt><dd className="flex items-center gap-1 font-medium text-ink"><IndianRupee className="size-3.5 text-muted" aria-hidden />{salaryText(p.salaryMin, p.salaryMax, p.salaryPeriod)}</dd></div>
              <div><dt className="text-xs text-muted">{p.publishedAt ? "Posted" : "Created"}</dt><dd className="text-ink">{formatDate(dateOnly(isoDateInTz(p.publishedAt ?? p.createdAt, tz)))}{admin && p.createdBy ? <span className="text-muted"> · by {p.createdBy.name}</span> : null}</dd></div>
            </dl>
            {jd && (
              <a href={`/api/files/${jd.id}`} target="_blank" rel="noreferrer" className="mt-4 flex items-center gap-3 rounded-xl border border-line bg-paper/60 px-3 py-2.5 transition-colors hover:border-ink/25">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><FileText className="size-4" aria-hidden /></span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-ink">{jd.originalFileName}</span><span className="text-xs text-muted">JD document — open or download</span></span>
                <ArrowUpRight className="size-4 text-muted" aria-hidden />
              </a>
            )}
            <h3 className="mt-5 text-xs font-semibold uppercase tracking-wide text-muted">Job description</h3>
            <div className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-ink">{p.description}</div>
          </Card>

          <Card title={admin ? `Resumes for this position (${resumes.length})` : `Resumes you uploaded for it (${resumes.length})`} icon={<Users />}
            actions={admin && resumes.length ? <Link href={`/app/careers?position=${p.id}`} className="text-sm font-medium text-brand-700 hover:underline">Open in All resumes</Link> : undefined} padded={resumes.length === 0}>
            {resumes.length === 0 ? (
              <EmptyState title="No resumes yet">{p.status === "OPEN" ? "Upload a candidate's resume with the form — it shows here." : "Resumes uploaded for this position show here."}</EmptyState>
            ) : (
              <Table minWidth={640}>
                <thead><tr><Th>Candidate</Th><Th>Referral</Th>{admin && <Th>Uploaded by</Th>}<Th>Email</Th>{admin && <Th>Status</Th>}</tr></thead>
                <tbody>
                  {resumes.map((r) => (
                    <tr key={r.id}>
                      <Td>
                        <div className="flex items-center gap-2.5">
                          <Avatar name={r.candidateName} size="sm" />
                          <span className="min-w-0">
                            {admin ? <Link href={`/app/careers?position=${p.id}&view=${r.id}`} className="block font-medium text-ink hover:underline">{r.candidateName}</Link> : <span className="block font-medium text-ink">{r.candidateName}</span>}
                            <span className="block break-all text-xs text-muted">{r.candidateEmail}</span>
                            <span className="block text-[11px] text-muted">{formatDateTime(r.createdAt, tz)}</span>
                          </span>
                        </div>
                      </Td>
                      <Td className="text-sm">{r.referrerName}<span className="block text-[11px] text-muted">{r.referredBy === "SELF" ? "Team member" : `Shared by someone else${r.referrerPhone ? ` · ${r.referrerPhone}` : ""}`}</span></Td>
                      {admin && <Td className="text-sm">{r.uploadedBy?.name ?? "—"}</Td>}
                      <Td className="text-xs">{MAIL_STATUSES[r.mailStatus as keyof typeof MAIL_STATUSES] ?? r.mailStatus}{r.replyCount ? <span className="block text-ok">Replied</span> : null}</Td>
                      {admin && <Td><Badge tone="neutral">{CAREER_STATUSES[r.status as keyof typeof CAREER_STATUSES] ?? r.status}</Badge></Td>}
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          {admin && (
            <div className="flex justify-end">
              <ActionButton variant="ghost" action={deletePositionAction.bind(null, p.id)} confirm={`Remove the position “${p.title}”? Only a position without resumes can be removed; otherwise close it.`}>Remove this position</ActionButton>
            </div>
          )}
        </div>

        <div className="xl:sticky xl:top-20 xl:self-start">
          {p.status === "OPEN" ? (
            <Card title="Upload candidate resume" icon={<Send />}>
              <UploadForm selfName={selfName} team={team.map((e) => `${e.firstName} ${e.lastName ?? ""}`.trim())} fixed={{ id: p.id, title: p.title, designation: p.designation }} />
            </Card>
          ) : (
            <Notice tone={p.status === "DRAFT" ? "info" : "warn"}>
              {p.status === "DRAFT" ? "This position is a draft: the team cannot see it yet. Publish it to start taking resumes." : "This position is closed and takes no new resumes. Open it again to take more."}
            </Notice>
          )}
          <p className="mt-3 px-1 text-xs leading-relaxed text-muted">The details are read from the resume and shown to you before anything is sent. The candidate is emailed at once and asked for their CTC, notice period, interview slots and location.</p>
        </div>
      </div>
    </>
  );
}
