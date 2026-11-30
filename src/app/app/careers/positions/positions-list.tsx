import Link from "next/link";
import type { CSSProperties } from "react";
import { ArrowUpRight, BriefcaseBusiness, IndianRupee, Paperclip, Plus } from "lucide-react";
import { dateOnly, formatDate, isoDateInTz } from "@/lib/dates";
import { Badge, EmptyState, LinkButton } from "@/components/ui";
import { POSITION_STATUSES, salaryText } from "@/lib/domain/job-openings";
import type { listPositions } from "@/lib/services/job-openings";

type Row = Awaited<ReturnType<typeof listPositions>>[number];
const TONE = { OPEN: "ok", DRAFT: "neutral", CLOSED: "danger" } as const;

/** The "Open positions" tab of Careers: a card per position, opening its page (details + upload). */
export function PositionsList({ rows, admin, tz }: { rows: Row[]; admin: boolean; tz: string }) {
  const day = (d: Date) => formatDate(dateOnly(isoDateInTz(d, tz)));
  if (!rows.length) {
    return (
      <EmptyState kind="documents" title={admin ? "No open positions yet" : "No open positions right now"}
        action={admin ? <LinkButton href="/app/careers/positions/new"><Plus className="size-4" aria-hidden /> Create a position</LinkButton> : undefined}>
        {admin ? "Create a position with its designation, salary and JD. Once published, the whole team sees it here and can upload candidates' resumes for it." : "When the firm publishes an open position it appears here. You can still upload a resume with the form."}
      </EmptyState>
    );
  }
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {rows.map((p, i) => (
        <li key={p.id} className="app-rise" style={{ "--d": `${Math.min(i, 12) * 30}ms` } as CSSProperties}>
          <Link href={`/app/careers/positions/${p.id}`}
            className="group flex h-full flex-col rounded-xl border border-line bg-surface p-4 shadow-[0_1px_2px_rgb(15_29_51/.04)] transition-[border-color,box-shadow] duration-300 hover:border-ink/20 hover:shadow-[0_14px_30px_-24px_rgb(15_29_51/.5)]">
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700"><BriefcaseBusiness className="size-5" aria-hidden /></span>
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
            <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 text-xs text-muted">
              <span>{p.publishedAt ? `Posted ${day(p.publishedAt)}` : `Created ${day(p.createdAt)}`}</span>
              {p.jdFile && !p.jdFile.deletedAt && <span className="inline-flex items-center gap-1"><Paperclip className="size-3" aria-hidden />JD attached</span>}
              <span>{admin ? `${p.resumes} resume${p.resumes === 1 ? "" : "s"}` : p.resumes ? `You uploaded ${p.resumes}` : ""}</span>
              <span className="ml-auto inline-flex items-center gap-1 font-medium text-brand-700">{p.status === "OPEN" ? "View & upload resume" : "View"} <ArrowUpRight className="size-3.5" aria-hidden /></span>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
