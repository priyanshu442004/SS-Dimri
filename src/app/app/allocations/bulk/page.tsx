import type { Metadata } from "next";
import Link from "next/link";
import { Users } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { formatDate, isoDateInTz } from "@/lib/dates";
import { capacityFromPolicy, describeHours } from "@/lib/domain/allocation";
import { describeSchedule } from "@/lib/domain/allocation-schedule";
import { getPolicy } from "@/lib/services/office-rules";
import { refreshAllocationStatuses } from "@/lib/services/allocations";
import { allocatableClientWhere, allocationScope } from "@/lib/services/allocation-views";
import { employeeOptions } from "@/lib/services/lookups";
import { Badge, Card, Notice, PageHeader, TabNav } from "@/components/ui";
import { bulkAllocateAction, bulkTransferAction, createHandoverAction, endHandoverAction } from "./actions";
import { BulkAllocateForm, BulkTransferForm, HandoverForm } from "./forms";
import { handoverList, sweepHandovers } from "@/lib/services/handovers";
import { ActionButton } from "@/components/action-button";

export const metadata: Metadata = { title: "Bulk allocate / transfer" };
const UUID = /^[0-9a-f-]{36}$/i;
const person = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

// Bulk allocation and bulk transfer (tracker S.No. 105, 106): one person to many clients, or many
// clients from one person to another, in one go. History is kept as for a single change.
export default async function BulkAllocationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("allocations.manage");
  const sp = await searchParams;
  const tab = sp.tab === "transfer" ? "transfer" : sp.tab === "handover" ? "handover" : "allocate";
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  // Everything the page needs is read at the same time (26 Dec 2026: the page took 4.7 seconds).
  const [scope, everyone, policy, clients] = await Promise.all([
    allocationScope(ctx),
    employeeOptions(ctx),
    getPolicy(ctx.organization.id),
    tab === "allocate" ? loadClients() : Promise.resolve([]),
    refreshAllocationStatuses(ctx.organization.id, today),
  ]);
  const employees = scope.firm ? everyone : everyone.filter((e) => (scope.line ?? []).includes(e.value));
  const capacity = capacityFromPolicy(policy.row);

  return (
    <>
      <PageHeader icon={<Users />} title="Bulk allocate / transfer" back={{ href: "/app/allocations", label: "Team allocation" }}
        description="Allocate one person to many clients at once, move many clients from one person to another for good, or hand someone's work over for a few days while they are away. Every change keeps its history." />
      <TabNav current={tab} tabs={[
        { key: "allocate", label: "Allocate one person to many clients", href: "/app/allocations/bulk" },
        { key: "transfer", label: "Transfer clients to another person", href: "/app/allocations/bulk?tab=transfer" },
        { key: "handover", label: "Temporary handover (leave)", href: "/app/allocations/bulk?tab=handover" },
      ]} />
      {tab === "allocate" ? <Allocate /> : tab === "handover" ? <Handover /> : <Transfer />}
    </>
  );

  /** Only clients the person may allocate: their line's and the ones nobody has yet (12 Dec 2026). */
  function loadClients() {
    return prisma.client.findMany({
      where: allocatableClientWhere(ctx),
      orderBy: { tradeName: "asc" },
      select: {
        id: true, tradeName: true, clientCode: true,
        teamAllocations: { where: { status: { in: ["ACTIVE", "PLANNED"] } }, select: { employee: { select: { id: true, firstName: true, lastName: true } } } },
      },
    });
  }

  function Allocate() {
    const list = clients.map((c) => ({
      id: c.id, name: c.tradeName, code: c.clientCode,
      people: [...new Map(c.teamAllocations.map((a) => [a.employee.id, { id: a.employee.id, name: person(a.employee) }])).values()],
    }));
    return (
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card title="Allocate one person to many clients">
          <BulkAllocateForm action={bulkAllocateAction} employees={employees} clients={list} today={today} capacity={capacity} />
        </Card>
        <Card title="How it works">
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
            <li>A new junior joins a team with 30 clients? Choose <strong className="text-ink">Clients of</strong> the senior, tick all, and allocate — with the same days and hours as the senior on each client, and the senior as reviewer.</li>
            <li>Or pick any clients by searching, or <strong className="text-ink">Clients with no team yet</strong>.</li>
            <li>Each client is saved on its own. A client the person is already on, or that would overbook their day, is skipped and the reason is shown; tick &ldquo;Allow overlap&rdquo; to save those anyway.</li>
            <li>The person gets one notification listing their new clients.</li>
          </ul>
        </Card>
      </div>
    );
  }

  async function Transfer() {
    const from = typeof sp.from === "string" && UUID.test(sp.from) && everyone.some((e) => e.value === sp.from) && (scope.firm || (scope.line ?? []).includes(sp.from)) ? sp.from : "";
    const rows = from
      ? await prisma.teamAllocation.findMany({
          where: { organizationId: ctx.organization.id, employeeId: from, status: { in: ["ACTIVE", "PLANNED"] } },
          orderBy: { client: { tradeName: "asc" } },
          include: { client: { select: { tradeName: true, clientCode: true } } },
        })
      : [];
    const num = (d: unknown) => (d === null || d === undefined ? null : Number(d));
    const fromName = everyone.find((e) => e.value === from)?.label;
    return (
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card title={from ? `Move ${fromName?.split(" — ")[0]}'s clients` : "Whose clients are you moving?"}>
          <form className="mb-4 flex flex-wrap items-end gap-2">
            <input type="hidden" name="tab" value="transfer" />
            <label className="text-sm"><span className="mb-1 block font-medium">From team member</span>
              <select name="from" defaultValue={from} className="h-10 w-72 max-w-full rounded-md border border-line bg-surface px-2 text-sm">
                <option value="">Choose…</option>
                {everyone.filter((e) => scope.firm || (scope.line ?? []).includes(e.value)).map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
              </select>
            </label>
            <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Show their clients</button>
          </form>
          {from && (
            <BulkTransferForm key={from} action={bulkTransferAction} employees={everyone} from={from} today={today}
              rows={rows.map((a) => ({
                id: a.id, client: a.client.tradeName, code: a.client.clientCode, status: a.status,
                days: describeSchedule(a), hours: describeHours({ firstHalfHours: num(a.firstHalfHours), secondHalfHours: num(a.secondHalfHours) }, capacity),
                period: `${formatDate(a.startDate)} – ${a.endDate ? formatDate(a.endDate) : "ongoing"}`,
              }))} />
          )}
        </Card>
        <Card title="How it works">
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
            <li>Use it when someone leaves the job or moves to other clients.</li>
            <li>Each ticked allocation ends the day before the effective date and the new person takes it over from that date, with the same days, hours and reviewer. The old allocation stays in history.</li>
            <li>An allocation that has not started yet simply moves to the new person.</li>
            <li>Tick &ldquo;Also make the new person the reviewer / team leader&rdquo; to hand over the old person&apos;s review duties too.</li>
          </ul>
          <div className="mt-3"><Notice tone="info">Someone leaving? After moving their clients, finish the exit on their <Link href="/app/employees" className="font-medium underline">employee record</Link>.</Notice></div>
        </Card>
      </div>
    );
  }

  async function Handover() {
    await sweepHandovers(ctx.organization.id, ctx.organization.timezone);
    const list = await handoverList(ctx);
    const people = everyone.filter((e) => scope.firm || (scope.line ?? []).includes(e.value));
    const who = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
    const TONE = { ACTIVE: "ok", SCHEDULED: "info", RETURNED: "neutral", CANCELLED: "neutral" } as const;
    const LABEL = { ACTIVE: "Covering now", SCHEDULED: "Starts later", RETURNED: "Given back", CANCELLED: "Cancelled" } as const;
    const from = typeof sp.from === "string" && UUID.test(sp.from) ? sp.from : undefined;
    return (
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="min-w-0 space-y-6">
          <Card title="Hand over someone's work for a few days">
            <HandoverForm action={createHandoverAction} employees={people} today={today} defaultFrom={from} />
          </Card>
          <Card title="How it works">
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
              <li>For long leave or a short absence: the cover gets the person&apos;s <strong className="text-ink">clients</strong> (a temporary allocation on each), their <strong className="text-ink">open tasks</strong>, and their <strong className="text-ink">approvals</strong> (their team&apos;s leave, late / half-day forms, plans and EOD reports) from the first day.</li>
              <li>The day after the last day, everything goes back by itself: open tasks return to the person, the temporary allocations end and the cover stops getting their team&apos;s requests. Work finished meanwhile stays done.</li>
              <li>&ldquo;End now&rdquo; gives everything back early (the person is back sooner). A handover that has not started can be cancelled.</li>
              <li>Different from <Link href="/app/allocations/bulk?tab=transfer" className="font-medium text-brand-700 hover:underline">Transfer clients</Link>, which moves clients for good.</li>
            </ul>
          </Card>
        </div>
        <Card title={`Handovers (${list.length})`} padded={false}>
          {list.length === 0 ? <p className="p-4 text-sm text-muted">No handover yet.</p> : (
            <ul className="divide-y divide-line text-sm">
              {list.map((h) => (
                <li key={h.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
                  <div className="min-w-0">
                    <p className="font-medium">{who(h.fromEmployee)} <span className="font-normal text-muted">→ covered by</span> {who(h.toEmployee)}</p>
                    <p className="text-xs text-muted">{formatDate(h.startDate)} – {formatDate(h.endDate)}{h.reason ? ` · ${h.reason}` : ""} · by {h.createdBy?.name ?? "—"}</p>
                    <p className="mt-1 text-xs">{h.summary ? `Moved: ${h.summary}` : [h.includeClients && "clients", h.includeTasks && "open tasks", h.includeApprovals && "approvals"].filter(Boolean).join(", ")}</p>
                    {h.returnedAt && <p className="text-xs text-muted">{h.status === "CANCELLED" ? "Cancelled" : "Given back"} {formatDate(h.returnedAt)}</p>}
                  </div>
                  <span className="flex shrink-0 items-center gap-2">
                    <Badge tone={TONE[h.status as keyof typeof TONE] ?? "neutral"}>{LABEL[h.status as keyof typeof LABEL] ?? h.status}</Badge>
                    {(h.status === "ACTIVE" || h.status === "SCHEDULED") && (
                      <ActionButton variant="secondary" action={endHandoverAction.bind(null, h.id)} confirm={h.status === "ACTIVE" ? `End now? ${who(h.fromEmployee)}'s open tasks, clients and approvals go back to them today.` : "Cancel this handover?"}>
                        {h.status === "ACTIVE" ? "End now" : "Cancel"}
                      </ActionButton>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    );
  }
}
