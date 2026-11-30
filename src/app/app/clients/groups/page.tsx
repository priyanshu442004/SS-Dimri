import type { Metadata } from "next";
import Link from "next/link";
import { Building2 } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { clientScope } from "@/lib/services/clients";
import { groupsOverview } from "@/lib/services/client-groups";
import { gstState } from "@/lib/domain/gst-state";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { addToGroupAction, createGroupAction, deleteGroupAction, quickGroupAction, removeFromGroupAction, renameGroupAction } from "./actions";
import { GroupAddForm, GroupCreateForm, GroupRenameForm } from "./forms";

export const metadata: Metadata = { title: "Client groups" };

/**
 * Client groups (tracker S.No. 109): who creates a group (anyone who may edit clients, here), how
 * existing clients are linked (tick them here, or pick the group on a client's Registration details,
 * or the "Client group" column of the Excel import), and the one-PAN-many-GSTINs case.
 */
export default async function ClientGroupsPage() {
  const ctx = await requireCapability("clients.edit");
  const [{ groups, suggestions }, all] = await Promise.all([
    groupsOverview(ctx),
    prisma.client.findMany({ where: { AND: [clientScope(ctx), { status: { not: "REJECTED" } }] }, orderBy: { tradeName: "asc" }, select: { id: true, tradeName: true, clientCode: true, group: { select: { name: true } } } }),
  ]);
  const pick = all.map((c) => ({ id: c.id, name: c.tradeName, code: c.clientCode, group: c.group?.name ?? null }));
  return (
    <>
      <PageHeader icon={<Building2 />} title="Client groups" back={{ href: "/app/clients", label: "Clients" }}
        description="Link the clients of one business group (e.g. DNS, Secure Machines, Tulip, Monetize, Epifence) so they are seen together." />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-6">
          {suggestions.length > 0 && (
            <Card title={`Suggested groups — same PAN (${suggestions.length})`}>
              <p className="mb-3 text-sm text-muted">These clients have the same PAN but are not grouped yet — usually one business registered in more than one state, or as separate entries.</p>
              <ul className="space-y-3">
                {suggestions.map((s) => (
                  <li key={s.pan} className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-line p-3 text-sm">
                    <span className="min-w-0"><span className="font-mono text-xs text-muted">PAN {s.pan}</span><span className="block">{s.clients.map((c) => c.name).join(", ")}</span></span>
                    <ActionButton variant="secondary" action={quickGroupAction.bind(null, s.clients[0].name, s.clients.map((c) => c.id))}>Make a group</ActionButton>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {groups.length === 0 ? (
            <EmptyState kind="clients" title="No client group yet">Create one on the right: give it a name and tick its clients.</EmptyState>
          ) : groups.map((g) => (
            <Card key={g.id} title={`${g.name} (${g._count.clients})`} actions={<Link href={`/app/clients?group=${g.id}`} className="text-xs font-medium text-brand-700 hover:underline">Open in the client list</Link>}>
              {g.clients.length === 0 ? <p className="text-sm text-muted">No client in this group{g._count.clients ? " that you can see" : ""}.</p> : (
                <ul className="divide-y divide-line text-sm">
                  {g.clients.map((c) => {
                    const states = [...new Set([c.state, ...c.gstRegistrations.map((x) => x.state ?? gstState(x.gstin))].filter(Boolean))];
                    return (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="min-w-0">
                          <Link href={`/app/clients/${c.id}`} className="font-medium text-brand-700 hover:underline">{c.tradeName}</Link>
                          <span className="block text-xs text-muted">{[c.clientCode, c.pan && `PAN ${c.pan}`, states.join(", "), c.gstRegistrations.length ? `${c.gstRegistrations.length} GSTIN${c.gstRegistrations.length > 1 ? "s" : ""}` : null].filter(Boolean).join(" · ")}</span>
                        </span>
                        <span className="flex items-center gap-1">{c.status === "INACTIVE" && <Badge tone="neutral">Discontinued</Badge>}<ActionButton variant="ghost" action={removeFromGroupAction.bind(null, c.id)} confirm={`Take ${c.tradeName} out of ${g.name}?`}>Remove</ActionButton></span>
                      </li>
                    );
                  })}
                </ul>
              )}
              <details className="mt-3 border-t border-line pt-3">
                <summary className="cursor-pointer text-sm font-medium text-brand-700">Add clients / rename / delete</summary>
                <div className="mt-3 grid gap-4 md:grid-cols-2">
                  <GroupAddForm action={addToGroupAction.bind(null, g.id)} clients={pick.filter((c) => c.group !== g.name)} />
                  <div className="space-y-4">
                    <GroupRenameForm action={renameGroupAction.bind(null, g.id)} name={g.name} />
                    <ActionButton variant="danger" action={deleteGroupAction.bind(null, g.id)} confirm={`Delete the group "${g.name}"? Its clients are kept, just not grouped.`}>Delete group</ActionButton>
                  </div>
                </div>
              </details>
            </Card>
          ))}
        </div>
        <div className="min-w-0 space-y-6">
          <Card title="Create a group">
            <GroupCreateForm action={createGroupAction} clients={pick} />
          </Card>
          <Card title="How groups work">
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
              <li><strong className="text-ink">Who creates a group:</strong> anyone who may edit clients — here, or by typing a group name on a client&apos;s <em>Registration details → Client group</em> (a new name creates the group), or in the <em>Client group</em> column of the client Excel import.</li>
              <li><strong className="text-ink">Linking existing clients:</strong> tick them when creating the group, or open a group above → <em>Add clients</em>. A client is in one group at a time; adding it to another moves it.</li>
              <li><strong className="text-ink">One PAN, many GSTINs (registered in more than one state):</strong> keep it as <em>one client</em> and add each state&apos;s GSTIN under <em>GSTIN, contacts &amp; representatives</em> — each GSTIN shows its state and its own GST returns in the compliance tracker. If each state office is run as a separate client (own team, own fee), register them separately and put them in one group; the suggestions above find clients with the same PAN.</li>
              <li>Each client page shows its group and the other clients of the group; the client list can be filtered by group.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
