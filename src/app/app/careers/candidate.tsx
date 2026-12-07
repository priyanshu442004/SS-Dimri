import { clsx } from "clsx";
import { Inbox, MailCheck, MailWarning, MailX, Send } from "lucide-react";
import { formatDateTime } from "@/lib/dates";
import { Badge } from "@/components/ui";
import { CAREER_STATUSES, MAIL_STATUSES } from "@/lib/services/careers";
import { DETAIL_FIELDS, DETAIL_LABELS, type DetailField } from "@/lib/careers/reply-parse";

// Badges shared by the Careers pages: review status, email status and the candidate's reply.

export const STATUS_TONE = { NEW: "brand", SHORTLISTED: "info", INTERVIEW: "warn", SELECTED: "ok", ON_HOLD: "neutral", REJECTED: "danger" } as const;
const MAIL_TONE = { PENDING: "neutral", SENT: "ok", FAILED: "danger", SKIPPED: "info", BOUNCED: "danger", TEST: "neutral" } as const;
const MAIL_ICON = { PENDING: Send, SENT: MailCheck, FAILED: MailX, SKIPPED: MailCheck, BOUNCED: MailWarning, TEST: Send } as const;
export const SOURCE_LABEL: Record<string, string> = { RESUME: "From the resume", CHECKED: "Checked by the uploader", TYPED: "Typed by the uploader" };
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
