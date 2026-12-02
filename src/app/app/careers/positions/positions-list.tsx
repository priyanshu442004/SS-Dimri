import Link from "next/link";
import type { CSSProperties } from "react";
import { clsx } from "clsx";
import { ArrowUpRight, BriefcaseBusiness, IndianRupee, Paperclip, Plus } from "lucide-react";
import { dateOnly, formatDate, isoDateInTz } from "@/lib/dates";
import { Badge, EmptyState, LinkButton } from "@/components/ui";
import { POSITION_STATUSES, salaryText } from "@/lib/domain/job-openings";
import type { listPositions } from "@/lib/services/job-openings";

type Row = Awaited<ReturnType<typeof listPositions>>[number];
const TONE = { OPEN: "ok", DRAFT: "neutral", CLOSED: "danger" } as const;

/**
 * The Positions tab of Careers. Administrators: open positions, then drafts (only they see them), then
 * closed ones — each with its resumes, replies and how many are not reviewed yet. Team members: the
 * open positions, each opening its page to upload a resume.
 */
export function PositionsList({ rows, admin, tz }: { rows: Row[]; admin: boolean; tz: string }) {
  if (!rows.length) {
    return (
      <EmptyState kind="documents" title={admin ? "No positions yet" : "No open positions right now"}
        action={admin ? <LinkButton href="/app/careers/positions/new"><Plus className="size-4" aria-hidden /> Create a position</LinkButton> : undefined}>
        {admin
          ? "Start with a position: its title, designation, salary and JD. Once published, the whole team sees it here and uploads candidates' resumes for it."
          : "When the firm publishes an open position it appears here and you get a notification. Open it to upload a candidate's resume."}
      </EmptyState>
    );
  }
  if (!admin) return <Grid rows={rows} admin={false} tz={tz} />;
  const groups = [
    { key: "OPEN", title: "Open", hint: "The team sees these and uploads resumes for them.", rows: rows.filter((r) => r.status === "OPEN") },
    { key: "DRAFT", title: "Drafts", hint: "Only administrators see these. Publish one when it is ready.", rows: rows.filter((r) => r.status === "DRAFT") },
    { key: "CLOSED", title: "Closed", hint: "No new resumes. The candidates stay here to review; open a position again if needed.", rows: rows.filter((r) => r.status === "CLOSED") },
  ];
  return (
    <div className="space-y-6">
      {groups[0].rows.length === 0 && (
        <EmptyState kind="documents" title="No position is open right now"
          action={<LinkButton href="/app/careers/positions/new"><Plus className="size-4" aria-hidden /> New position</LinkButton>}>
          The team cannot upload resumes until a position is open. Publish a draft, open a closed one again, or create a new one.
        </EmptyState>
      )}
      {groups.filter((g) => g.rows.length).map((g) => (
        <section key={g.key} aria-label={`${g.title} positions`}>
          <h2 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-ink">
            {g.title} <span className="font-normal text-muted">({g.rows.length})</span>
            <span className="text-xs font-normal text-muted">{g.hint}</span>
          </h2>
          <Grid rows={g.rows} admin tz={tz} />
        </section>
      ))}
    </div>
  );
}

function Grid({ rows, admin, tz }: { rows: Row[]; admin: boolean; tz: string }) {
  const day = (d: Date) => formatDate(dateOnly(isoDateInTz(d, tz)));
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {rows.map((p, i) => (
        <li key={p.id} className="app-rise" style={{ "--d": `${Math.min(i, 12) * 30}ms` } as CSSProperties}>
          <Link href={`/app/careers/positions/${p.id}`}
            className={clsx("group flex h-full flex-col rounded-xl border border-line bg-surface p-4 shadow-[0_1px_2px_rgb(15_29_51/.04)] transition-[border-color,box-shadow] duration-300 hover:border-ink/20 hover:shadow-[0_14px_30px_-24px_rgb(15_29_51/.5)]", p.status === "CLOSED" && "bg-paper/60")}>
            <div className="flex items-start gap-3">
              <span className={clsx("grid size-10 shrink-0 place-items-center rounded-xl", p.status === "OPEN" ? "bg-brand-50 text-brand-700" : "bg-subtle text-muted")}><BriefcaseBusiness className="size-5" aria-hidden /></span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink group-hover:underline">{p.title}</span>
                  {admin && <Badge tone={TONE[p.status as keyof typeof TONE] ?? "neutral"}>{POSITION_STATUSES[p.status as keyof typeof POSITION_STATUSES] ?? p.status}</Badge>}
                </p>
                <p className="text-sm text-muted">{p.designation}</p>
              </div>
            </div>
            <p className="mt-3 flex items-center gap-1.5 text-sm text-ink"><IndianRupee className="size-3.5 text-muted" aria-hidden />{salaryText(p.salaryMin, p.salaryMax, p.salaryPeriod)}</p>
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">{p.description}</p>
            {admin && (
              <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-paper px-2 py-1.5"><dt className="text-[11px] text-muted">Resumes</dt><dd className="font-semibold text-ink">{p.resumes}</dd></div>
                <div className="rounded-lg bg-paper px-2 py-1.5"><dt className="text-[11px] text-muted">Replied</dt><dd className="font-semibold text-ok">{p.replied}</dd></div>
                <div className="rounded-lg bg-paper px-2 py-1.5"><dt className="text-[11px] text-muted">To review</dt><dd className={clsx("font-semibold", p.toReview ? "text-brand-700" : "text-muted")}>{p.toReview}</dd></div>
              </dl>
            )}
            <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 text-xs text-muted">
              <span>{p.status === "CLOSED" && p.closedAt ? `Closed ${day(p.closedAt)}` : p.publishedAt ? `Posted ${day(p.publishedAt)}` : `Created ${day(p.createdAt)}`}</span>
              {p.jdFile && !p.jdFile.deletedAt && <span className="inline-flex items-center gap-1"><Paperclip className="size-3" aria-hidden />JD attached</span>}
              {!admin && p.resumes > 0 && <span>You uploaded {p.resumes}</span>}
              <span className="ml-auto inline-flex items-center gap-1 font-medium text-brand-700">
                {admin ? (p.status === "DRAFT" ? "Open to publish" : "Open candidates") : "View & upload resume"} <ArrowUpRight className="size-3.5" aria-hidden />
              </span>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
