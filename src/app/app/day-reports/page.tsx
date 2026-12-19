import { NO_EMPLOYEE } from "@/lib/ids";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { formatDate, formatDateTime } from "@/lib/dates";
import { EmptyState, Notice, PageHeader, StatusBadge, Table, Td, Th } from "@/components/ui";
import { FileText } from "lucide-react";

/**
 * Day reports written until 18 Dec 2026, to read only. The EOD report took their place (S.No. 193): both asked for the
 * same thing (done, pending, new work) and went to the same manager.
 */
export default async function DayReportsPage() {
  const ctx = await requireCapability("dayreport.submit");
  const all = can(ctx, "dayreport.view_all");
  const me = ctx.employee?.id ?? NO_EMPLOYEE;
  const reports = await prisma.dayReport.findMany({
    where: { organizationId: ctx.organization.id, ...(all ? {} : { OR: [{ reportingEmployeeId: me }, { recipients: { some: { recipientEmployeeId: me } } }] }) },
    orderBy: [{ reportDate: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: { reportingEmployee: { select: { firstName: true, lastName: true } }, recipients: { include: { recipient: { select: { firstName: true } } } } },
  });
  return (
    <>
      <PageHeader icon={<FileText />} title="Earlier day reports" description="Kept to read. Day reports are no longer written." />
      <div className="mb-4"><Notice tone="info">The <strong>EOD report</strong> replaced the day report: the same work, pending points and new work, filled from your plan and sent to your Team Lead. <Link href="/app/timesheet?tab=plan" className="font-medium underline">Open my plan &amp; EOD report</Link></Notice></div>
      {reports.length === 0 ? <EmptyState kind="documents" title="No earlier day reports" /> : (
        <Table minWidth={520}>
          <thead><tr><Th>Date</Th><Th>From</Th><Th>Sent to</Th><Th>Status</Th></tr></thead>
          <tbody>
            {reports.map((r) => (
              <tr key={r.id} className="hover:bg-subtle/50">
                <Td><Link href={`/app/day-reports/${r.id}`} className="font-medium text-brand-700 hover:underline">{formatDate(r.reportDate)}</Link>{r.submittedAt && <div className="text-xs text-muted">{formatDateTime(r.submittedAt)}</div>}</Td>
                <Td>{r.reportingEmployee.firstName} {r.reportingEmployee.lastName}</Td>
                <Td className="text-xs">{r.recipients.map((x) => x.recipient.firstName).join(", ") || "—"}</Td>
                <Td><StatusBadge status={r.status} /></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
