import Link from "next/link";
import type { Metadata } from "next";
import { IndianRupee } from "lucide-react";
import { requireCapability } from "@/lib/session";
import { dateOnly, formatDate, isoDateInTz } from "@/lib/dates";
import { exceptionScope } from "@/lib/services/exception-reports";
import { employeeOptions, visibleClientOptions } from "@/lib/services/lookups";
import { PENALTY_KINDS, type PenaltyKind } from "@/lib/domain/penalties";
import { penaltyRows, type PenaltyRow } from "@/lib/services/penalties";
import { MultiSelect } from "@/components/multi-select";
import { Badge, Card, DownloadButton, EmptyState, PageHeader, Stat, Table, Td, Th } from "@/components/ui";
import { parsePenaltyFilters, penaltyQuery } from "./filters";

export const metadata: Metadata = { title: "Penalties" };
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const KIND_TONE = { EOD: "danger", LEAD: "danger", REVIEW: "warn" } as const;
const sum = (rows: PenaltyRow[]) => rows.reduce((s, r) => s + r.amount, 0);

function groupBy(rows: PenaltyRow[], key: (r: PenaltyRow) => string) {
  const m = new Map<string, PenaltyRow[]>();
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return [...m].map(([name, list]) => ({ name, list, amount: sum(list) })).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

/** Penalty register (client, 18 Dec 2026, S.No. 199): who, on which date, why and how much. */
export default async function PenaltiesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("timesheet.fill_own");
  const f = parsePenaltyFilters(await searchParams, isoDateInTz(new Date(), ctx.organization.timezone));
  // Tiles count every kind in the period; the lists below follow the kind chosen.
  const [all, scope, people, clients] = await Promise.all([
    penaltyRows(ctx, { ...f, kinds: [] }), exceptionScope(ctx), employeeOptions(ctx), visibleClientOptions(ctx),
  ]);
  const rows = f.kinds.length ? all.filter((r) => f.kinds.includes(r.kind)) : all;
  const choices = scope === "ALL" ? people : people.filter((p) => scope?.includes(p.value) || p.value === ctx.employee?.id);
  const href = (kinds: PenaltyKind[]) => `/app/penalties?${penaltyQuery(f, { kinds })}`;
  const tile = (k: PenaltyKind, hint: string) => {
    const list = all.filter((r) => r.kind === k);
    return <Stat label={PENALTY_KINDS[k]} value={inr(sum(list))} hint={`${list.length} ${list.length === 1 ? "case" : "cases"} · ${hint}`} tone={list.length ? KIND_TONE[k] : "neutral"} href={href([k])} active={f.kinds.length === 1 && f.kinds[0] === k} />;
  };
  const byPerson = groupBy(rows, (r) => r.employee);
  const byClient = groupBy(rows.filter((r) => r.client), (r) => r.client!);

  return (
    <>
      <PageHeader icon={<IndianRupee />} title="Penalties"
        description={scope === "ALL" ? "Everyone's penalties in the period: who, on which date, why and how much." : scope ? "Your penalties and those of the people in your line." : "Your penalties in the period."}
        actions={<DownloadButton href={`/app/penalties/export?${penaltyQuery(f)}`}>Export to Excel</DownloadButton>} />
      <form className="mb-4 flex flex-wrap items-end gap-2" role="search">
        {f.kinds.map((k) => <input key={k} type="hidden" name="kind" value={k} />)}
        <label className="text-sm"><span className="mb-1 block font-medium">From</span><input type="date" name="from" defaultValue={f.from} className="h-10 rounded-md border border-line bg-surface px-2 text-sm" /></label>
        <label className="text-sm"><span className="mb-1 block font-medium">To</span><input type="date" name="to" defaultValue={f.to} className="h-10 rounded-md border border-line bg-surface px-2 text-sm" /></label>
        {choices.length > 1 && <MultiSelect name="employee" label="Employee" allLabel="All employees" defaultValue={f.employees} options={choices} className="w-52" />}
        <MultiSelect name="client" label="Client" allLabel="All clients" defaultValue={f.clients} options={clients} className="w-52" />
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Show</button>
      </form>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="All penalties" value={inr(sum(all))} hint={`${all.length} ${all.length === 1 ? "case" : "cases"}`} href={href([])} active={!f.kinds.length} />
        {tile("EOD", "deducted in Payroll")}
        {tile("LEAD", "deducted in Payroll")}
        {tile("REVIEW", "for information only")}
      </div>
      <details className="mb-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium">What these penalties are</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted">
          <li><strong className="text-ink">{PENALTY_KINDS.EOD}</strong>: the person did not file the EOD report the same day, nor within 1 hour of marking in the next working morning. Deducted from the salary.</li>
          <li><strong className="text-ink">{PENALTY_KINDS.LEAD}</strong>: a team member&apos;s EOD report was missing and the Team Lead did not escalate it that day. Deducted from the salary.</li>
          <li><strong className="text-ink">{PENALTY_KINDS.REVIEW}</strong> (&ldquo;Late review (workbook)&rdquo; earlier): a timesheet entry was not reviewed within 36 hours. The rule comes from SSDA&apos;s Team Timesheet workbook; it is shown for information and not deducted. It is the only one tied to a client.</li>
        </ul>
      </details>
      {rows.length === 0 ? <EmptyState kind="done" title="No penalties for these filters">{f.clients.length ? "EOD fines are per day and not per client; only late reviews belong to a client." : "Nobody was fined in this period."}</EmptyState> : (
        <div className="space-y-4">
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <Card title={`Who was fined (${byPerson.length})`} padded={false}>
              <Table minWidth={420}>
                <thead><tr><Th>Employee</Th><Th>Cases</Th><Th>Amount</Th></tr></thead>
                <tbody>{byPerson.map((p) => <tr key={p.name}><Td className="font-medium">{p.list[0].employeeId ? <Link href={`/app/penalties?${penaltyQuery(f, { employees: [p.list[0].employeeId] })}`} className="text-brand-700 hover:underline">{p.name}</Link> : p.name}</Td><Td className="tabular-nums">{p.list.length}</Td><Td className="tabular-nums">{inr(p.amount)}</Td></tr>)}</tbody>
              </Table>
            </Card>
            <Card title={`By client (${byClient.length})`} padded={false}>
              {byClient.length === 0 ? <p className="p-4 text-sm text-muted">No client-related penalty here. EOD fines are for a day, not a client.</p> : (
                <Table minWidth={420}>
                  <thead><tr><Th>Client</Th><Th>Late reviews</Th><Th>Amount</Th></tr></thead>
                  <tbody>{byClient.map((c) => <tr key={c.name}><Td className="font-medium">{c.list[0].clientId ? <Link href={`/app/penalties?${penaltyQuery(f, { clients: [c.list[0].clientId] })}`} className="text-brand-700 hover:underline">{c.name}</Link> : c.name}</Td><Td className="tabular-nums">{c.list.length}</Td><Td className="tabular-nums">{inr(c.amount)}</Td></tr>)}</tbody>
                </Table>
              )}
            </Card>
          </div>
          <Card title={`Every penalty (${rows.length})`} padded={false}>
            <Table minWidth={980}>
              <thead><tr><Th>Date</Th><Th>Employee</Th><Th>Penalty</Th><Th>Reason</Th><Th>Client</Th><Th>Amount</Th><Th>Payroll</Th><Th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <Td className="whitespace-nowrap">{formatDate(dateOnly(r.date))}</Td>
                    <Td className="font-medium">{r.employee}</Td>
                    <Td><Badge tone={KIND_TONE[r.kind]}>{PENALTY_KINDS[r.kind]}</Badge></Td>
                    <Td className="max-w-md text-xs">{r.reason}</Td>
                    <Td className="text-xs">{r.client ?? "—"}</Td>
                    <Td className="tabular-nums font-medium">{inr(r.amount)}</Td>
                    <Td className="text-xs">{r.inPayroll ? "Deducted" : "For information"}</Td>
                    <Td><Link href={r.href} className="text-sm font-medium text-brand-700 hover:underline">Open</Link></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </div>
      )}
    </>
  );
}
