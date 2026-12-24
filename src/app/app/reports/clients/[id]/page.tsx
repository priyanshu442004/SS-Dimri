import Link from "next/link";
import { clientScope } from "@/lib/services/clients";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { formatDate, formatDateTime, isoDateInTz, minutesToHhmm } from "@/lib/dates";
import { buildClientReport } from "@/lib/services/client-report";
import { Card, DetailList, EmptyState, humanize, PageHeader, Stat, StatusBadge, TabNav, Table, Td, Th } from "@/components/ui";
import { saveSnapshotAction, setObservationAction } from "../actions";
import { ObservationForm, PrintButton, SnapshotForm } from "./forms";
import { BarList, ChartCard, TrendLine } from "@/components/charts";

const inr = (n: number) => `₹ ${n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export default async function ClientReportPage({ params, searchParams }: PageProps<"/app/reports/clients/[id]">) {
  const ctx = await requireCapability("reports.client");
  const { id } = await params;
  const sp = await searchParams;
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  const from = typeof sp.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : `${today.slice(0, 7)}-01`;
  const to = typeof sp.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : today;
  const tab = sp.tab === "dues" ? "dues" : sp.tab === "history" ? "history" : "report";

  const exists = await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id }] }, select: { id: true } });
  if (!exists) notFound();
  const r = await buildClientReport(ctx.organization.id, id, from, to);
  const base = `/app/reports/clients/${id}?from=${from}&to=${to}`;

  return (
    <>
      <PageHeader
        title={`Client report — ${r.client.tradeName}`}
        back={{ href: "/app/reports/clients", label: "Client reports" }}
        description={`${r.client.code ?? ""} · ${r.client.constitution ?? ""} · GSTIN ${r.client.gstins.join(", ") || "—"} · ${formatDate(new Date(from))} – ${formatDate(new Date(to))}`}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <PrintButton />
            <a href={`/app/reports/clients/${id}/export?from=${from}&to=${to}`} className="inline-flex h-10 items-center rounded-md border border-line bg-surface px-4 text-sm font-medium hover:bg-subtle">Client-facing CSV</a>
          </div>
        }
      />
      <form className="mb-4 flex flex-wrap items-end gap-2 text-sm print:hidden">
        <input type="hidden" name="tab" value={tab} />
        <label><span className="mb-1 block font-medium">From</span><input type="date" name="from" defaultValue={from} className="h-10 rounded-md border border-line bg-surface px-2" /></label>
        <label><span className="mb-1 block font-medium">To</span><input type="date" name="to" defaultValue={to} className="h-10 rounded-md border border-line bg-surface px-2" /></label>
        <button className="h-10 rounded-md border border-line bg-surface px-4 hover:bg-subtle">Update period</button>
      </form>
      <TabNav
        current={tab}
        tabs={[
          { key: "report", label: "Report (13A)", href: base },
          { key: "dues", label: "Client pending report — dues (13B)", href: `${base}&tab=dues` },
          { key: "history", label: "Saved snapshots", href: `${base}&tab=history` },
        ]}
      />

      {tab === "report" && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="Team involved" value={r.team.length} />
            <Stat label="Hours recorded" value={minutesToHhmm(r.team.reduce((s, t) => s + t.minutes, 0))} hint={`${minutesToHhmm(r.team.reduce((s, t) => s + t.reviewedMinutes, 0))} reviewed`} />
            <Stat label="Pending — our side" value={r.pendingOurSide.filter((p) => p.status !== "CLOSED").length} />
            <Stat label="Pending — client side" value={r.pendingClientSide.filter((p) => p.status !== "CLOSED").length} />
            <Stat label="Outstanding dues" value={inr(r.duesOutstanding)} />
          </div>

          <Card title="Team list & team-wise work" padded={false}>
            <p className="px-4 pt-3 text-xs text-muted print:px-0">Hours are taken from timesheet entries dated in this period: <em>recorded</em> includes entries not yet reviewed; <em>reviewed</em> counts only entries a leader has marked reviewed. Committed work is listed separately below.</p>
            {r.team.length === 0 ? <p className="p-4 text-sm text-muted">No team activity in this period.</p> : (
              <Table minWidth={640}>
                <thead><tr><Th>Team member</Th><Th>Allocated</Th><Th>Hours recorded</Th><Th>Of which reviewed</Th><Th>Transactions / entries</Th><Th>Tasks completed</Th><Th>Open tasks</Th></tr></thead>
                <tbody>
                  {r.team.map((t) => (
                    <tr key={t.name}>
                      <Td className="font-medium"><Link href={`/app/employees/${t.id}`} className="text-brand-700 hover:underline">{t.name}</Link><div className="text-xs font-normal text-muted">{t.designation}</div></Td>
                      <Td>{t.allocated ? <Link href={`/app/allocations?client=${id}`} className="text-brand-700 hover:underline">Yes</Link> : "—"}</Td>
                      <Td><Link href={`/app/timesheet?tab=log&client=${id}&employee=${t.id}&from=${from}&to=${to}`} className="text-brand-700 hover:underline">{minutesToHhmm(t.minutes)}</Link></Td>
                      <Td>{minutesToHhmm(t.reviewedMinutes)}</Td>
                      <Td>{t.entries || "—"}</Td>
                      <Td>{t.tasksCompleted}</Td>
                      <Td>{t.openTasks}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          {r.hoursByDay.length > 0 && (
            <div className="grid gap-4 lg:grid-cols-2 print:hidden">
              <ChartCard title="Hours recorded per day" subtitle="Days with timesheet entries for this client" table={{ head: ["Date", "Hours"], rows: r.hoursByDay.map((d) => [d.date, minutesToHhmm(d.minutes)]) }}>
                <TrendLine points={r.hoursByDay.map((d) => ({ date: d.date, values: [d.minutes] }))} series={["Hours"]} format="minutes" />
              </ChartCard>
              <ChartCard title="Hours by team member" table={{ head: ["Team member", "Recorded", "Reviewed"], rows: r.team.map((t) => [t.name, minutesToHhmm(t.minutes), minutesToHhmm(t.reviewedMinutes)]) }}>
                <BarList data={r.team.map((t) => ({ label: t.name, value: t.minutes, href: `/app/employees/${t.id}` }))} format="minutes" color="var(--color-series-3)" />
              </ChartCard>
            </div>
          )}

          <Card title="Hours by day" padded={false}>
            {r.hoursByDay.length === 0 ? <p className="p-4 text-sm text-muted">No timesheet entries for this client in this period.</p> : (
              <Table minWidth={360}>
                <thead><tr><Th>Date</Th><Th>Hours</Th></tr></thead>
                <tbody>
                  {r.hoursByDay.map((d) => (
                    <tr key={d.date}>
                      <Td><Link href={`/app/timesheet?tab=log&client=${id}&from=${d.date}&to=${d.date}`} className="text-brand-700 hover:underline">{formatDate(new Date(d.date))}</Link></Td>
                      <Td>{minutesToHhmm(d.minutes)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <Card title="Tasks — maker, checker and client observation" padded={false} actions={<Link href={`/app/observations?client=${id}&state=all`} className="text-sm text-brand-700 hover:underline print:hidden">Observation register</Link>}>
            {r.tasks.length === 0 ? <p className="p-4 text-sm text-muted">No tasks in this period.</p> : (
              <Table minWidth={1000}>
                <thead><tr><Th>Task</Th><Th>Status</Th><Th>Maker</Th><Th>Checker</Th><Th>Client observation</Th></tr></thead>
                <tbody>
                  {r.tasks.map((t) => (
                    <tr key={t.id}>
                      <Td><a href={`/app/tasks/${t.id}`} className="font-medium text-brand-700 hover:underline">{t.title}</a><div className="text-xs text-muted">{t.assignees}{t.dueAt && ` · due ${formatDateTime(new Date(t.dueAt))}`}</div></Td>
                      <Td><StatusBadge status={t.status} />{t.overdue && <div className="mt-1"><StatusBadge status="OVERDUE" /></div>}</Td>
                      <Td className="text-xs">{t.maker ?? "—"}<div className="text-muted">{humanize(t.makerStatus)}</div></Td>
                      <Td className="text-xs">{t.checker ?? "—"}<div className="text-muted">{humanize(t.checkerStatus)}</div></Td>
                      <Td><ObservationForm action={setObservationAction.bind(null, id, t.id)} status={t.observation} note={t.observationNote ?? ""} /></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            {([["Pending — our side", r.pendingOurSide], ["Pending — client side", r.pendingClientSide]] as const).map(([title, rows]) => (
              <Card key={title} title={title} actions={<Link href={`/app/pending?client=${id}`} className="text-sm text-brand-700 hover:underline print:hidden">Open tracker</Link>}>
                {rows.length === 0 ? <p className="text-sm text-muted">Nothing pending.</p> : (
                  <ul className="divide-y divide-line text-sm">
                    {rows.map((p) => (
                      <li key={p.id} className="flex items-start justify-between gap-3 py-2">
                        <span>{p.what}<span className="block text-xs text-muted">asked {formatDate(new Date(p.requestedOn))}{p.dueBy && ` · due ${formatDate(new Date(p.dueBy))}`}</span></span>
                        <span className="text-right text-xs"><StatusBadge status={p.status} /><span className="block text-muted">{p.daysPending} days</span></span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Fee details">
              {r.fees.length === 0 ? <p className="text-sm text-muted">No agreed fees are recorded on this client&apos;s services.</p> : (
                <>
                  <ul className="divide-y divide-line text-sm">
                    {r.fees.map((f, i) => (
                      <li key={i} className="flex justify-between py-2"><span>{f.service}{f.nature && <span className="text-xs text-muted"> · {humanize(f.nature)}</span>} <StatusBadge status={f.status} /></span><span>{inr(f.agreedFee)}</span></li>
                    ))}
                  </ul>
                  <p className="mt-2 flex justify-between border-t border-line pt-2 text-sm font-semibold"><span>Total (active services)</span><span>{inr(r.feesTotal)}</span></p>
                </>
              )}
            </Card>
            <Card title="Team-wise committed work">
              {r.commitments.length === 0 ? <p className="text-sm text-muted">No commitments recorded for this period.</p> : (
                <ul className="space-y-2 text-sm">{r.commitments.map((c, i) => <li key={i}><strong>{c.employee}</strong>: {c.description} <StatusBadge status={c.status} /></li>)}</ul>
              )}
            </Card>
          </div>

          <Card title="End-of-month summary — save snapshot" className="print:hidden">
            <p className="mb-3 text-sm text-muted">Saves this report exactly as shown, so later changes to tasks or timesheets do not alter it.</p>
            <SnapshotForm action={saveSnapshotAction.bind(null, id)} from={from} to={to} />
          </Card>
        </div>
      )}

      {tab === "dues" && (
        <Card title={`Outstanding: ${inr(r.duesOutstanding)}`} padded={false} actions={can(ctx, "dues.manage") && <Link href={`/app/dues/${id}`} className="text-sm font-medium text-brand-700 hover:underline print:hidden">Invoices, payments & follow-up</Link>}>
          {r.dues.length === 0 ? <div className="p-4"><EmptyState kind="chart" title="No invoice recorded" /></div> : (
            <Table minWidth={820}>
              <thead><tr><Th>Invoice</Th><Th>Date</Th><Th>Due</Th><Th>Amount</Th><Th>Received</Th><Th>TDS</Th><Th>Balance</Th><Th>Status</Th></tr></thead>
              <tbody>
                {r.dues.map((d) => (
                  <tr key={d.id}>
                    <Td><span className="font-medium">{d.reference ?? d.description}</span><div className="text-xs text-muted">{[d.reference && d.description, d.service].filter(Boolean).join(" · ")}</div></Td>
                    <Td className="whitespace-nowrap">{d.invoiceDate ? formatDate(new Date(d.invoiceDate)) : "—"}</Td>
                    <Td className="whitespace-nowrap">{d.dueDate ? formatDate(new Date(d.dueDate)) : "—"}</Td>
                    <Td className="tabular-nums">{inr(d.amount)}</Td><Td className="tabular-nums">{d.received ? inr(d.received) : "—"}</Td><Td className="tabular-nums">{d.tds ? inr(d.tds) : "—"}</Td>
                    <Td className="font-semibold tabular-nums">{d.balance ? inr(d.balance) : "—"}</Td>
                    <Td>{d.status === "OPEN" ? (d.received + d.tds > 0 ? "Part paid" : "Unpaid") : d.status === "SETTLED" ? "Paid" : "Written off"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}

      {tab === "history" && <History clientId={id} />}
    </>
  );
}

async function History({ clientId }: { clientId: string }) {
  const reports = await prisma.clientReport.findMany({
    where: { clientId },
    orderBy: { generatedAt: "desc" },
    include: { generatedBy: { select: { name: true } } },
  });
  if (reports.length === 0) return <EmptyState kind="documents" title="No saved snapshots yet" />;
  return (
    <div className="space-y-3">
      {reports.map((rep) => {
        const s = rep.snapshot as { team?: { name: string; minutes: number }[]; duesOutstanding?: number; feesTotal?: number } | null;
        return (
          <Card key={rep.id} title={`${formatDate(rep.periodStart)} – ${formatDate(rep.periodEnd)}`}>
            <DetailList
              items={[
                ["Saved", `${formatDateTime(rep.generatedAt)} by ${rep.generatedBy?.name ?? "—"}`],
                ["Team", s?.team?.map((t) => t.name).join(", ")],
                ["Fees total", s?.feesTotal !== undefined ? inr(s.feesTotal) : null],
                ["Outstanding dues", s?.duesOutstanding !== undefined ? inr(s.duesOutstanding) : null],
                ["Summary", rep.summaryNotes],
              ]}
            />
          </Card>
        );
      })}
    </div>
  );
}
