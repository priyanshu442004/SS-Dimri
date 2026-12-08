import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { clsx } from "clsx";
import { Award, Bot, BriefcaseBusiness, Download, FileText, FolderKanban, GraduationCap, Inbox, Mail, MailCheck, MailWarning, MapPin, Phone, Send, Sparkles, Tag, Trash2, UserRound } from "lucide-react";
import { formatDateTime } from "@/lib/dates";
import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui";
import { CAREER_STATUSES, resumeDetail } from "@/lib/services/careers";
import { DETAIL_FIELDS, DETAIL_LABELS } from "@/lib/careers/reply-parse";
import { asProfile, type ResumeProfile } from "@/lib/careers/profile-shape";
import { candidateDetailsAction, deleteResumeAction, followUpAction, moveResumeAction, reprofileAction, rereadReplyAction, resendAction, updateResumeAction } from "./actions";
import { CandidateDetailsForm, FollowUpForm, MoveForm, ResendForm, StatusForm } from "./forms";
import { CANDIDATE_HEADERS, candidateCells } from "@/lib/careers/profile-shape";
import { MailBadge, SOURCE_LABEL, StatusBadge } from "./candidate";
import { LinkedInLink } from "./candidate-table";

// A candidate's own page (client feedback 7 Dec 2026, replacing the side panel): the profile AI read
// from the resume — summary, experience, education, skills, projects, certificates, location, LinkedIn —
// with the candidate's reply and the email conversation; on the right the review, the application
// (position, referral, resume file) and the administrator's actions. The uploader sees their own
// candidate without the replies and administrator actions.

type D = NonNullable<Awaited<ReturnType<typeof resumeDetail>>>;

function Section({ title, icon, children, actions, d = 0, className }: { title: string; icon: ReactNode; children: ReactNode; actions?: ReactNode; d?: number; className?: string }) {
  return (
    <section className={clsx("ops-rise rounded-xl border border-line bg-surface", className)} style={{ "--d": `${d}ms` } as CSSProperties}>
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink [&_svg]:size-4 [&_svg]:text-muted">{icon}{title}</h2>
        {actions}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted">{children}</p>;

function followUpSubject(d: D) {
  const last = [...d.replies].reverse().find((r) => r.kind === "REPLY" || r.kind === "FOLLOW_UP");
  const base = (last?.subject ?? d.email.subject).replace(/^(?:\s*(?:re|fwd?|aw)\s*:\s*)+/i, "");
  return `Re: ${base}`;
}

function Fact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <span className="inline-flex items-center gap-1.5 text-sm text-ink [&_svg]:size-3.5 [&_svg]:text-muted">{icon}{children}</span>;
}

function ProfileHeader({ d, p, tz }: { d: D; p: ResumeProfile | null; tz: string }) {
  const location = d.currentLocation ?? p?.location;
  return (
    <section className="ops-rise overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-start gap-4 bg-gradient-to-br from-brand-50/70 via-surface to-surface p-5">
        <span className="grid size-14 shrink-0 place-items-center rounded-full bg-brand-700 font-editorial text-xl text-white" aria-hidden>{d.candidateName.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-editorial text-2xl text-ink">{d.candidateName}</h1>
            {d.admin && <StatusBadge status={d.status} />}
            {d.duplicates.length > 0 && <Badge tone="warn">Duplicate candidate — also {d.duplicates.join(", ")}</Badge>}
          </div>
          {p?.summary
            ? <p className="mt-1 max-w-3xl text-[15px] leading-relaxed text-ink/85">{p.summary}</p>
            : <p className="mt-1 text-sm text-muted">{d.profileStatus === "PENDING" ? "AI is reading the resume — the profile appears here in a few seconds (refresh the page)." : d.profileStatus === "NONE" ? "The file has no readable text, so no profile could be read." : "The profile has not been read from this resume yet."}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
            {p?.totalExperience && <Fact icon={<BriefcaseBusiness />}>{p.totalExperience}</Fact>}
            {location && <Fact icon={<MapPin />}>{location}</Fact>}
            <Fact icon={<Mail />}><a href={`mailto:${d.candidateEmail}`} className="break-all hover:underline">{d.candidateEmail}</a></Fact>
            {d.candidatePhone && <Fact icon={<Phone />}><a href={`tel:${d.candidatePhone}`} className="font-mono hover:underline">{d.candidatePhone}</a></Fact>}
            <LinkedInLink url={p?.linkedin} />
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          {d.file && !d.file.deletedAt && (
            <a href={`/api/files/${d.file.id}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-ink hover:bg-subtle">
              <Download className="size-4" aria-hidden />Resume
            </a>
          )}
          <span className="text-[11px] text-muted">Ref <span className="font-mono">{d.ref}</span> · {formatDateTime(d.createdAt, tz)}</span>
        </div>
      </div>
    </section>
  );
}

function ProfileSections({ d, p }: { d: D; p: ResumeProfile | null }) {
  const reread = d.admin && d.file && !d.file.deletedAt
    ? <ActionButton action={reprofileAction.bind(null, d.id)} variant="ghost"><Sparkles className="size-3.5" aria-hidden />{p ? "Read again" : "Read with AI"}</ActionButton>
    : undefined;
  return (
    <>
      <Section title="Key skills" icon={<Sparkles />} d={30} actions={reread}>
        {p?.skills.length ? (
          <ul className="flex flex-wrap gap-1.5">{p.skills.map((s) => <li key={s} className="rounded-full border border-line bg-paper px-2.5 py-1 text-xs font-medium text-ink">{s}</li>)}</ul>
        ) : <Empty>{p ? "No skills listed in the resume." : "Shown once the resume has been read."}</Empty>}
      </Section>

      <Section title={`Experience${p?.totalExperience ? ` · ${p.totalExperience}` : ""}`} icon={<BriefcaseBusiness />} d={60}>
        {p?.experience.length ? (
          <ol className="relative space-y-4 before:absolute before:inset-y-1 before:left-[5px] before:w-px before:bg-line">
            {p.experience.map((e, i) => (
              <li key={i} className="relative pl-6">
                <span className={clsx("absolute left-0 top-1.5 size-[11px] rounded-full border-2 bg-surface", i === 0 ? "border-brand-700" : "border-line")} aria-hidden />
                <p className="text-sm font-medium text-ink">{e.role}{e.company && <span className="font-normal text-muted"> · {e.company}</span>}</p>
                {e.period && <p className="text-xs text-muted">{e.period}</p>}
                {e.summary && <p className="mt-1 text-sm leading-relaxed text-ink/80">{e.summary}</p>}
              </li>
            ))}
          </ol>
        ) : <Empty>{p ? (p.totalExperience ?? "No work experience in the resume.") : "Shown once the resume has been read."}</Empty>}
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Education" icon={<GraduationCap />} d={90}>
          {p?.education.length ? (
            <ul className="space-y-3">
              {p.education.map((e, i) => (
                <li key={i}>
                  <p className="text-sm font-medium text-ink">{e.degree}</p>
                  <p className="text-xs text-muted">{[e.institute, e.year, e.score].filter(Boolean).join(" · ") || "—"}</p>
                </li>
              ))}
            </ul>
          ) : <Empty>{p ? "No education listed." : "Shown once the resume has been read."}</Empty>}
        </Section>
        <Section title="Certificates" icon={<Award />} d={110}>
          {p?.certificates.length ? (
            <ul className="space-y-1.5">{p.certificates.map((c, i) => <li key={i} className="flex gap-2 text-sm text-ink"><Award className="mt-0.5 size-3.5 shrink-0 text-marigold" aria-hidden />{c}</li>)}</ul>
          ) : <Empty>{p ? "No certificates listed." : "Shown once the resume has been read."}</Empty>}
        </Section>
      </div>

      <Section title="Projects" icon={<FolderKanban />} d={130}>
        {p?.projects.length ? (
          <ul className="grid gap-3 sm:grid-cols-2">
            {p.projects.map((x, i) => (
              <li key={i} className="rounded-lg border border-line bg-paper/50 px-3 py-2.5">
                <p className="text-sm font-medium text-ink">{x.name}</p>
                {x.summary && <p className="mt-0.5 text-xs leading-relaxed text-ink/75">{x.summary}</p>}
              </li>
            ))}
          </ul>
        ) : <Empty>{p ? "No projects listed." : "Shown once the resume has been read."}</Empty>}
      </Section>
    </>
  );
}

/** Candidate details for the export (tracker S.No. 166): from the resume / reply; HR / Admin can correct them. */
function CandidateDetails({ d }: { d: D }) {
  const cells = candidateCells(d);
  return (
    <Section title="Candidate details" icon={<UserRound />} d={140}>
      {d.admin ? (
        <details className="group" open={cells.every((c) => !c)}>
          <summary className="mb-3 cursor-pointer list-none">
            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {CANDIDATE_HEADERS.map((h, i) => (
                <div key={h} className={clsx("rounded-lg border px-3 py-2", cells[i] ? "border-line" : "border-dashed border-line")}>
                  <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">{h}</dt>
                  <dd className={clsx("mt-0.5 text-sm", cells[i] ? "text-ink" : "text-muted")}>{cells[i] || "Not in the resume"}</dd>
                </div>
              ))}
            </dl>
            <span className="mt-2 inline-block text-sm font-medium text-brand-700 group-open:hidden">Edit details</span>
          </summary>
          <CandidateDetailsForm action={candidateDetailsAction.bind(null, d.id)} d={d} />
        </details>
      ) : (
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {CANDIDATE_HEADERS.map((h, i) => (
            <div key={h} className="rounded-lg border border-line px-3 py-2">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">{h}</dt>
              <dd className="mt-0.5 text-sm text-ink">{cells[i] || "—"}</dd>
            </div>
          ))}
        </dl>
      )}
    </Section>
  );
}

function ReplyDetails({ d, tz }: { d: D; tz: string }) {
  const has = DETAIL_FIELDS.some((k) => d[k]);
  return (
    <Section title="Details from the candidate's reply" icon={<Inbox />} d={150}>
      {has ? (
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {DETAIL_FIELDS.map((k) => (
            <div key={k} className={clsx("rounded-lg border px-3 py-2", d[k] ? "border-ok/25 bg-ok-bg/50" : "border-dashed border-line")}>
              <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">{DETAIL_LABELS[k]}</dt>
              <dd className={clsx("mt-0.5 text-sm", d[k] ? "font-medium text-ink" : "text-muted")}>{d[k] ?? "Not given"}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <Empty>{d.replyCount ? "The candidate replied (below) but did not give these details in a form that could be read." : d.mailStatus === "SENT" ? "No reply yet. It appears here by itself when the candidate answers." : "No reply — the email has not reached the candidate yet."}</Empty>
      )}
      {d.detailsAt && <p className="mt-2 text-[11px] text-muted">Taken from the reply of {formatDateTime(d.detailsAt, tz)}, as the candidate wrote them.</p>}
    </Section>
  );
}

function Conversation({ d, tz }: { d: D; tz: string }) {
  return (
    <Section title="Email conversation" icon={<MailCheck />} d={170}>
      <ol className="relative space-y-4 before:absolute before:inset-y-1 before:left-[11px] before:w-px before:bg-line">
        <li className="relative pl-8">
          <span className="absolute left-0 top-0.5 grid size-6 place-items-center rounded-full border border-line bg-surface text-brand-700"><Send className="size-3" aria-hidden /></span>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium text-ink">Email to {d.mailTo ?? d.candidateEmail}</span>
            <MailBadge status={d.mailStatus} tz={tz} />
          </div>
          <p className="text-xs text-muted">{d.mailedAt ? `Sent ${formatDateTime(d.mailedAt, tz)}` : "Not sent yet"}{d.mailCount > 1 ? ` · sent ${d.mailCount} times` : ""}{d.replyTo ? ` · replies come to ${d.replyTo}` : ""}</p>
          {d.mailError && <p className="mt-1 rounded-md bg-danger-bg px-2 py-1 text-xs text-danger">{d.mailError}</p>}
          <details className="group mt-2 rounded-lg border border-line bg-paper/60">
            <summary className="cursor-pointer list-none px-3 py-2 text-xs font-medium text-brand-700 [&::-webkit-details-marker]:hidden">
              <span className="group-open:hidden">Show the email that was sent</span><span className="hidden group-open:inline">Hide the email</span>
            </summary>
            <div className="border-t border-line px-3 py-2.5 text-xs">
              <p><span className="text-muted">Subject:</span> {d.email.subject}</p>
              <pre className="mt-2 whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-ink">{d.email.text}</pre>
            </div>
          </details>
        </li>
        {d.replies.map((r) => (
          <li key={r.id} className="relative pl-8">
            <span className={clsx("absolute left-0 top-0.5 grid size-6 place-items-center rounded-full border bg-surface", r.kind === "BOUNCE" ? "border-danger/30 text-danger" : r.kind === "AUTO_REPLY" ? "border-line text-muted" : r.kind === "FOLLOW_UP" ? "border-brand-200 text-brand-700" : "border-ok/30 text-ok")}>
              {r.kind === "BOUNCE" ? <MailWarning className="size-3" aria-hidden /> : r.kind === "AUTO_REPLY" ? <Bot className="size-3" aria-hidden /> : r.kind === "FOLLOW_UP" ? <Send className="size-3" aria-hidden /> : <Inbox className="size-3" aria-hidden />}
            </span>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium text-ink">{r.kind === "BOUNCE" ? "Returned as undeliverable" : r.kind === "AUTO_REPLY" ? "Automatic reply" : r.kind === "FOLLOW_UP" ? `Follow-up by ${r.fromName ?? "an administrator"}` : `Reply from ${r.fromName || r.fromEmail}`}</span>
              {r.kind === "FOLLOW_UP" && <Badge tone={r.status === "SENT" ? "ok" : "danger"}>{r.status === "SENT" ? "Sent" : "Not sent"}</Badge>}
              {r.kind === "REPLY" && <Badge tone={r.status === "APPLIED" ? "ok" : r.status === "FAILED" ? "danger" : "neutral"}>{r.status === "APPLIED" ? "Details read" : r.status === "FAILED" ? "Details not read yet" : r.status === "PROCESSING" ? "Reading…" : "No details found"}</Badge>}
            </div>
            <p className="text-xs text-muted">{formatDateTime(r.receivedAt, tz)} · {r.kind === "FOLLOW_UP" ? `to ${d.mailTo ?? d.candidateEmail}` : r.fromEmail}{r.folder !== "INBOX" && r.folder !== "SENT" ? ` · found in ${r.folder.replace(/^INBOX\./, "")}` : ""}</p>
            {r.kind === "FOLLOW_UP" && r.error && <p className="mt-1 rounded-md bg-danger-bg px-2 py-1 text-xs text-danger">{r.error}</p>}
            <blockquote className={clsx("mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg border px-3 py-2 text-[13px] leading-relaxed text-ink", r.kind === "FOLLOW_UP" ? "border-brand-100 bg-brand-50/60" : "border-line bg-paper/60")}>{r.bodyText}</blockquote>
            {r.kind === "REPLY" && <div className="mt-1.5"><ActionButton action={rereadReplyAction.bind(null, r.id)} variant="ghost">Read the details again</ActionButton></div>}
          </li>
        ))}
        {!d.replies.some((r) => r.kind === "REPLY") && d.mailStatus === "SENT" && (
          <li className="relative pl-8 text-xs text-muted">
            <span className="absolute left-[7px] top-1 size-2.5 rounded-full bg-ok cv-live-dot text-ok" aria-hidden />
            Waiting for the candidate&apos;s reply — it will appear here on its own.
          </li>
        )}
      </ol>
      {d.attempts.length > 0 && (
        <details className="mt-4 text-xs">
          <summary className="cursor-pointer text-muted hover:text-ink">Delivery log ({d.attempts.length})</summary>
          <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
            {d.attempts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                <Badge tone={a.status === "SENT" ? "ok" : a.status === "FAILED" ? "danger" : "neutral"}>{a.status === "SENT" ? "Accepted by the mail server" : a.status === "FAILED" ? "Failed" : "Skipped"}</Badge>{a.template === "careers.follow_up" && <span className="text-muted">Follow-up</span>}
                <span className="break-all">{a.toEmail}</span><span className="text-muted">{formatDateTime(a.createdAt, tz)}</span>
                {a.error && <span className="w-full text-danger">{a.error}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {(d.mailStatus === "SENT" || d.replies.length > 0) && d.mailStatus !== "BOUNCED" && (
        <div className="mt-5 border-t border-line pt-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Write to the candidate</h3>
          <FollowUpForm key={d.replies.length} action={followUpAction.bind(null, d.id)} subject={followUpSubject(d)} />
        </div>
      )}
    </Section>
  );
}

function Application({ d, tz }: { d: D; tz: string }) {
  return (
    <Section title="Application" icon={<UserRound />} d={60}>
      <dl className="space-y-3 text-sm">
        <div><dt className="text-xs text-muted">Position</dt><dd className="text-ink">{d.position ? <Link href={`/app/careers/positions/${d.position.id}`} className="font-medium text-brand-700 hover:underline">{d.position.title}</Link> : "General resume (not for a listed position)"}{d.position ? <span className="block text-xs text-muted">{d.position.designation}{d.position.status === "CLOSED" ? " · closed" : ""}</span> : null}</dd></div>
        <div><dt className="text-xs text-muted">Resume file</dt><dd>{d.file && !d.file.deletedAt ? <a href={`/api/files/${d.file.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 break-all font-medium text-brand-700 hover:underline"><FileText className="size-3.5 shrink-0" aria-hidden />{d.file.originalFileName}</a> : "Removed"}</dd></div>
        <div><dt className="text-xs text-muted">Email address</dt><dd className="break-all text-ink">{d.candidateEmail}<span className="block text-xs text-muted">{SOURCE_LABEL[d.emailSource] ?? d.emailSource}</span></dd></div>
        {d.emailsFound.length > 1 && <div><dt className="text-xs text-muted">Addresses in the resume</dt><dd className="break-all text-ink">{d.emailsFound.join(", ")}</dd></div>}
        <div><dt className="text-xs text-muted">Referred by</dt><dd className="text-ink">{d.referrerName}<span className="block text-xs text-muted">{d.referredBy === "SELF" ? "The team member who uploaded it" : "Shared by someone else"}</span></dd></div>
        {d.referredBy === "OTHER" && (
          <div className="rounded-lg border border-line bg-paper/60 px-3 py-2">
            <dt className="text-xs font-medium text-muted">Contact of the person who shared it</dt>
            <dd className="mt-1 space-y-0.5 text-ink">
              <span className="block">Mobile: {d.referrerPhone ? <a href={`tel:${d.referrerPhone}`} className="font-mono text-brand-700 hover:underline">{d.referrerPhone}</a> : <span className="text-muted">not given</span>}</span>
              <span className="block">Address: {d.referrerAddress ?? <span className="text-muted">not given</span>}</span>
              {d.referrerOther && <span className="block">Other: {d.referrerOther}</span>}
            </dd>
          </div>
        )}
        <div><dt className="text-xs text-muted">Uploaded by</dt><dd className="text-ink">{d.uploadedBy?.name ?? "—"}<span className="block text-xs text-muted">{formatDateTime(d.createdAt, tz)}</span></dd></div>
        {!d.admin && <div><dt className="text-xs text-muted">Email to the candidate</dt><dd><MailBadge status={d.mailStatus} at={d.mailedAt} tz={tz} /></dd></div>}
      </dl>
    </Section>
  );
}

export function CandidateView({ d, tz, positions }: { d: D; tz: string; positions: { id: string; title: string; status: string }[] }) {
  const p = asProfile(d.profile);
  return (
    <div className="space-y-5">
      <ProfileHeader d={d} p={p} tz={tz} />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
          <ProfileSections d={d} p={p} />
          <CandidateDetails d={d} />
          {d.admin && <ReplyDetails d={d} tz={tz} />}
          {d.admin && <Conversation d={d} tz={tz} />}
        </div>
        <aside className="space-y-5 xl:sticky xl:top-20 xl:self-start">
          {d.admin && (
            <Section title="Review" icon={<Tag />} d={30}>
              <StatusForm action={updateResumeAction.bind(null, d.id)} status={d.status} note={d.adminNote ?? ""} statuses={Object.entries(CAREER_STATUSES).map(([value, label]) => ({ value, label }))} />
            </Section>
          )}
          <Application d={d} tz={tz} />
          {d.admin && (
            <>
              <Section title={d.position ? "Move to another position" : "Put under a position"} icon={<BriefcaseBusiness />} d={90}>
                <MoveForm action={moveResumeAction.bind(null, d.id)} current={d.position?.id ?? ""}
                  options={positions.map((x) => ({ value: x.id, label: `${x.title}${x.status === "OPEN" ? "" : x.status === "DRAFT" ? " (draft)" : " (closed)"}` }))} />
              </Section>
              <Section title="Email again" icon={<Send />} d={120}>
                <ResendForm action={resendAction.bind(null, d.id)} email={d.candidateEmail} />
              </Section>
              <div className="flex justify-end">
                <ActionButton variant="ghost" action={deleteResumeAction.bind(null, d.id)} confirm={`Remove ${d.candidateName}'s resume, its replies and the file? This cannot be undone.`}>
                  <Trash2 className="size-3.5" aria-hidden />Remove this resume
                </ActionButton>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
