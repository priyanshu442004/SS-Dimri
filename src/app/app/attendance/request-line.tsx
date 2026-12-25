import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import { formatDate, formatDateTime } from "@/lib/dates";
import { KIND_LABEL } from "@/lib/services/attendance-requests";
import type { withOtherSeniors } from "@/lib/services/request-routing";

const nameOf = (e: { firstName: string; lastName: string | null } | null) => (e ? [e.firstName, e.lastName].filter(Boolean).join(" ") : "the administrators");

/** Where the person sits, the client the request is for, its proof, and whether it came up a level (S.No. 233). */
export function RouteLine({ r, clientName }: { r: { sittingAt?: string | null; approverLevel?: number; proofFileId?: string | null; client?: { tradeName: string } | null }; clientName?: string }) {
  const client = r.client?.tradeName ?? clientName;
  if (!r.sittingAt && !client && !r.approverLevel && !r.proofFileId) return null;
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
      {r.sittingAt && <span>Sitting at: <span className="font-medium text-ink">{r.sittingAt}</span></span>}
      {client && <span>Work for: <span className="font-medium text-ink">{client}</span></span>}
      {r.proofFileId && <a href={`/api/files/${r.proofFileId}`} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-700 hover:underline">View proof</a>}
      {!!r.approverLevel && <Badge tone="warn">Moved up {r.approverLevel} level{r.approverLevel === 1 ? "" : "s"}</Badge>}
    </p>
  );
}

const WHAT: Record<string, string> = { ...KIND_LABEL, LEAVE: "Leave", LEAVE_CANCEL: "Leave cancellation" };

/** Requests of my people that another senior is deciding now: to follow only. */
export function FollowingCard({ rows, tz }: { rows: Awaited<ReturnType<typeof withOtherSeniors>>; tz: string }) {
  if (!rows.length) return null;
  return (
    <Card title={`With other seniors (${rows.length})`}>
      <p className="mb-3 text-xs text-muted">For your information: each request is decided by one senior and moves one level up when it is not acted on in time.</p>
      <ul className="divide-y divide-line text-sm">
        {rows.slice(0, 30).map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span><span className="font-medium">{nameOf(r.employee)}</span> · {WHAT[r.what] ?? r.what} · {formatDate(r.date)}</span>
            <span className="text-xs text-muted">With {nameOf(r.approver)}{r.approverSince ? ` since ${formatDateTime(r.approverSince, tz)}` : ""}</span>
          </li>
        ))}
      </ul>
      {rows.length > 30 && <p className="mt-2 text-xs text-muted">and {rows.length - 30} more. <Link href="/app/notifications?tab=requests" className="underline">All requests</Link></p>}
    </Card>
  );
}
