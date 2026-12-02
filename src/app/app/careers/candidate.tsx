import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { clsx } from "clsx";
import { Bot, BriefcaseBusiness, FileText, Inbox, MailCheck, MailWarning, MailX, Send, Tag, UserRound } from "lucide-react";
import { formatDateTime } from "@/lib/dates";
import { ActionButton } from "@/components/action-button";
import { Avatar, Badge } from "@/components/ui";
import { CAREER_STATUSES, MAIL_STATUSES, resumeDetail } from "@/lib/services/careers";
import { DETAIL_FIELDS, DETAIL_LABELS, type DetailField } from "@/lib/careers/reply-parse";
import { deleteResumeAction, followUpAction, moveResumeAction, rereadReplyAction, resendAction, updateResumeAction } from "./actions";
import { CandidatePanel, FollowUpForm, MoveForm, ResendForm, StatusForm } from "./forms";

// The pieces of Careers shared by the Careers page and each position's page: the email and reply
// badges, and the candidate panel that slides in when an administrator opens a resume.

export const STATUS_TONE = { NEW: "brand", SHORTLISTED: "info", INTERVIEW: "warn", SELECTED: "ok", ON_HOLD: "neutral", REJECTED: "danger" } as const;
const MAIL_TONE = { PENDING: "neutral", SENT: "ok", FAILED: "danger", SKIPPED: "info", BOUNCED: "danger", TEST: "neutral" } as const;
const MAIL_ICON = { PENDING: Send, SENT: MailCheck, FAILED: MailX, SKIPPED: MailCheck, BOUNCED: MailWarning, TEST: Send } as const;
const SOURCE_LABEL: Record<string, string> = { RESUME: "From the resume", CHECKED: "Checked by the uploader", TYPED: "Typed by the uploader" };
const FRESH_MS = 30 * 60_000;

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status as keyof typeof STATUS_TONE] ?? "neutral"}>{CAREER_STATUSES[status as keyof typeof CAREER_STATUSES] ?? status}</Badge>;
}

type ReplyRow = { id: string; replyCount: number; lastReplyAt: Date | null; mailStatus: string } & Partial<Record<DetailField, string | null>>;

export function MailBadge({ status, at, tz }: { status: string; at?: Date | null; tz: string }) {
  const Icon = MAIL_ICON[status as keyof typeof MAIL_ICON] ?? Send;
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Badge tone={MAIL_TONE[status as keyof typeof MAIL_TONE] ?? "neutral"}><Icon className="size-3" aria-hidden />{MAIL_STATUSES[status as keyof typeof MAIL_STATUSES] ?? status}</Badge>
      {at && status === "SENT" && <span className="text-[11px] text-muted">{formatDateTime(at, tz)}</span>}
    </span>
  );
}

export function ReplyCell({ r, now }: { r: ReplyRow; now: number }) {
  const fresh = r.lastReplyAt && now - r.lastReplyAt.getTime() < FRESH_MS;
  if (!r.replyCount) return <span className="text-xs text-muted">{r.mailStatus === "SENT" ? "Waiting for reply" : "—"}</span>;
  const shown = DETAIL_FIELDS.filter((k) => r[k]);
  return (
    // Keyed on the reply count: a new reply re-mounts the cell, so it glows once as it arrives.
    <div key={`${r.id}-${r.replyCount}`} className={clsx("-mx-1 rounded-lg px-1 py-0.5", fresh && "cv-new")}>
      <span className="flex items-center gap-1.5 text-xs font-medium text-ok">
        <Inbox className="size-3.5" aria-hidden /> Replied{r.replyCount > 1 ? ` (${r.replyCount})` : ""}
        {fresh && <span className="rounded bg-marigold-soft px-1 text-[10px] font-semibold uppercase tracking-wide text-warn">New</span>}
      </span>
      {shown.length > 0 && <span className="mt-0.5 block max-w-[15rem] truncate text-[11px] text-muted" title={shown.map((k) => `${DETAIL_LABELS[k]}: ${r[k]}`).join("\n")}>
        {r.currentCtc ? `Now ${r.currentCtc}` : ""}{r.expectedCtc ? `${r.currentCtc ? " → " : "Expects "}${r.expectedCtc}` : ""}{!r.currentCtc && !r.expectedCtc ? shown.map((k) => r[k]).join(" · ") : ""}
      </span>}
    </div>
  );
}

// ---------------------------------------------------------------- the candidate panel

type D = NonNullable<Awaited<ReturnType<typeof resumeDetail>>>;

function Section({ title, icon, children, d = 0 }: { title: string; icon: ReactNode; children: ReactNode; d?: number }) {
  return (
    <section className="ops-rise rounded-xl border border-line bg-surface" style={{ "--d": `${d}ms` } as CSSProperties}>
      <h3 className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm font-semibold text-ink [&_svg]:size-4 [&_svg]:text-muted">{icon}{title}</h3>
      <div className="p-4">{children}</div>
    </section>
  );
}

function followUpSubject(d: D) {
  const last = [...d.replies].reverse().find((r) => r.kind === "REPLY" || r.kind === "FOLLOW_UP");
  const base = (last?.subject ?? d.email.subject).replace(/^(?:\s*(?:re|fwd?|aw)\s*:\s*)+/i, "");
  return `Re: ${base}`;
}

/** `positions`: where the resume can be moved (every position of the firm). */
export function Detail({ d, tz, closeHref, positions }: { d: D; tz: string; closeHref: string; positions: { id: string; title: string; status: string }[] }) {
  const hasDetails = DETAIL_FIELDS.some((k) => d[k]);
  return (
    <CandidatePanel closeHref={closeHref} title={d.candidateName}>
      <div className="ops-rise flex flex-wrap items-center gap-3">
        <Avatar name={d.candidateName} />
        <div className="min-w-0 flex-1">
          <p className="break-all text-sm text-ink">{d.candidateEmail} <span className="ml-1 text-xs text-muted">· {SOURCE_LABEL[d.emailSource] ?? d.emailSource}</span></p>
          <p className="text-xs text-muted">{d.candidatePhone ? <span className="font-mono">{d.candidatePhone} · </span> : null}Ref <span className="font-mono">{d.ref}</span> · uploaded {formatDateTime(d.createdAt, tz)}</p>
          {d.position && <Link href={`/app/careers/positions/${d.position.id}`} className="mt-1 inline-flex items-center gap-1 rounded-md bg-brand-50 px-1.5 py-0.5 text-xs font-medium text-brand-700 hover:underline"><BriefcaseBusiness className="size-3" aria-hidden />For {d.position.title} · {d.position.designation}</Link>}
        </div>
        <StatusBadge status={d.status} />
      </div>

      <Section title="Details from the candidate" icon={<Inbox />} d={40}>
        {hasDetails ? (
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {DETAIL_FIELDS.map((k) => (
              <div key={k} className={clsx("rounded-lg border px-3 py-2", d[k] ? "border-ok/25 bg-ok-bg/50" : "border-dashed border-line")}>
                <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">{DETAIL_LABELS[k]}</dt>
                <dd className={clsx("mt-0.5 text-sm", d[k] ? "font-medium text-ink" : "text-muted")}>{d[k] ?? "Not given"}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-muted">{d.replyCount ? "The candidate replied (below) but did not give these details in a form that could be read." : d.mailStatus === "SENT" ? "No reply yet. It appears here by itself when the candidate answers." : "No reply — the email has not reached the candidate yet."}</p>
        )}
        {d.detailsAt && <p className="mt-2 text-[11px] text-muted">Taken from the reply of {formatDateTime(d.detailsAt, tz)}, as the candidate wrote them.</p>}
      </Section>

      <Section title="Position, resume & referral" icon={<UserRound />} d={80}>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <div className="sm:col-span-2"><dt className="text-xs text-muted">Open position</dt><dd className="text-ink">{d.position ? <Link href={`/app/careers/positions/${d.position.id}`} className="font-medium text-brand-700 hover:underline">{d.position.title}</Link> : "General resume (not for a listed position)"}{d.position ? <span className="text-xs text-muted"> · {d.position.designation}{d.position.status === "CLOSED" ? " · closed" : ""}</span> : null}</dd></div>
          <div><dt className="text-xs text-muted">Resume</dt><dd>{d.file && !d.file.deletedAt ? <a href={`/api/files/${d.file.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"><FileText className="size-3.5" aria-hidden />{d.file.originalFileName}</a> : "Removed"}</dd></div>
          <div><dt className="text-xs text-muted">Referred by</dt><dd className="text-ink">{d.referrerName} <span className="text-xs text-muted">({d.referredBy === "SELF" ? "the team member who uploaded it" : "shared by someone else"})</span></dd></div>
          <div><dt className="text-xs text-muted">Uploaded by</dt><dd className="text-ink">{d.uploadedBy?.name ?? "—"}</dd></div>
          <div><dt className="text-xs text-muted">Uploaded on</dt><dd className="text-ink">{formatDateTime(d.createdAt, tz)}</dd></div>
          {d.referredBy === "OTHER" && (
            <div className="rounded-lg border border-line bg-paper/60 px-3 py-2 sm:col-span-2">
              <dt className="text-xs font-medium text-muted">Contact of the person who shared it</dt>
              <dd className="mt-1 grid gap-1 text-ink sm:grid-cols-2">
                <span>Mobile: {d.referrerPhone ? <a href={`tel:${d.referrerPhone}`} className="font-mono text-brand-700 hover:underline">{d.referrerPhone}</a> : <span className="text-muted">not given</span>}</span>
                <span>Address: {d.referrerAddress ?? <span className="text-muted">not given</span>}</span>
                {d.referrerOther && <span className="sm:col-span-2">Other details: {d.referrerOther}</span>}
              </dd>
            </div>
          )}
          {d.emailsFound.length > 1 && <div className="sm:col-span-2"><dt className="text-xs text-muted">Addresses in the resume</dt><dd className="break-all text-ink">{d.emailsFound.join(", ")}</dd></div>}
        </dl>
      </Section>

      <Section title="Email conversation" icon={<MailCheck />} d={120}>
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
      </Section>

      {(d.mailStatus === "SENT" || d.replies.length > 0) && d.mailStatus !== "BOUNCED" && (
        <Section title="Write to the candidate" icon={<Send />} d={150}>
          <FollowUpForm key={d.replies.length} action={followUpAction.bind(null, d.id)} subject={followUpSubject(d)} />
        </Section>
      )}

      <Section title="Review" icon={<Tag />} d={160}>
        <StatusForm action={updateResumeAction.bind(null, d.id)} status={d.status} note={d.adminNote ?? ""} statuses={Object.entries(CAREER_STATUSES).map(([value, label]) => ({ value, label }))} />
      </Section>

      <Section title={d.position ? "Position" : "Put under a position"} icon={<BriefcaseBusiness />} d={180}>
        <MoveForm action={moveResumeAction.bind(null, d.id)} current={d.position?.id ?? ""}
          options={positions.map((p) => ({ value: p.id, label: `${p.title}${p.status === "OPEN" ? "" : p.status === "DRAFT" ? " (draft)" : " (closed)"}` }))} />
      </Section>

      <Section title="Email again" icon={<Send />} d={200}>
        <ResendForm action={resendAction.bind(null, d.id)} email={d.candidateEmail} />
      </Section>

      <div className="flex justify-end pb-2">
        <ActionButton variant="ghost" action={deleteResumeAction.bind(null, d.id)} confirm={`Remove ${d.candidateName}'s resume, its replies and the file? This cannot be undone.`}>Remove this resume</ActionButton>
      </div>
    </CandidatePanel>
  );
}
