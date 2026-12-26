import Link from "next/link";
import { prisma } from "@/lib/db";
import { formatDate } from "@/lib/dates";
import { seesFirm } from "@/lib/hierarchy";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { notAllocatedWhere } from "@/lib/services/tasks";
import { lineEmployeeOptions } from "@/lib/services/lookups";
import { SearchBox } from "@/components/suggest-input";
import { Badge, EmptyState, Notice, Pagination, Stat, Table, Td, Th } from "@/components/ui";
import { GiveBar, GiveTick } from "./give-forms";

const PER_PAGE = 25;

/**
 * Compliance tasks of clients without a team (client, 26 Dec 2026: 494 tasks of 119 clients had gone to one person).
 * They belong to nobody until the client is allocated — then they go to its team by themselves — or until an
 * administrator / team lead gives them to someone.
 */
export async function NotAllocatedTab({ ctx, q, page }: { ctx: AppContext; q: string; page: number }) {
  const firm = seesFirm(ctx, "tasks.view_all"), mayAllocate = can(ctx, "allocations.manage");
  const [tasks, people] = await Promise.all([
    prisma.task.findMany({
      where: { AND: [notAllocatedWhere(ctx), q ? { client: { tradeName: { contains: q, mode: "insensitive" } } } : {}] },
      orderBy: [{ client: { tradeName: "asc" } }, { dueAt: { sort: "asc", nulls: "last" } }],
      take: 3000,
      select: { id: true, title: true, client: { select: { id: true, tradeName: true } }, complianceEntry: { select: { dueDate: true } } },
    }),
    lineEmployeeOptions(ctx),
  ]);
  const byClient = new Map<string, { name: string; tasks: typeof tasks }>();
  for (const t of tasks) if (t.client) { const c = byClient.get(t.client.id) ?? { name: t.client.tradeName, tasks: [] }; c.tasks.push(t); byClient.set(t.client.id, c); }
  const clients = [...byClient.entries()];
  const now = new Date();
  const late = tasks.filter((t) => t.complianceEntry && t.complianceEntry.dueDate < now).length;
  const shown = clients.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const href = (p: number) => `/app/tasks?${new URLSearchParams({ scope: "unallocated", ...(q && { q }), page: String(p) })}`;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:max-w-2xl md:grid-cols-3">
        <Stat label="Tasks not allocated" value={tasks.length} tone={tasks.length ? "warn" : "ok"} />
        <Stat label="Clients without a team" value={clients.length} tone={clients.length ? "warn" : "ok"} />
        <Stat label="Past the statutory date" value={late} tone={late ? "danger" : "neutral"} />
      </div>
      <Notice tone="info">These clients have no team yet, so nobody has their tasks. {mayAllocate ? <>Allocate a team under <Link href="/app/allocations/bulk" className="font-medium underline">Bulk allocate</Link> and the waiting tasks go to it by themselves, or give them to one person here.</> : "Give them to someone in your team here, or ask an administrator to allocate a team."}</Notice>
      <form className="flex flex-wrap items-end gap-2" role="search">
        <input type="hidden" name="scope" value="unallocated" />
        <SearchBox key={q} defaultValue={q} placeholder="Search client" ariaLabel="Search client" kinds={["clients"]} className="w-64" />
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Search</button>
        {q && <Link href="/app/tasks?scope=unallocated" className="text-xs text-muted hover:text-ink">Clear</Link>}
      </form>
      {clients.length === 0 ? <EmptyState kind="done" title={q ? "No waiting task for this client" : "Every compliance task has someone on it"}>A task waits here only while its client has no team.</EmptyState> : (
        <>
          <GiveBar people={people} />
          <Table minWidth={820} paginate={false}>
            <thead><tr><Th><span className="sr-only">Tick</span></Th><Th>Client</Th><Th>Waiting tasks</Th><Th>Earliest statutory date</Th><Th>With</Th><Th /></tr></thead>
            <tbody>
              {shown.map(([id, c]) => {
                const first = c.tasks.map((t) => t.complianceEntry?.dueDate).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
                return (
                  <tr key={id}>
                    <Td><GiveTick id={id} name={c.name} /></Td>
                    <Td className="font-medium">{firm ? <Link href={`/app/clients/${id}`} className="text-brand-700 hover:underline">{c.name}</Link> : c.name}</Td>
                    <Td className="max-w-md text-xs">
                      <details><summary className="cursor-pointer text-sm">{c.tasks.length} task{c.tasks.length === 1 ? "" : "s"}</summary>
                        <ul className="mt-1 space-y-0.5">{c.tasks.map((t) => <li key={t.id}>{firm ? <Link href={`/app/tasks/${t.id}`} className="text-brand-700 hover:underline">{t.title}</Link> : t.title}{t.complianceEntry && <span className="text-muted"> · due {formatDate(t.complianceEntry.dueDate)}</span>}</li>)}</ul>
                      </details>
                    </Td>
                    <Td className="whitespace-nowrap text-xs">{first ? <>{formatDate(first)} {first < now && <Badge tone="danger">Passed</Badge>}</> : "—"}</Td>
                    <Td><Badge tone="warn">Not allocated</Badge></Td>
                    <Td>{mayAllocate && <Link href={`/app/allocations?client=${id}`} className="whitespace-nowrap text-xs font-medium text-brand-700 hover:underline">Allocate a team</Link>}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <Pagination page={page} pageSize={PER_PAGE} total={clients.length} hrefFor={href} />
        </>
      )}
    </div>
  );
}
