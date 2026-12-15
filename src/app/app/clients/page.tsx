import { SearchBox } from "@/components/suggest-input";
import { MultiSelect } from "@/components/multi-select";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { clientScope, splitsClientList } from "@/lib/services/clients";
import { lineIds, seesFirm } from "@/lib/hierarchy";
import { complianceChoices } from "@/lib/services/client-compliances";
import { CLIENT_SORTS, CLIENT_STATUS_TABS, clientFiltersQuery, clientListOrder, clientListWhere, clientViewWhere, parseClientFilters } from "@/lib/services/client-list";
import { employeeOptions } from "@/lib/services/lookups";
import { DownloadButton, EmptyState, LinkButton, Notice, PageHeader, Pagination, StatusBadge, TabNav, Table, Td, Th } from "@/components/ui";
import { Building2 } from "lucide-react";
import { GST_TYPE_KEYS, GST_TYPES } from "@/lib/domain/gst-type";

const PAGE_SIZE = 15;
const selectCls = "h-10 rounded-md border border-line bg-surface px-2 text-sm";

export default async function ClientsPage({ searchParams }: PageProps<"/app/clients">) {
  const ctx = await requireCapability("clients.use"); // list is scoped per user below
  const sp = await searchParams;
  const f = parseClientFilters(sp);
  const page = Math.max(1, Number(sp.page) || 1);
  // Hierarchy (tracker S.No. 111): the firm for owners / administrators, a lead's own line, or one's own clients.
  const firm = seesFirm(ctx, "clients.view_all");
  const viewAll = can(ctx, "clients.view_all");
  const where = await clientListWhere(ctx, f);
  const line = new Set(viewAll && !seesFirm(ctx, "clients.view_all") ? await lineIds(ctx) : []);
  // A lead sees "My clients" by default and can switch to "My team's clients" (15 Dec 2026).
  const split = splitsClientList(ctx);
  const viewCount = (v: "mine" | "team") =>
    split ? prisma.client.count({ where: { AND: [clientScope(ctx), clientViewWhere(ctx, v), f.status === "all" ? {} : { status: f.status as never }] } }) : Promise.resolve(0);
  const [mineCount, teamCount] = await Promise.all([viewCount("mine"), viewCount("team")]);
  const showSwitch = split && (teamCount > 0 || f.view === "team");
  const viewQs = f.view === "team" ? "view=team" : "";
  const statusHref = (key: string) => {
    const p = [viewQs, key === "all" ? "" : `status=${key}`].filter(Boolean).join("&");
    return `/app/clients${p ? `?${p}` : ""}`;
  };

  const [clients, total, services, pendingCount, constitutions, states, departments, team, groups] = await Promise.all([
    prisma.client.findMany({
      where,
      orderBy: clientListOrder(f.sort),
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true, clientCode: true, tradeName: true, legalName: true, status: true, departments: true, state: true, group: { select: { name: true } },
        constitution: { select: { name: true } },
        _count: { select: { gstRegistrations: true } },
        services: { where: { status: "ACTIVE" }, select: { service: { select: { name: true } } }, take: 3 },
        teamAllocations: { where: { status: { in: ["ACTIVE", "PLANNED"] } }, select: { employee: { select: { firstName: true } } }, take: 4 },
      },
    }),
    prisma.client.count({ where }),
    prisma.service.findMany({ where: { organizationId: ctx.organization.id, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.client.count({ where: { AND: [clientScope(ctx), { status: "PENDING_APPROVAL" }] } }),
    prisma.constitution.findMany({ orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.client.findMany({ where: { organizationId: ctx.organization.id, state: { not: null } }, distinct: ["state"], orderBy: { state: "asc" }, select: { state: true } }),
    complianceChoices(ctx.organization.id).then((c) => c.departments),
    viewAll ? employeeOptions(ctx).then(async (all) => (firm ? all : all.filter((e) => line.has(e.value)))) : Promise.resolve([]),
    prisma.clientGroup.findMany({ where: { organizationId: ctx.organization.id, clients: { some: clientScope(ctx) } }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  const qs = (extra: Record<string, string | number>) => `/app/clients${clientFiltersQuery(f, extra)}`;
  const narrowed = !!(f.q || f.service.length || f.department.length || f.constitution.length || f.state.length || f.team.length || f.gstType.length || f.group.length);

  return (
    <>
      <PageHeader icon={<Building2 />}
        title="Clients"
        description={
          firm ? "All registered businesses."
          : showSwitch ? (f.view === "team" ? "Clients of the people who report to you, other than your own." : "Clients you are allocated to, work on, or registered.")
          : "Clients you are allocated to or have tasks for."
        }
        actions={
          <>
            {can(ctx, "clients.approve") && <LinkButton variant="secondary" href="/app/clients/approvals">Approval queue{pendingCount ? ` (${pendingCount})` : ""}</LinkButton>}
            {viewAll && <DownloadButton href={`/app/clients/export${clientFiltersQuery(f)}`}>Export to Excel</DownloadButton>}
            {can(ctx, "clients.edit") && <LinkButton variant="secondary" href="/app/clients/groups">Client groups</LinkButton>}
            {can(ctx, "clients.import") && <LinkButton variant="secondary" href="/app/clients/import">Import from Excel</LinkButton>}
            {can(ctx, "clients.register") ? <LinkButton href="/app/clients/new">Register a client</LinkButton> : can(ctx, "clients.quick_register") && <LinkButton href="/app/clients/new/quick">Quick registration</LinkButton>}
          </>
        }
      />
      {typeof sp.registered === "string" && sp.registered && (
        <div className="mb-4"><Notice tone="ok">{sp.registered} is registered and sent to an administrator for approval. It appears in your list once approved and allocated to you.</Notice></div>
      )}
      {showSwitch && (
        <nav aria-label="Whose clients" className="mb-4 inline-flex rounded-lg border border-line bg-surface p-1">
          {([["mine", "My clients", mineCount], ["team", "My team's clients", teamCount]] as const).map(([key, label, n]) => {
            const on = f.view === key;
            const p = [key === "team" ? "view=team" : "", f.status === "all" ? "" : `status=${f.status}`].filter(Boolean).join("&");
            return (
              <Link key={key} href={`/app/clients${p ? `?${p}` : ""}`} aria-current={on ? "page" : undefined}
                className={`rounded-md px-4 py-1.5 text-sm font-medium ${on ? "bg-brand-700 text-white" : "text-muted hover:bg-subtle hover:text-ink"}`}>
                {label} <span className={on ? "opacity-80" : "text-muted"}>({n})</span>
              </Link>
            );
          })}
        </nav>
      )}
      <TabNav
        current={f.status}
        tabs={CLIENT_STATUS_TABS.map((t) => ({
          key: t.key,
          label: t.label,
          href: statusHref(t.key),
          count: t.key === "PENDING_APPROVAL" ? pendingCount : undefined,
        }))}
      />
      <form className="mb-4 flex flex-wrap gap-2" role="search">
        {f.view === "team" && <input type="hidden" name="view" value="team" />}
        {f.status !== "all" && <input type="hidden" name="status" value={f.status} />}
        <SearchBox key={f.q} defaultValue={f.q} placeholder="Search name, code, PAN, GSTIN, contact" ariaLabel="Search clients" kinds={["clients"]} className="w-full max-w-xs" />
        <MultiSelect name="dept" label="Department" allLabel="All departments" defaultValue={f.department} options={departments.map((d) => ({ value: d, label: d }))} className="w-44" />
        <MultiSelect name="service" label="Service" allLabel="All services" defaultValue={f.service} options={services.map((s) => ({ value: s.id, label: s.name }))} className="w-44" />
        <MultiSelect name="gst" label="GST type" allLabel="Any GST type" defaultValue={f.gstType} options={[...GST_TYPE_KEYS.map((k) => ({ value: k, label: GST_TYPES[k] })), { value: "none", label: "GST type not set" }]} className="w-40" />
        <MultiSelect name="con" label="Constitution" allLabel="Any constitution" defaultValue={f.constitution} options={constitutions.map((c) => ({ value: c.id, label: c.name }))} className="w-44" />
        {states.length > 1 && <MultiSelect name="state" label="State" allLabel="All states" defaultValue={f.state} options={states.map((s) => ({ value: s.state!, label: s.state! }))} className="w-40" />}
        {viewAll && <MultiSelect name="team" label="Team member" allLabel="Any team" defaultValue={f.team} options={[{ value: "none", label: "No team allocated" }, ...team.map((e) => ({ value: e.value, label: e.label }))]} className="w-52" />}
        {groups.length > 0 && <MultiSelect name="group" label="Client group" allLabel="Any group" defaultValue={f.group} options={groups.map((g) => ({ value: g.id, label: g.name }))} className="w-44" />}
        <select name="sort" defaultValue={f.sort} aria-label="Sort clients" className={selectCls}>
          {Object.entries(CLIENT_SORTS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Apply</button>
        {(narrowed || f.sort !== "name") && <Link href={statusHref(f.status)} className="flex h-10 items-center px-2 text-sm text-muted hover:text-ink">Clear</Link>}
      </form>
      {total > 0 && <p className="mb-2 text-xs text-muted">{total} {total === 1 ? "client" : "clients"}</p>}

      {clients.length === 0 ? (
        <EmptyState kind="clients" title="No clients found" action={can(ctx, "clients.register") && <LinkButton href="/app/clients/new">Register a client</LinkButton>}>
          {narrowed ? "Try a different search or filter." : "Registered clients will appear here."}
        </EmptyState>
      ) : (
        <>
          <Pagination top page={page} pageSize={PAGE_SIZE} total={total} hrefFor={(p) => qs({ page: p })} />
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface md:hidden">
            {clients.map((c) => (
              <li key={c.id}>
                <Link href={`/app/clients/${c.id}`} className="block px-4 py-3">
                  <span className="flex items-start justify-between gap-2"><span className="font-medium text-brand-700">{c.tradeName}</span><StatusBadge status={c.status} label={c.status === "INACTIVE" ? "Discontinued" : undefined} /></span>
                  <span className="mt-1 block text-xs text-muted">{[c.clientCode, c.constitution?.name, c.departments.join(", ")].filter(Boolean).join(" · ")}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
          <Table minWidth={900} paginate={false}>
            <thead>
              <tr><Th>Code</Th><Th>Client</Th><Th>Constitution</Th><Th>Departments</Th><Th>Services</Th><Th>Team</Th><Th>Status</Th></tr>
            </thead>
            <tbody>
              {clients.map((c) => (
                <tr key={c.id} className="hover:bg-subtle/50">
                  <Td className="font-mono text-xs">{c.clientCode ?? "—"}</Td>
                  <Td>
                    <Link href={`/app/clients/${c.id}`} className="font-medium text-brand-700 hover:underline">{c.tradeName}</Link>
                    {c.legalName && <div className="text-xs text-muted">{c.legalName}</div>}
                    {c.group && <div className="text-xs text-muted">Group: {c.group.name}</div>}
                    {c._count.gstRegistrations > 0 && <div className="text-xs text-muted">{c._count.gstRegistrations} GSTIN{c._count.gstRegistrations > 1 ? "s" : ""}{c.state ? ` · ${c.state}` : ""}</div>}
                  </Td>
                  <Td>{c.constitution?.name ?? "—"}</Td>
                  <Td className="text-xs">{c.departments.join(", ") || "—"}</Td>
                  <Td className="text-xs">{c.services.map((s) => s.service.name).join(", ") || "—"}</Td>
                  <Td className="text-xs">{c.teamAllocations.map((a) => a.employee.firstName).join(", ") || <span className="text-muted">None</span>}</Td>
                  <Td><StatusBadge status={c.status} label={c.status === "INACTIVE" ? "Discontinued" : undefined} /></Td>
                </tr>
              ))}
            </tbody>
          </Table>
          </div>
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} hrefFor={(p) => qs({ page: p })} />
        </>
      )}
    </>
  );
}
