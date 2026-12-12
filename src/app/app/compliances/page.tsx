import Link from "next/link";
import { clsx } from "clsx";
import { BookOpen, CalendarClock, Workflow } from "lucide-react";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { COMPLIANCE_STATUS_LABELS, complianceStatus, daysRemaining, isEscalated, type ComplianceStatus } from "@/lib/domain/compliance";
import { complianceScope } from "@/lib/services/compliance";
import { clientScope } from "@/lib/services/clients";
import { holidaySet, itemsOf, loadRules } from "@/lib/services/compliance-rules";
import { ruleUsage } from "@/lib/services/compliance-admin";
import { automaticWithoutDate, describeSchedule, iso, periodsBetween, planOccurrences, suggestedStartDate } from "@/lib/domain/compliance-schedule";
import { stageProgress, workflowFor, WORKFLOWS } from "@/lib/domain/compliance-workflows";
import { canDelete } from "@/lib/services/deletions";
import { employeeOptions, lineEmployeeOptions, visibleClientOptions } from "@/lib/services/lookups";
import { seesFirm } from "@/lib/hierarchy";
import { gstinLabel } from "@/lib/domain/gst-state";
import { ActionButton } from "@/components/action-button";
import { DeleteButton } from "@/components/delete-dialog";
import { Badge, buttonClass, Card, DownloadButton, EmptyState, Notice, PageHeader, Stat, TabNav, Table, Td, Th } from "@/components/ui";
import {
  addComplianceColumnAction, addCustomComplianceAction, addExtensionAction, bulkStartAction, completeComplianceEntryAction, createComplianceEntryAction, removeComplianceColumnAction,
  removeCustomComplianceAction, removeExtensionAction, runComplianceTasksAction, saveRuleSettingsAction, setAppliesToFirmAction, setExtendedDateRemarkAction, updateComplianceEntryAction,
} from "./actions";
import { BulkStartForm, CustomComplianceForm, ExtensionForm, RuleSettingsForm } from "./rules-forms";
import { AddColumnForm, AppliesToFirmSelect, ComplianceEntryForm, ExtendedDateForm } from "./forms";

const STATUS_TONE: Record<ComplianceStatus, "ok" | "warn" | "danger" | "info" | "neutral"> = { COMPLETED: "neutral", OVERDUE: "danger", DUE_THIS_WEEK: "warn", UPCOMING: "info", OK: "ok" };
const STATUSES = Object.keys(COMPLIANCE_STATUS_LABELS) as ComplianceStatus[];

export default async function CompliancesPage({ searchParams }: PageProps<"/app/compliances">) {
  const ctx = await requireCapability("compliance.use");
  const sp = await searchParams;
  const manage = can(ctx, "compliance.manage");
  // Firm-wide settings (rules, extended dates, columns): owner / administrators only (client, 4 Dec 2026).
  const firmManage = seesFirm(ctx, "compliance.manage");
  const mayDelete = canDelete(ctx, "compliance");

  const [items, settings] = await Promise.all([
    prisma.complianceItem.findMany({ where: itemsOf(ctx.organization.id), orderBy: { sortOrder: "asc" } }),
    prisma.organizationComplianceSetting.findMany({ where: { organizationId: ctx.organization.id } }),
  ]);
  const departments = [...new Set(items.map((i) => i.department))];
  const dept = typeof sp.dept === "string" && departments.includes(sp.dept) ? sp.dept : departments[0] ?? "";
  const rows = items.filter((i) => i.department === dept);
  const selected = typeof sp.item === "string" ? rows.find((r) => r.id === sp.item) : undefined;
  const tab = sp.tab === "calendar" ? "calendar" : sp.tab === "rules" && firmManage ? "rules" : "tracker";
  const status = STATUSES.find((s) => s === sp.status);
  const appliesTo = new Map(settings.map((s) => [s.complianceItemId, s.appliesToFirm]));
  const extended = new Map(settings.filter((s) => s.extendedDateRemark).map((s) => [s.complianceItemId, s.extendedDateRemark!]));

  const href = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { tab, dept, item: selected?.id, status, ...extra };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    return `/app/compliances?${p}`;
  };

  return (
    <>
      <PageHeader
        icon={<BookOpen />}
        title="Compliance"
        description="Choose a module such as GST to see its compliances, then track each filing: who is responsible, when it is due, and whether it is done."
        actions={
          <span className="flex flex-wrap gap-2">
            <Link href="/app/compliances/due" className={buttonClass("secondary", "sm")}><CalendarClock className="size-4" aria-hidden /> Due dates</Link>
            {tab === "tracker" && <DownloadButton href={`/app/compliances/export?dept=${encodeURIComponent(dept)}${selected ? `&item=${selected.id}` : ""}`}>Export to Excel</DownloadButton>}
          </span>
        }
      />

      <h2 className="mb-2 text-xs font-medium text-muted">Module</h2>
      <TabNav current={dept} tabs={departments.map((d) => ({ key: d, label: d, href: `/app/compliances?tab=${tab}&dept=${encodeURIComponent(d)}`, count: items.filter((i) => i.department === d).length }))} />

      <h2 className="mb-2 mt-1 text-xs font-medium text-muted">{dept} compliances</h2>
      <div className="mb-6 flex flex-wrap gap-1.5" role="group" aria-label={`${dept} compliances`}>
        <Link href={href({ item: undefined })} aria-current={!selected ? "true" : undefined} className={clsx("rounded-full border px-3 py-1 text-sm transition-colors", !selected ? "border-ink bg-ink text-paper" : "border-line bg-surface text-muted hover:border-ink/30 hover:text-ink")}>All {dept}</Link>
        {rows.map((r) => (
          <Link key={r.id} href={href({ item: r.id })} aria-current={selected?.id === r.id ? "true" : undefined} className={clsx("rounded-full border px-3 py-1 text-sm transition-colors", selected?.id === r.id ? "border-ink bg-ink text-paper" : "border-line bg-surface text-muted hover:border-ink/30 hover:text-ink")}>
            {r.name}
          </Link>
        ))}
      </div>

      {selected && (
        <Card title={selected.name} className="mb-6">
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {([["Form / return", selected.form], ["Applicable to", selected.applicableTo], ["Frequency", selected.frequency], ["Due date", selected.dueDateRule], ["Remark (If Date Extend)", extended.get(selected.id) ?? null], ["Late fee / penalty", selected.penalty], ["Remarks", selected.remarks]] as const).map(([k, v]) => (
              <div key={k} className="min-w-0"><dt className="text-xs font-medium text-muted">{k}</dt><dd className="mt-0.5 break-words">{v ?? "—"}</dd></div>
            ))}
          </dl>
        </Card>
      )}

      <nav className="mb-4 inline-flex gap-1 rounded-lg border border-line bg-paper/70 p-1 text-sm" aria-label="View">
        <Link href={href({ tab: "tracker" })} aria-current={tab === "tracker" ? "page" : undefined} className={clsx("rounded-md px-3 py-1", tab === "tracker" ? "bg-ink text-paper" : "text-muted hover:text-ink")}>Tracker</Link>
        <Link href={href({ tab: "calendar" })} aria-current={tab === "calendar" ? "page" : undefined} className={clsx("rounded-md px-3 py-1", tab === "calendar" ? "bg-ink text-paper" : "text-muted hover:text-ink")}>Due-date list</Link>
        {firmManage && <Link href={href({ tab: "rules" })} aria-current={tab === "rules" ? "page" : undefined} className={clsx("rounded-md px-3 py-1", tab === "rules" ? "bg-ink text-paper" : "text-muted hover:text-ink")}>Rules &amp; automatic tasks</Link>}
      </nav>

      {tab === "calendar" ? <Calendar /> : tab === "rules" ? <Rules /> : <Tracker />}
    </>
  );

  function Calendar() {
    const shown = selected ? [selected] : rows;
    return (
      <>
        <div className="mb-4"><Notice tone="warn">Due dates are as compiled in October 2026 and change by notification. Verify each year before relying on them.</Notice></div>
        <Table minWidth={1120}>
          <thead><tr><Th>Compliance</Th><Th>Form</Th><Th>Applicable to</Th><Th>Frequency</Th><Th>Due date</Th><Th>Remark (If Date Extend)</Th><Th>Late fee / penalty</Th><Th>Applies to our firm?</Th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <Td className="font-medium">{r.name}{r.remarks && <div className="text-xs font-normal text-muted">{r.remarks}</div>}</Td>
                <Td className="text-xs">{r.form ?? "—"}</Td>
                <Td className="text-xs">{r.applicableTo ?? "—"}</Td>
                <Td className="text-xs">{r.frequency ?? "—"}</Td>
                <Td className="text-xs">{r.dueDateRule ?? "—"}</Td>
                <Td className="text-xs">
                  {firmManage
                    ? <ExtendedDateForm action={setExtendedDateRemarkAction.bind(null, r.id)} value={extended.get(r.id) ?? ""} label={`Extended date for ${r.name}`} />
                    : extended.get(r.id) ? <span className="font-medium text-warn">{extended.get(r.id)}</span> : "—"}
                </Td>
                <Td className="text-xs">{r.penalty ?? "—"}</Td>
                <Td className="text-xs">
                  {firmManage
                    ? <AppliesToFirmSelect action={setAppliesToFirmAction.bind(null, r.id)} value={!!appliesTo.get(r.id)} label={`Does ${r.name} apply to our firm?`} />
                    : appliesTo.get(r.id) ? "Yes" : "No"}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </>
    );
  }

  async function Tracker() {
    const today = todayDateOnly(ctx.organization.timezone);
    const where: Prisma.ComplianceEntryWhereInput = {
      AND: [complianceScope(ctx), { department: dept }, selected ? { OR: [{ complianceItemId: selected.id }, { complianceType: { contains: selected.name, mode: "insensitive" } }] } : {}],
    };
    const [entries, columns, clients, gstinRows, employees] = await Promise.all([
      prisma.complianceEntry.findMany({
        where,
        orderBy: [{ actionTaken: "asc" }, { dueDate: "asc" }],
        take: 500,
        include: { client: { select: { id: true, tradeName: true } }, responsible: { select: { firstName: true, lastName: true } }, task: { select: { id: true, status: true, workflowCode: true, stageNo: true } } },
      }),
      prisma.complianceColumn.findMany({ where: { organizationId: ctx.organization.id }, orderBy: { sortOrder: "asc" } }),
      // Pickers list only the clients and people related to the person (a Senior: their line).
      manage ? visibleClientOptions(ctx) : Promise.resolve([]),
      manage ? prisma.clientGstRegistration.findMany({ where: { client: { AND: [clientScope(ctx), { status: { in: ["ACTIVE", "ON_HOLD"] } }] } }, orderBy: { createdAt: "asc" }, select: { clientId: true, gstin: true, state: true, branchName: true } }) : Promise.resolve([]),
      manage ? lineEmployeeOptions(ctx) : Promise.resolve([]),
    ]);
    const gstins: Record<string, string[]> = {};
    for (const g of gstinRows) (gstins[g.clientId] ??= []).push(gstinLabel(g));
    const withStatus = entries.map((e) => ({ e, s: complianceStatus(e, today), left: daysRemaining(e.internalDueDate ?? e.dueDate, today), escalated: isEscalated(e, today) }));
    // The Upcoming tile counts everything not yet pressing, so its list does too.
    const shown = status ? withStatus.filter((r) => r.s === status || (status === "UPCOMING" && r.s === "OK")) : withStatus;
    const count = (s: ComplianceStatus) => withStatus.filter((r) => r.s === s).length;
    const choices = items.map((i) => ({ id: i.id, department: i.department, name: i.name, form: i.form, frequency: i.frequency }));
    const custom = (v: unknown) => (v ?? {}) as Record<string, string>;
    const d = (x: Date | null) => (x ? toIsoDate(x) : "");

    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Overdue" value={count("OVERDUE")} href={href({ status: status === "OVERDUE" ? undefined : "OVERDUE" })} active={status === "OVERDUE"} tone={count("OVERDUE") ? "danger" : "neutral"} />
          <Stat label="Due this week" value={count("DUE_THIS_WEEK")} href={href({ status: status === "DUE_THIS_WEEK" ? undefined : "DUE_THIS_WEEK" })} active={status === "DUE_THIS_WEEK"} tone={count("DUE_THIS_WEEK") ? "warn" : "neutral"} />
          <Stat label="Upcoming" value={count("UPCOMING") + count("OK")} href={href({ status: status === "UPCOMING" ? undefined : "UPCOMING" })} active={status === "UPCOMING"} tone="info" />
          <Stat label="Completed" value={count("COMPLETED")} href={href({ status: status === "COMPLETED" ? undefined : "COMPLETED" })} active={status === "COMPLETED"} tone="ok" />
        </div>

        {shown.length === 0 ? (
          <EmptyState kind="calendar" title={`Nothing tracked for ${selected?.name ?? dept} yet`}>{manage ? "Add a filing below to start tracking it." : "Filings you are responsible for will appear here."}</EmptyState>
        ) : (
          <Table minWidth={1500 + columns.length * 140}>
            <thead>
              <tr>
                <Th>S.No</Th><Th>Client</Th><Th>Compliance / licence type</Th><Th>Period</Th><Th>Issuing authority</Th><Th>Licence / reg. no.</Th><Th>Due date</Th><Th>Internal due</Th><Th>Renewal frequency</Th><Th>Responsible person (maker)</Th><Th>Reminder lead days</Th><Th>Days remaining</Th><Th>Status</Th><Th>Task / step</Th><Th>Action taken</Th><Th>Action taken date</Th><Th>Escalated</Th>
                {columns.map((c) => <Th key={c.id}>{c.label}</Th>)}
                <Th>Remarks</Th><Th />
              </tr>
            </thead>
            <tbody>
              {shown.map(({ e, s, left, escalated }, i) => (
                <tr key={e.id}>
                  <Td>{i + 1}</Td>
                  <Td className="font-medium">{e.client ? <Link href={`/app/clients/${e.client.id}`} className="text-brand-700 hover:underline">{e.client.tradeName}</Link> : ctx.organization.tradeName}</Td>
                  <Td>{e.complianceType}{e.unallocated && <div className="text-xs text-warn">No team allocated: went to the fallback person</div>}</Td>
                  <Td className="whitespace-nowrap text-xs">{e.periodLabel ?? "—"}</Td>
                  <Td className="text-xs">{e.issuingAuthority ?? "—"}</Td>
                  <Td className="font-mono text-xs">{e.registrationNumber ?? "—"}</Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(e.dueDate)}</Td>
                  <Td className="whitespace-nowrap text-xs">{e.internalDueDate ? formatDate(e.internalDueDate) : "—"}</Td>
                  <Td className="text-xs">{e.frequency ?? "—"}</Td>
                  <Td className="text-xs">{e.responsible ? `${e.responsible.firstName} ${e.responsible.lastName ?? ""}`.trim() : "—"}</Td>
                  <Td className="text-xs">{e.reminderLeadDays}</Td>
                  <Td className={clsx("text-xs", !e.actionTaken && left < 0 && "font-medium text-danger")}>{e.actionTaken ? "—" : left}</Td>
                  <Td><Badge tone={STATUS_TONE[s]}>{COMPLIANCE_STATUS_LABELS[s]}</Badge></Td>
                  <Td className="text-xs"><TaskCell task={e.task} done={e.actionTaken} /></Td>
                  <Td className="text-xs">{e.actionTaken ? "Yes" : "No"}</Td>
                  <Td className="whitespace-nowrap text-xs">{e.actionTakenOn ? formatDate(e.actionTakenOn) : "—"}</Td>
                  <Td className="text-xs">{escalated ? <Badge tone="danger">Escalated</Badge> : "—"}</Td>
                  {columns.map((c) => <Td key={c.id} className="text-xs">{custom(e.customValues)[c.id] ?? "—"}</Td>)}
                  <Td className="max-w-xs text-xs">{e.remarks ?? "—"}</Td>
                  <Td>
                    <div className="flex flex-wrap items-center gap-1">
                      {!e.actionTaken && (!e.task || ["COMPLETED", "CANCELLED"].includes(e.task.status)) && <ActionButton action={completeComplianceEntryAction.bind(null, e.id)}>Mark done</ActionButton>}
                      {manage && (
                        <details className="text-sm">
                          <summary className="cursor-pointer rounded-md px-2 py-1 text-brand-700 hover:bg-subtle">Edit</summary>
                          <div className="absolute right-4 z-20 mt-2 w-[min(46rem,calc(100vw-3rem))] rounded-xl border border-line bg-surface p-4 shadow-[0_18px_40px_-20px_rgb(15_29_51/.5)]">
                            <ComplianceEntryForm
                              action={updateComplianceEntryAction.bind(null, e.id)}
                              departments={departments}
                              gstins={gstins}
                              items={choices}
                              clients={clients}
                              employees={employees}
                              columns={columns}
                              submitLabel="Save"
                              defaults={{
                                department: e.department, complianceItemId: e.complianceItemId ?? "", complianceType: e.complianceType, clientId: e.clientId ?? "",
                                issuingAuthority: e.issuingAuthority ?? "", registrationNumber: e.registrationNumber ?? "", dueDate: d(e.dueDate), frequency: e.frequency ?? "",
                                responsibleEmployeeId: e.responsibleEmployeeId ?? "", reminderLeadDays: String(e.reminderLeadDays), actionTaken: e.actionTaken, actionTakenOn: d(e.actionTakenOn), remarks: e.remarks ?? "",
                                custom: custom(e.customValues),
                              }}
                            />
                          </div>
                        </details>
                      )}
                      {mayDelete && <DeleteButton entity="compliance" id={e.id} variant="ghost" />}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}

        {manage && (
          <>
            <Card title="Track a filing or licence">
              <ComplianceEntryForm
                key={`${dept}-${selected?.id ?? ""}`}
                action={createComplianceEntryAction}
                departments={departments}
                gstins={gstins}
                items={choices}
                clients={clients}
                employees={employees}
                columns={columns}
                submitLabel="Add to tracker"
                resetOnSuccess
                defaults={{ department: dept, complianceItemId: selected?.id, complianceType: selected?.name }}
              />
            </Card>
            {firmManage && <Card title="Extra tracker columns">
              <p className="mb-3 text-sm text-muted">Need a column that is not listed? Add it here and it appears in this table, in the form above, and in the Excel export.</p>
              {columns.length > 0 && (
                <ul className="mb-4 flex flex-wrap gap-2">
                  {columns.map((c) => (
                    <li key={c.id} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-sm">
                      {c.label}
                      <ActionButton variant="ghost" confirm={`Remove the “${c.label}” column?`} action={removeComplianceColumnAction.bind(null, c.id)}>Remove</ActionButton>
                    </li>
                  ))}
                </ul>
              )}
              <AddColumnForm action={addComplianceColumnAction} />
            </Card>}
          </>
        )}
      </div>
    );
  }

  async function Rules() {
    const organizationId = ctx.organization.id;
    const today = todayDateOnly(ctx.organization.timezone);
    const [rules, usage, people, extensions, holidays] = await Promise.all([
      loadRules(organizationId), ruleUsage(organizationId), employeeOptions(organizationId),
      prisma.complianceDueExtension.findMany({ where: { organizationId }, orderBy: { dueDate: "asc" } }), holidaySet(organizationId),
    ]);
    const list = [...rules.values()].filter((r) => r.department === dept && (!selected || r.itemId === selected.id));
    const peopleOpts = people.map((p) => ({ value: p.value, label: p.label }));
    const end = new Date(today.getTime() + 400 * 86_400_000);
    // A setting holds a chosen person; the sheet's name is used when none is chosen.
    const chosenFallback = new Map((await prisma.organizationComplianceSetting.findMany({ where: { organizationId }, select: { complianceItemId: true, fallbackEmployeeId: true } })).map((x) => [x.complianceItemId, x.fallbackEmployeeId]));
    return (
      <div className="space-y-6">
        <Card title="How automatic compliance tasks work" icon={<Workflow />} actions={<ActionButton variant="primary" action={runComplianceTasksAction}>Create due tasks now</ActionButton>}>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-ink/85">
            <li>On each client, tick its compliances (Clients → client → Details). Their tasks then come <strong>by themselves</strong>, by the rule below, and go into the team&apos;s to-do list. A <strong>first task date</strong> is needed only to start on another day, and for AGM, event and optional compliances. Switch &ldquo;Automatic tasks&rdquo; off to stop one.</li>
            <li>On the task date (shown as &ldquo;next&rdquo; on each rule) one task per client + compliance + period is created (never twice), and again every period, the same number of days before the due date.</li>
            <li>It goes to the client&apos;s team: junior = maker, mid-level / TL = checker, senior = final reviewer (HOD). With no team it goes to the person set here, and administrators are told to allocate.</li>
            <li>Internal due = statutory due − 2 days (the working day before, if that is a Sunday or an office holiday). The maker is reminded 2 days before it; the task is overdue after it; after the statutory due date it is escalated to the final reviewer.</li>
            <li>The task carries the department&apos;s work steps; approving it (checker or final reviewer) marks the filing done.</li>
          </ol>
          <p className="mt-3 text-xs text-muted">Tasks are created every 15 minutes and whenever the app is opened; &ldquo;Create due tasks now&rdquo; runs it at once.</p>
        </Card>
        {list.length === 0 && <EmptyState kind="calendar" title="No compliances here">Pick another module above.</EmptyState>}
        {list.map((r) => {
          const u = usage.get(r.itemId) ?? { clients: 0, scheduled: 0 };
          const wf = workflowFor(r.workflowCode);
          const periodic = !!r.schedule && r.schedule.kind !== "agm" && r.schedule.kind !== "event";
          const next = r.schedule ? planOccurrences({ schedule: r.schedule, startDate: null, leadDays: r.leadDays, internalDays: r.internalDays, holidays }, today, end)[0] : undefined;
          const suggested = periodic ? suggestedStartDate({ schedule: r.schedule!, leadDays: r.leadDays, internalDays: r.internalDays, holidays }, today) : null;
          const periods = periodic ? periodsBetween(r.schedule!, new Date(today.getTime() - 120 * 86_400_000), end).map((p) => ({ key: p.key, label: p.label, due: iso(p.due) })) : [];
          const ext = extensions.filter((x) => x.complianceItemId === r.itemId);
          return (
            <section key={r.itemId} className="rounded-xl border border-line bg-surface p-4" aria-label={r.name}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold">
                    {r.code && <span className="mr-2 rounded bg-subtle px-1.5 py-0.5 font-mono text-xs text-muted">{r.code}</span>}{r.name}
                    {r.isCustom && <span className="ml-2"><Badge tone="info">Firm&apos;s own</Badge></span>}
                    {r.schedule && !r.autoTasks && <span className="ml-2"><Badge tone="warn">Automatic tasks off</Badge></span>}
                  </h3>
                  <p className="mt-0.5 text-xs text-muted">{[r.form, r.schedule ? describeSchedule(r.schedule) : r.dueDateRule ?? "No fixed due date", r.applicableTo].filter(Boolean).join(" · ")}</p>
                  {r.remarks && <p className="mt-0.5 text-xs text-muted">{r.remarks}</p>}
                  <p className="mt-1 text-xs">
                    {wf ? <span>Work steps: <strong>{wf.label}</strong> ({wf.stages.length} steps)</span> : <span className="text-muted">No work steps</span>}
                    {next && <span className="text-muted"> · next: {next.label} — task {formatDate(next.taskDate)}, internal due {formatDate(next.internalDue)}, due <strong className="text-ink">{formatDate(next.due)}</strong></span>}
                  </p>
                </div>
                <p className="shrink-0 text-right text-xs text-muted"><strong className="text-base text-ink">{r.autoTasks && r.schedule ? (automaticWithoutDate(r.schedule, r.isOptional) ? u.clients : u.scheduled) : 0}</strong> / {u.clients} active client{u.clients === 1 ? "" : "s"}<br />with automatic tasks</p>
              </div>
              {r.schedule ? (
                <div className="mt-3 space-y-3 border-t border-line pt-3">
                  <RuleSettingsForm action={saveRuleSettingsAction.bind(null, r.itemId)} name={r.name} people={peopleOpts} hint={r.fallbackHint}
                    defaults={{ leadDays: r.leadDays, internalDays: r.internalDays, fallbackEmployeeId: chosenFallback.get(r.itemId) ?? "", autoTasks: r.autoTasks }} />
                  {r.fallbackName
                    ? <p className="-mt-1 text-xs text-muted">With no team allocated, tasks go to <strong className="text-ink">{r.fallbackName}</strong>.</p>
                    : <p className="-mt-1 text-xs text-warn">With no team allocated, tasks go to nobody yet: choose a person (administrators are told meanwhile).</p>}
                  {periodic && u.clients > u.scheduled && suggested && <BulkStartForm action={bulkStartAction.bind(null, r.itemId)} suggested={iso(suggested)} pending={u.clients - u.scheduled} />}
                  {periods.length > 0 && (
                    <details className="text-sm" open={ext.length > 0}>
                      <summary className="cursor-pointer text-xs font-medium text-brand-700">Government extended a due date?{ext.length ? ` (${ext.length} extension${ext.length === 1 ? "" : "s"})` : ""}</summary>
                      <div className="mt-2 space-y-2">
                        {ext.map((x) => (
                          <p key={x.id} className="flex flex-wrap items-center gap-2 text-xs">
                            <Badge tone="warn">{x.periodLabel}</Badge> extended to <strong>{formatDate(x.dueDate)}</strong>{x.remark && <span className="text-muted">({x.remark})</span>}
                            <ActionButton variant="ghost" confirm={`Remove the extension of ${x.periodLabel}? Its filings go back to the usual due date.`} action={removeExtensionAction.bind(null, x.id)}>Remove</ActionButton>
                          </p>
                        ))}
                        <ExtensionForm action={addExtensionAction.bind(null, r.itemId)} periods={periods} />
                      </div>
                    </details>
                  )}
                </div>
              ) : <p className="mt-2 text-xs text-muted">No fixed due date: no automatic task. Track it by hand in the tracker when it arises.</p>}
              {r.isCustom && <div className="mt-2"><ActionButton variant="ghost" confirm={`Remove ${r.name} from the list? Clients that have it keep it.`} action={removeCustomComplianceAction.bind(null, r.itemId)}>Remove from the list</ActionButton></div>}
            </section>
          );
        })}
        <Card title="Add a compliance of your own">
          <p className="mb-3 text-sm text-muted">Not in the list? Add it with its due-date rule: it can then be chosen for clients, and creates tasks like the others.</p>
          <CustomComplianceForm action={addCustomComplianceAction} departments={departments} workflows={WORKFLOWS.map((w) => ({ value: w.code, label: `${w.label} (${w.stages.length} steps)` }))} people={peopleOpts} />
        </Card>
        <Card title="Work steps of each department">
          <div className="grid gap-2 md:grid-cols-2">
            {WORKFLOWS.map((w) => (
              <details key={w.code} className="rounded-lg border border-line px-3 py-2 text-sm">
                <summary className="cursor-pointer font-medium">{w.label} <span className="font-normal text-muted">· {w.usedFor}</span></summary>
                <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-xs">
                  {w.stages.map((st) => <li key={st.name}>{st.name} <span className="text-muted">— {st.doneBy}; {st.evidence}</span></li>)}
                </ol>
              </details>
            ))}
          </div>
        </Card>
      </div>
    );
  }
}

/** The tracker's task cell: the step reached, linking to the task. */
function TaskCell({ task, done }: { task: { id: string; status: string; workflowCode: string | null; stageNo: number } | null; done: boolean }) {
  if (!task) return <>—</>;
  const p = stageProgress(task.workflowCode, task.stageNo);
  const text = task.status === "CANCELLED" ? "Task cancelled" : done ? "Done" : p ? (p.stageNo ? `Step ${p.stageNo}/${p.total}` : "Not started") : "Open task";
  return <Link href={`/app/tasks/${task.id}`} className="text-brand-700 hover:underline" title={p?.label}>{text}</Link>;
}
