import type { Metadata } from "next";
import Link from "next/link";
import { DoorOpen } from "lucide-react";
import { requireCapability } from "@/lib/session";
import { formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, EmptyState, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
import { canDecideResignations, firmResignations, myResignations, RESIGNATION_STATUS } from "@/lib/services/resignations";
import { applyResignationAction, decideResignationAction, withdrawResignationAction } from "./actions";
import { ApplyResignationForm, DecideResignationForm } from "./forms";

export const metadata: Metadata = { title: "Resignation" };
const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
const label = (s: string) => RESIGNATION_STATUS[s as keyof typeof RESIGNATION_STATUS] ?? s;

// Resignation (tracker S.No. 190, 18 Dec 2026): staff apply here; administrators accept (with the last working
// day) or not, here or in Notifications → Requests; the acceptance / relieving letter downloads on the letterhead.
export default async function ResignationPage() {
  const ctx = await requireCapability("attendance.mark_own");
  const admin = canDecideResignations(ctx);
  const today = toIsoDate(todayDateOnly(ctx.organization.timezone));
  const [mine, all] = await Promise.all([myResignations(ctx), firmResignations(ctx)]);
  const open = mine.find((r) => r.status === "PENDING" || (r.status === "APPROVED" && !r.exitedAt));
  const pending = all.filter((r) => r.status === "PENDING");

  return (
    <>
      <PageHeader icon={<DoorOpen />} title="Resignation"
        description={admin ? "Resignations applied by the team: accept them with the last working day (or not). The person keeps working until the last working day and moves to Ex-Employees the day after; the acceptance / relieving letter is printed on the letterhead." : "Apply for resignation with your last working day. The administrator accepts it; your acceptance letter, and after your last day your relieving letter, can then be downloaded here."} />
      <div className={`grid grid-cols-1 gap-6 ${ctx.employee && ctx.role !== "OWNER" ? "xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""}`}>
        <div className="min-w-0 space-y-6">
          {admin && (
            <Card title={`Waiting for your decision (${pending.length})`}>
              {pending.length === 0 ? <p className="text-sm text-muted">No resignation is waiting.</p> : (
                <ul className="space-y-3">
                  {pending.map((r) => (
                    <li key={r.id} className="rounded-md border border-line p-3 text-sm">
                      <p className="font-medium"><Link href={`/app/employees/${r.employee.id}`} className="hover:underline">{nameOf(r.employee)}</Link>{r.employee.designation && <span className="text-muted"> · {r.employee.designation.name}</span>}</p>
                      <p className="text-xs text-muted">Resigned on {formatDate(r.resignedOn)} · last working day asked {formatDate(r.lastWorkingDay)}</p>
                      <p className="mt-1">{r.reason}</p>
                      <div className="mt-2"><DecideResignationForm action={decideResignationAction.bind(null, r.id)} lastWorkingDay={toIsoDate(r.lastWorkingDay)} /></div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {admin && (
            <Card title="All resignations" padded={false}>
              {all.length === 0 ? <div className="p-4"><EmptyState kind="inbox" title="No resignation yet">Resignations applied from the ERP appear here.</EmptyState></div> : (
                <Table minWidth={620}>
                  <thead><tr><Th>Team member</Th><Th>Resigned on</Th><Th>Last working day</Th><Th>Status</Th><Th>Decided by</Th></tr></thead>
                  <tbody>
                    {all.map((r) => (
                      <tr key={r.id}>
                        <Td><Link href={`/app/employees/${r.employee.id}`} className="font-medium text-ink hover:underline">{nameOf(r.employee)}</Link><div className="max-w-64 truncate text-xs text-muted" title={r.reason}>{r.reason}</div></Td>
                        <Td className="whitespace-nowrap text-xs">{formatDate(r.resignedOn)}</Td>
                        <Td className="whitespace-nowrap text-xs">{formatDate(r.lastWorkingDay)}</Td>
                        <Td className="text-xs"><StatusBadge status={r.status} label={label(r.status)} />{r.status === "APPROVED" && <div className="mt-1"><a href={`/app/resignation/${r.id}/letter`} className="font-medium text-brand-700 hover:underline">Download letter (PDF)</a></div>}{r.exitedAt && <div className="mt-1"><Badge tone="neutral">Moved to Ex-Employees</Badge></div>}</Td>
                        <Td className="text-xs">{r.decidedBy?.name ?? "—"}{r.decisionNote && <div className="text-muted">{r.decisionNote}</div>}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          )}
          {!admin && !ctx.employee && <EmptyState kind="inbox" title="No employee record">Resignation is applied by staff with an employee record.</EmptyState>}
        </div>
        {ctx.employee && ctx.role !== "OWNER" && (
          <div className="min-w-0 space-y-6">
            <Card title="My resignation">
              {open ? (
                <div className="space-y-2 text-sm">
                  <p><StatusBadge status={open.status} label={label(open.status)} /></p>
                  <p>Resigned on <b>{formatDate(open.resignedOn)}</b> · last working day <b>{formatDate(open.lastWorkingDay)}</b></p>
                  {open.decidedBy && <p className="text-xs text-muted">{open.decidedBy.name}{open.decisionNote ? `: ${open.decisionNote}` : ""}</p>}
                  {open.status === "APPROVED" && <a href={`/app/resignation/${open.id}/letter`} className="inline-block font-medium text-brand-700 hover:underline">Download your {toIsoDate(open.lastWorkingDay) < today ? "relieving" : "acceptance"} letter (PDF)</a>}
                  {open.status === "PENDING" && <ActionButton variant="ghost" action={withdrawResignationAction.bind(null, open.id)} confirm="Withdraw your resignation?">Withdraw</ActionButton>}
                </div>
              ) : <ApplyResignationForm action={applyResignationAction} today={today} />}
            </Card>
            {mine.filter((r) => r !== open).length > 0 && (
              <Card title="Earlier">
                <ul className="divide-y divide-line text-sm">{mine.filter((r) => r !== open).map((r) => <li key={r.id} className="flex justify-between gap-2 py-1.5"><span>{formatDate(r.resignedOn)} → {formatDate(r.lastWorkingDay)}</span><StatusBadge status={r.status} label={label(r.status)} /></li>)}</ul>
              </Card>
            )}
          </div>
        )}
      </div>
    </>
  );
}
