import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { clsx } from "clsx";
import { ArrowUpRight, BriefcaseBusiness, FileText, Inbox, IndianRupee, PencilLine, Send, Tag, UserCheck, Users } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { dateOnly, formatDate, formatDateTime, isoDateInTz } from "@/lib/dates";
import { ActionButton } from "@/components/action-button";
import { Avatar, Badge, Card, DownloadButton, EmptyState, LinkButton, Notice, PageHeader, Stat, Table, Td, Th } from "@/components/ui";
import { POSITION_STATUSES, salaryText } from "@/lib/domain/job-openings";
import { positionDetail } from "@/lib/services/job-openings";
import { CAREER_STATUSES, canManageCareers, careersVersion, resumeDetail } from "@/lib/services/careers";
import { UploadForm } from "../../upload-form";
import { CareersLive } from "../../live";
import { Detail, MailBadge, ReplyCell, StatusBadge } from "../../candidate";
import { deletePositionAction, setPositionStatusAction } from "../actions";

export const metadata: Metadata = { title: "Position" };

const TONE = { OPEN: "ok", DRAFT: "neutral", CLOSED: "danger" } as const;

// One position (feedback 1 Dec 2026; flow reworked 2 Dec 2026). Everyone: the details and the JD, and —
// while it is open — the form to upload a candidate's resume for it. Administrators: its candidates
// (filter by status, open one in the side panel to read the reply, review, write or move it), and the
// position's life: draft → publish → close → open again; edit any time; remove only while it has no
// resumes. Team members: their own uploads for it; a closed one stays readable, a draft is not shown.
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
  const status = admin && typeof sp.status === "string" && sp.status in CAREER_STATUSES ? sp.status : "";
  const viewId = admin && typeof sp.view === "string" && /^[0-9a-f-]{36}$/i.test(sp.view) ? sp.view : null;
  const mine = admin ? {} : { uploadedById: ctx.user.id };

  const [resumes, byStatus, replied, team, version, detail, allPositions] = await Promise.all([
    prisma.resumeSubmission.findMany({
      where: { organizationId: ctx.organization.id, positionId: p.id, ...mine, ...(status ? { status } : {}) },
      orderBy: { createdAt: "desc" }, take: 300,
      select: {
        id: true, ref: true, candidateName: true, candidateEmail: true, candidatePhone: true, referredBy: true, referrerName: true, referrerPhone: true, status: true,
        mailStatus: true, mailedAt: true, createdAt: true, replyCount: true, lastReplyAt: true, currentCtc: true, expectedCtc: true, noticePeriod: true, interviewSlots: true, currentLocation: true,
        uploadedBy: { select: { name: true } },
      },
    }),
    prisma.resumeSubmission.groupBy({ by: ["status"], where: { organizationId: ctx.organization.id, positionId: p.id, ...mine }, _count: { _all: true } }),
    admin ? prisma.resumeSubmission.count({ where: { organizationId: ctx.organization.id, positionId: p.id, replyCount: { gt: 0 } } }) : 0,
    p.status === "OPEN" ? prisma.employee.findMany({ where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } }, orderBy: { firstName: "asc" }, select: { firstName: true, lastName: true } }) : [],
    careersVersion(ctx),
    viewId ? resumeDetail(ctx, viewId) : null,
    admin && viewId ? prisma.jobOpening.findMany({ where: { organizationId: ctx.organization.id }, orderBy: { createdAt: "desc" }, select: { id: true, title: true, status: true } }) : [],
  ]);
  const count = Object.fromEntries(byStatus.map((g) => [g.status, g._count._all])) as Record<string, number>;
  const total = byStatus.reduce((n, g) => n + g._count._all, 0);
  const jd = p.jdFile && !p.jdFile.deletedAt ? p.jdFile : null;
  const day = (d: Date) => formatDate(dateOnly(isoDateInTz(d, tz)));
  const here = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ status, ...patch })) if (v) q.set(k, v);
    const s = q.toString();
    return `/app/careers/positions/${p.id}${s ? `?${s}` : ""}`;
  };
  const now = new Date().getTime();

  return (
    <>
      <PageHeader icon={<BriefcaseBusiness />} title={p.title} back={{ href: "/app/careers", label: admin ? "Positions" : "Open positions" }}
        description={<>{p.designation} · {salaryText(p.salaryMin, p.salaryMax, p.salaryPeriod)}</>}
        actions={<>
          <CareersLive initialVersion={version} admin={admin} />
          {admin && <>
            {total > 0 && <DownloadButton href={`/app/careers/positions/${p.id}/export${status ? `?status=${status}` : ""}`}>Export to Excel</DownloadButton>}
            <LinkButton href={`/app/careers/positions/${p.id}/edit`} variant="secondary"><PencilLine className="size-4" aria-hidden /> Edit</LinkButton>
            {p.status === "DRAFT" && <ActionButton variant="primary" size="md" action={setPositionStatusAction.bind(null, p.id, "OPEN")}
              confirm={`Publish “${p.title}”? Every team member sees it in Careers, gets a notification and can upload resumes for it.`}>Publish</ActionButton>}
            {p.status === "OPEN" && <ActionButton size="md" action={setPositionStatusAction.bind(null, p.id, "CLOSED")}
              confirm={`Close “${p.title}”? It stops taking resumes and leaves the team's Open positions. The ${total} resume${total === 1 ? "" : "s"} already uploaded stay here to review, and you can open it again later.`}>Close position</ActionButton>}
            {p.status === "CLOSED" && <ActionButton variant="primary" size="md" action={setPositionStatusAction.bind(null, p.id, "OPEN")}
              confirm={`Open “${p.title}” again? The team sees it in Open positions once more, is notified, and can upload resumes for it.`}>Open again</ActionButton>}
          </>}
        </>} />

      {sp.saved === "published" && <div className="mb-4"><Notice tone="ok">Position created and published. Every team member can see it in Careers and has been notified.</Notice></div>}
      {sp.saved === "updated" && <div className="mb-4"><Notice tone="ok">Changes saved.</Notice></div>}
      {sp.saved === "draft" && <div className="mb-4"><Notice tone="info">Saved as a draft — only administrators can see it. Publish it when it is ready.</Notice></div>}
      {p.status === "DRAFT" && sp.saved !== "draft" && <div className="mb-4"><Notice tone="info">This position is a draft: the team cannot see it and no resumes can be uploaded yet. Publish it when it is ready.</Notice></div>}
      {p.status === "CLOSED" && (
        <div className="mb-4">
          <Notice tone="warn">
            {admin
              ? `Closed${p.closedAt ? ` on ${day(p.closedAt)}` : ""}: it takes no new resumes and the team no longer sees it in Open positions. The candidates below can still be reviewed and emailed. Use “Open again” to take more resumes.`
              : `This position was closed${p.closedAt ? ` on ${day(p.closedAt)}` : ""} and no longer takes resumes. Your uploads for it are below.`}
          </Notice>
        </div>
      )}

      {admin && total > 0 && (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Resumes" value={total} icon={<Users />} href={here({ status: null })} active={!status} />
          <Stat label="Candidates who replied" value={replied} tone="ok" icon={<Inbox />} />
          <Stat label="Not reviewed yet" value={count.NEW ?? 0} tone="info" icon={<Tag />} href={here({ status: status === "NEW" ? null : "NEW" })} active={status === "NEW"} />
          <Stat label="Selected" value={count.SELECTED ?? 0} tone="ok" icon={<UserCheck />} href={here({ status: status === "SELECTED" ? null : "SELECTED" })} active={status === "SELECTED"} />
        </div>
      )}

      <div className={clsx("grid grid-cols-1 gap-6", p.status === "OPEN" && "xl:grid-cols-[minmax(0,1fr)_minmax(0,25rem)]")}>
        <div className="min-w-0 space-y-6">
          <Card title={admin ? "Candidates for this position" : "Resumes you uploaded for it"} icon={<Users />} padded={resumes.length === 0 && !admin}
            actions={admin && total > 0 ? <Link href={`/app/careers?tab=all&position=${p.id}`} className="text-sm font-medium text-brand-700 hover:underline">Open in All resumes</Link> : undefined}>
            {admin && total > 0 && (
              <nav aria-label="Filter by status" className="flex flex-wrap gap-1.5 border-b border-line px-4 py-3">
                <Chip href={here({ status: null })} active={!status} label="All" n={total} />
                {Object.entries(CAREER_STATUSES).map(([k, v]) => <Chip key={k} href={here({ status: k })} active={status === k} label={v} n={count[k] ?? 0} />)}
              </nav>
            )}
            {resumes.length === 0 ? (
              <div className={admin ? "p-4" : undefined}>
                <EmptyState title={status ? `No ${CAREER_STATUSES[status as keyof typeof CAREER_STATUSES].toLowerCase()} candidates` : "No resumes yet"}>
                  {status ? "Choose another status above." : p.status === "OPEN" ? "Upload a candidate's resume with the form — it shows here." : p.status === "DRAFT" ? "Resumes can be uploaded once the position is published." : "No resumes were uploaded for this position."}
                </EmptyState>
              </div>
            ) : (
              <Table minWidth={720}>
                <thead><tr><Th>Candidate</Th><Th>Referred by</Th>{admin && <Th>Uploaded by</Th>}<Th>Email & reply</Th>{admin && <Th>Status</Th>}</tr></thead>
                <tbody>
                  {resumes.map((r) => (
                    <tr key={r.id} className={clsx(r.id === viewId && "bg-paper")}>
                      <Td>
                        <div className="flex items-center gap-2.5">
                          <Avatar name={r.candidateName} size="sm" />
                          <span className="min-w-0">
                            {admin ? <Link href={here({ view: r.id })} scroll={false} className="block font-medium text-ink hover:underline">{r.candidateName}</Link> : <span className="block font-medium text-ink">{r.candidateName}</span>}
                            <span className="block break-all text-xs text-muted">{r.candidateEmail}</span>
                            <span className="block text-[11px] text-muted">{formatDateTime(r.createdAt, tz)} · <span className="font-mono">{r.ref}</span></span>
                          </span>
                        </div>
                      </Td>
                      <Td className="text-sm">{r.referrerName}<span className="block text-[11px] text-muted">{r.referredBy === "SELF" ? "Team member" : `Shared by someone else${r.referrerPhone ? ` · ${r.referrerPhone}` : ""}`}</span></Td>
                      {admin && <Td className="text-sm">{r.uploadedBy?.name ?? "—"}</Td>}
                      <Td><div className="space-y-1.5"><MailBadge status={r.mailStatus} at={r.mailedAt} tz={tz} />{admin && <ReplyCell r={r} now={now} />}</div></Td>
                      {admin && (
                        <Td>
                          <div className="flex flex-col items-start gap-1.5">
                            <StatusBadge status={r.status} />
                            <Link href={here({ view: r.id })} scroll={false} className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-medium text-brand-700 hover:underline">Open <ArrowUpRight className="size-3.5" aria-hidden /></Link>
                          </div>
                        </Td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <Card title="About the role" icon={<FileText />} actions={admin ? <Badge tone={TONE[p.status as keyof typeof TONE] ?? "neutral"}>{POSITION_STATUSES[p.status as keyof typeof POSITION_STATUSES] ?? p.status}</Badge> : undefined}>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
              <div><dt className="text-xs text-muted">Designation</dt><dd className="font-medium text-ink">{p.designation}</dd></div>
              <div><dt className="text-xs text-muted">Expected salary</dt><dd className="flex items-center gap-1 font-medium text-ink"><IndianRupee className="size-3.5 text-muted" aria-hidden />{salaryText(p.salaryMin, p.salaryMax, p.salaryPeriod)}</dd></div>
              <div><dt className="text-xs text-muted">{p.publishedAt ? "Posted" : "Created"}</dt><dd className="text-ink">{day(p.publishedAt ?? p.createdAt)}{admin && p.createdBy ? <span className="text-muted"> · by {p.createdBy.name}</span> : null}</dd></div>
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

          {admin && (
            <div className="flex flex-wrap items-center justify-end gap-3">
              {total === 0
                ? <ActionButton variant="ghost" action={deletePositionAction.bind(null, p.id)} confirm={`Remove the position “${p.title}” for good? It has no resumes.`}>Remove this position</ActionButton>
                : <p className="text-xs text-muted">A position with resumes cannot be removed{p.status === "OPEN" ? " — close it instead" : ""}; its candidates keep it.</p>}
            </div>
          )}
        </div>

        {p.status === "OPEN" && (
          <div className="order-first xl:order-none xl:sticky xl:top-20 xl:self-start">
            <Card title="Upload candidate resume" icon={<Send />}>
              <UploadForm selfName={selfName} team={team.map((e) => `${e.firstName} ${e.lastName ?? ""}`.trim())} position={{ id: p.id, title: p.title, designation: p.designation }} />
            </Card>
            <p className="mt-3 px-1 text-xs leading-relaxed text-muted">The details are read from the resume and shown to you before anything is sent. The candidate is emailed at once and asked for their CTC, notice period, interview slots and location.</p>
          </div>
        )}
      </div>

      {detail && <Detail d={detail} tz={tz} closeHref={here({ view: null })} positions={allPositions} />}
    </>
  );
}

function Chip({ href, active, label, n }: { href: string; active: boolean; label: string; n: number }) {
  return (
    <Link href={href} scroll={false} aria-current={active ? "page" : undefined}
      className={clsx("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors", active ? "border-brand-700 bg-brand-700 text-white" : "border-line bg-surface text-ink hover:bg-subtle", !n && !active && "opacity-60")}>
      {label}<span className={clsx("tabular-nums", active ? "text-white/80" : "text-muted")}>{n}</span>
    </Link>
  );
}
