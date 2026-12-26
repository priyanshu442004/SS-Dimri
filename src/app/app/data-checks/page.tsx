import type { Metadata } from "next";
import Link from "next/link";
import { MapPin, ShieldAlert } from "lucide-react";
import { prisma } from "@/lib/db";
import { formatDate } from "@/lib/dates";
import { filterItems } from "@/lib/domain/search-match";
import { requireCapability } from "@/lib/session";
import { removedComplianceTasks } from "@/lib/services/compliance-cleanup";
import { checkCounts, clientsWithoutPlace, typedClientNames, wrongCombinations } from "@/lib/services/data-checks";
import { getPolicy } from "@/lib/services/office-rules";
import { SearchBox } from "@/components/suggest-input";
import { Badge, DownloadButton, EmptyState, LinkButton, Notice, PageHeader, Pagination, StatusBadge, TabNav, Table, Td, Th } from "@/components/ui";
import { CloseBar, CloseTick, JoinAll, JoinName } from "./forms";

export const metadata: Metadata = { title: "Set-up checks" };

const PER_PAGE = 50;
const TABS = ["places", "removed", "combos", "names"] as const;
type Tab = (typeof TABS)[number];

/** Set-up checks (client, 26 Dec 2026): what an administrator should put right, one list each, with the fix beside it. */
export default async function DataChecksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("org.manage");
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(String(sp.tab)) ? (sp.tab as Tab) : "places";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const page = Math.max(1, Number(sp.page) || 1);
  const org = ctx.organization.id;
  const href = (t: Tab, more: Record<string, string> = {}) => `/app/data-checks?${new URLSearchParams({ tab: t, ...more })}`;
  const pageHref = (p: number) => href(tab, { ...(q && { q }), page: String(p) });
  const cut = <T,>(rows: T[]) => rows.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const [n, body] = await Promise.all([checkCounts(ctx), tab === "places" ? Places() : tab === "removed" ? Removed() : tab === "combos" ? Combos() : Names()]);

  return (
    <>
      <PageHeader icon={<ShieldAlert />} title="Set-up checks" description="Client set-up the ERP finds incomplete or doubtful. Put it right here, and the tasks, attendance and reports follow." />
      <TabNav current={tab} tabs={[
        { key: "places", label: "Clients without a location", href: href("places"), count: n.places },
        { key: "removed", label: "Tasks of removed compliances", href: href("removed"), count: n.removed },
        { key: "combos", label: "Compliances that clash", href: href("combos"), count: n.combos },
        { key: "names", label: "Client names typed by hand", href: href("names"), count: n.names },
      ]} />
      {body}
    </>
  );

  function Search({ placeholder }: { placeholder: string }) {
    return (
      <form className="flex flex-wrap items-end gap-2" role="search">
        <input type="hidden" name="tab" value={tab} />
        <SearchBox key={q} defaultValue={q} placeholder={placeholder} ariaLabel={placeholder} className="w-64" />
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Search</button>
        {q && <Link href={href(tab)} className="text-xs text-muted hover:text-ink">Clear</Link>}
      </form>
    );
  }

  async function Places() {
    const [all, policy] = await Promise.all([clientsWithoutPlace(org), getPolicy(org)]);
    const rows = filterItems(all, q, (c) => `${c.name} ${c.code ?? ""} ${c.team.join(" ")}`);
    return (
      <div className="space-y-4">
        <Notice tone="warn">{policy.row.geofenceMode === "OFF" ? "The location check is switched off in Settings." : policy.row.geofenceUnknown === "BLOCK" ? "Staff cannot mark attendance or check in at these clients until a location is added (or an administrator allows it once)." : "Attendance and check-ins at these clients are not checked against a place until a location is added."} The easiest way: stand at the client, open their page and press “My current location”.</Notice>
        <div className="flex flex-wrap items-end justify-between gap-3"><Search placeholder="Search client or team member" /><DownloadButton href="/app/data-checks/export?list=places">Export to Excel</DownloadButton></div>
        {rows.length === 0 ? <EmptyState kind="done" title={q ? "No client matches" : "Every active client has a location"} /> : (
          <>
            <Table minWidth={820} paginate={false}>
              <thead><tr><Th>Client</Th><Th>Address on record</Th><Th>Team</Th><Th /></tr></thead>
              <tbody>{cut(rows).map((c) => (
                <tr key={c.id}>
                  <Td className="font-medium"><Link href={`/app/clients/${c.id}`} className="text-brand-700 hover:underline">{c.name}</Link>{c.code && <span className="ml-1 font-mono text-xs text-muted">{c.code}</span>}</Td>
                  <Td className="max-w-sm text-xs">{c.city ?? <span className="text-muted">No address</span>}</Td>
                  <Td className="text-xs">{c.team.length ? c.team.join(", ") : <span className="text-muted">No team yet</span>}</Td>
                  <Td>{!ctx.viewOnly && <LinkButton size="sm" variant="secondary" href={`/app/clients/${c.id}#locations`}><MapPin className="size-3.5" aria-hidden /> Add location</LinkButton>}</Td>
                </tr>
              ))}</tbody>
            </Table>
            <Pagination page={page} pageSize={PER_PAGE} total={rows.length} hrefFor={pageHref} />
          </>
        )}
      </div>
    );
  }

  async function Removed() {
    const all = await removedComplianceTasks(ctx);
    const rows = filterItems(all, q, (t) => `${t.client} ${t.compliance} ${t.maker ?? ""}`);
    const by = new Map<string, number>();
    for (const t of rows) by.set(t.compliance, (by.get(t.compliance) ?? 0) + 1);
    return (
      <div className="space-y-4">
        <Notice tone="info">These tasks are open though their compliance is no longer ticked for the client. From now on, unticking a compliance closes its open tasks by itself; these older ones wait for your decision. If the client does need the compliance, tick it again on the client&apos;s page and the task leaves this list.</Notice>
        <div className="flex flex-wrap items-end justify-between gap-3"><Search placeholder="Search client, compliance or person" /><DownloadButton href="/app/data-checks/export?list=removed">Export to Excel</DownloadButton></div>
        {rows.length === 0 ? <EmptyState kind="done" title={q ? "No task matches" : "No open task of a removed compliance"} /> : (
          <>
            <p className="flex flex-wrap gap-2 text-xs">{[...by].sort((a, b) => b[1] - a[1]).map(([name, k]) => <Link key={name} href={href("removed", { q: name })}><Badge tone="neutral">{name}: {k}</Badge></Link>)}</p>
            <CloseBar key={q} all={rows.map((t) => t.id)} />
            <Table minWidth={980} paginate={false}>
              <thead><tr><Th><span className="sr-only">Tick</span></Th><Th>Task</Th><Th>Client</Th><Th>Compliance</Th><Th>Statutory date</Th><Th>With</Th><Th>Status</Th></tr></thead>
              <tbody>{cut(rows).map((t) => (
                <tr key={t.id}>
                  <Td><CloseTick id={t.id} name={t.title} /></Td>
                  <Td><Link href={`/app/tasks/${t.id}`} className="font-medium text-brand-700 hover:underline">{t.title}</Link></Td>
                  <Td className="text-xs"><Link href={`/app/clients/${t.clientId}?tab=details`} className="hover:underline">{t.client}</Link></Td>
                  <Td className="text-xs">{t.compliance}{t.period && <span className="block text-muted">{t.period}</span>}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(t.due)}</Td>
                  <Td className="text-xs">{t.maker ?? "Not allocated"}</Td>
                  <Td><StatusBadge status={t.status} /></Td>
                </tr>
              ))}</tbody>
            </Table>
            <Pagination page={page} pageSize={PER_PAGE} total={rows.length} hrefFor={pageHref} />
          </>
        )}
      </div>
    );
  }

  async function Combos() {
    const all = await wrongCombinations(org);
    const rows = filterItems(all, q, (c) => `${c.name} ${c.code ?? ""}`);
    return (
      <div className="space-y-4">
        <Notice tone="info">Compliances ticked together that normally do not go together. Open the client, keep the one that applies and untick the other: its open tasks close by themselves.</Notice>
        <div className="flex flex-wrap items-end justify-between gap-3"><Search placeholder="Search client" /><DownloadButton href="/app/data-checks/export?list=combos">Export to Excel</DownloadButton></div>
        {rows.length === 0 ? <EmptyState kind="done" title={q ? "No client matches" : "No clashing compliances"} /> : (
          <>
            <Table minWidth={820} paginate={false}>
              <thead><tr><Th>Client</Th><Th>What clashes</Th><Th /></tr></thead>
              <tbody>{cut(rows).map((c) => (
                <tr key={c.id}>
                  <Td className="font-medium">{c.name}{c.code && <span className="ml-1 font-mono text-xs text-muted">{c.code}</span>}</Td>
                  <Td className="text-xs">{c.warnings.map((w) => <p key={w.key}>{w.text}</p>)}</Td>
                  <Td><LinkButton size="sm" variant="secondary" href={`/app/clients/${c.id}?tab=details#compliances`}>Change compliances</LinkButton></Td>
                </tr>
              ))}</tbody>
            </Table>
            <Pagination page={page} pageSize={PER_PAGE} total={rows.length} hrefFor={pageHref} />
          </>
        )}
      </div>
    );
  }

  async function Names() {
    const [all, clients] = await Promise.all([
      typedClientNames(org),
      prisma.client.findMany({ where: { organizationId: org, status: { not: "REJECTED" } }, orderBy: { tradeName: "asc" }, select: { id: true, tradeName: true, clientCode: true } }),
    ]);
    const options = clients.map((c) => ({ value: c.id, label: c.clientCode ? `${c.tradeName} (${c.clientCode})` : c.tradeName }));
    const rows = filterItems(all, q, (x) => x.names.join(" "));
    const known = rows.filter((x) => x.suggested).map((x) => ({ key: x.key, clientId: x.suggested!.id }));
    return (
      <div className="space-y-4">
        <Notice tone="info">Older timesheet, plan and tracker lines with a client name typed by hand. Join each name to its client, so the hours count for one client. New lines can only choose a client from the list.</Notice>
        <div className="flex flex-wrap items-end justify-between gap-3"><Search placeholder="Search a typed name" /><JoinAll pairs={known} /></div>
        {rows.length === 0 ? <EmptyState kind="done" title={q ? "No name matches" : "Every line has a client from the list"} /> : (
          <>
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm">
              {cut(rows).map((x) => (
                <li key={x.key} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{x.names.join(" · ")}</p>
                    <p className="text-xs text-muted">{x.records} record{x.records === 1 ? "" : "s"}{x.names.length > 1 ? ` · written ${x.names.length} ways` : ""}{x.suggested ? "" : " · no client with this name: choose one, or register it first"}</p>
                  </div>
                  <JoinName nameKey={x.key} written={x.names[0]} clients={options} suggested={x.suggested?.id} />
                </li>
              ))}
            </ul>
            <Pagination page={page} pageSize={PER_PAGE} total={rows.length} hrefFor={pageHref} />
          </>
        )}
      </div>
    );
  }
}
