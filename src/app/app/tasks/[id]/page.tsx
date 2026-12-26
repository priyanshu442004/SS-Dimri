import Link from "next/link";
import { DeleteFileButton } from "@/components/delete-file-button";
import { canDeleteFiles } from "@/lib/services/file-removal";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { dateTimeLocalInTz, formatDate, formatDateTime } from "@/lib/dates";
import { stageProgress } from "@/lib/domain/compliance-workflows";
import { isTaskOverdue } from "@/lib/domain/derived";
import { TASK_ACTION_LABELS } from "@/lib/domain/task-workflow";
import { loadTaskForCtx, mayEditTask, taskActionsFor } from "@/lib/services/tasks";
import { taskEmployeeOptions, visibleClientOptions } from "@/lib/services/lookups";
import { Badge, Card, DetailList, humanize, PageHeader, StatusBadge } from "@/components/ui";
import { escalateTaskAction, addReminderAction, addRemarkAction, editTaskAction, cancelReminderAction, setAssigneesAction, setClientSharingAction, setTaskStageAction, taskTransitionAction } from "../actions";
import { ActionButton } from "@/components/action-button";
import { DeleteButton } from "@/components/delete-dialog";
import { VoicePlayer } from "@/components/voice-note";
import { canDelete } from "@/lib/services/deletions";
import { CalendarClock, FileText, Image as ImageIcon, Mic } from "lucide-react";
import { escalationsOfTask, mayDecide, mayEscalate } from "@/lib/services/task-escalations";
import { mayOrder, taskRanks } from "@/lib/services/task-order";
import { ESCALATION_STATUS, type EscalationStatus } from "@/lib/domain/task-escalation";
import { EscalationDecision } from "../escalation";
import { CANCEL_REASONS, type CancelReason } from "@/lib/domain/task-workflow";
import { filedStage, referenceLabel } from "@/lib/domain/tracker-registers";
import { EscalateForm } from "../escalation-forms";
import { PBadge } from "../p-badge";
import { withdrawEscalationAction } from "../actions";
import { AssignForm, EditTaskForm, ReminderForm, RemarkForm, SharingForm, StageForm, TransitionForm } from "./forms";

export default async function TaskDetailPage({ params, searchParams }: PageProps<"/app/tasks/[id]">) {
  const ctx = await requireCapability("tasks.use");
  const { id } = await params;
  const query = await searchParams;
  const openEdit = query.edit === "1";
  const scoped = await loadTaskForCtx(ctx, id);
  if (!scoped) notFound();

  const t = await prisma.task.findUniqueOrThrow({
    where: { id: scoped.id },
    include: {
      client: { select: { id: true, tradeName: true, contacts: { where: { isPrimary: true }, take: 1 } } },
      clientService: { include: { service: true } },
      maker: { select: { id: true, firstName: true, lastName: true } },
      checker: { select: { id: true, firstName: true, lastName: true } },
      reviewer: { select: { id: true, firstName: true, lastName: true } },
      complianceEntry: { select: { id: true, department: true, periodLabel: true, dueDate: true, internalDueDate: true, filingReference: true, filedOn: true, actionTaken: true, actionTakenOn: true, unallocated: true, item: { select: { code: true, name: true, form: true } } } },
      notice: { select: { id: true, department: true, section: true, reference: true, replyDueDate: true, status: true } },
      writingFrom: { select: { firstName: true, lastName: true } },
      createdBy: { select: { name: true } },
      assignments: { where: { removedAt: null }, include: { employee: { select: { id: true, firstName: true, lastName: true } } } },
      attachments: { include: { file: { select: { id: true, originalFileName: true, uploadedBy: { select: { name: true } } } } }, orderBy: { createdAt: "asc" } },
      reminders: { orderBy: { remindAt: "asc" } },
      activities: { orderBy: { createdAt: "desc" }, include: { actor: { select: { name: true, memberships: { select: { role: true }, take: 1 } } } }, take: 100 },
      reviews: { orderBy: { createdAt: "desc" }, include: { reviewer: { select: { firstName: true, lastName: true } } } },
    },
  });
  const actions = await taskActionsFor(ctx, scoped);
  // Team members can re-assign only tasks they created; leads any task.
  const canAssign = can(ctx, "tasks.review") || (can(ctx, "tasks.create") && t.createdById === ctx.user.id);
  const voiceNotes = t.attachments.filter((a) => a.kind === "AUDIO");
  const files = t.attachments.filter((a) => a.kind !== "AUDIO");
  const employees = canAssign ? await taskEmployeeOptions(ctx) : [];
  const nameOf = new Map(employees.map((e) => [e.value, e.label.split(" — ")[0]]));
  const person = (p: { firstName: string; lastName: string | null } | null) => (p ? `${p.firstName} ${p.lastName ?? ""}`.trim() : "—");
  const editable = mayEditTask(ctx, t);
  const editClients = editable ? await visibleClientOptions(ctx) : [];
  const local = (d: Date | null) => (d ? dateTimeLocalInTz(d, ctx.organization.timezone) : "");
  const stages = stageProgress(t.workflowCode, t.stageNo);
  const me = ctx.employee?.id;
  const open = !["COMPLETED", "CANCELLED"].includes(t.status);
  const numberLabel = t.complianceEntry ? referenceLabel(t.complianceEntry.item?.code) : null;
  const needs = numberLabel && !t.complianceEntry!.filingReference ? numberLabel : null;
  const canStage = open && (can(ctx, "tasks.review") || (!!me && (t.assignments.some((a) => a.employee.id === me) || [t.makerEmployeeId, t.checkerEmployeeId, t.reviewerEmployeeId].includes(me))));

  // Order of work and "I can't do this task" (client, 21 Dec 2026).
  const [ranks, escalations] = await Promise.all([taskRanks(ctx.organization.id, t.assignments.map((a) => a.employeeId)), escalationsOfTask(t.id)]);
  const rankOf = (employeeId: string) => ranks.get(`${employeeId}|${t.id}`);
  const orderFor = (await Promise.all(t.assignments.map(async (a) => ((await mayOrder(ctx, a.employeeId)) ? a.employeeId : null)))).find(Boolean) ?? null;
  const waiting = open ? escalations.filter((e) => e.status === "PENDING") : [];
  const mineWaiting = waiting.find((e) => e.employeeId === me);
  const toDecide = (await Promise.all(waiting.map(async (e) => ((await mayDecide(ctx, e)) ? e : null)))).filter((e) => !!e);
  const canEscalate = mayEscalate(ctx, scoped);
  const colleagues = (canEscalate && !mineWaiting) || toDecide.length ? (employees.length ? employees : await taskEmployeeOptions(ctx)) : [];
  const giver = scoped.assignments.find((a) => a.employeeId === me)?.assignedById ?? t.createdById;
  const giverName = canEscalate && giver && giver !== ctx.user.id ? (await prisma.organizationMembership.findFirst({ where: { organizationId: ctx.organization.id, userId: giver, status: "ACTIVE", viewOnly: false }, select: { user: { select: { name: true } } } }))?.user.name ?? null : null;

  return (
    <>
      <PageHeader
        title={t.title}
        back={{ href: "/app/tasks", label: "Tasks" }}
        actions={
          <span className="flex flex-wrap gap-2">
            {editable && <Link href={`/app/tasks/${t.id}?edit=1#edit`} className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-subtle">Edit task</Link>}
            {canDelete(ctx, "task") && <DeleteButton entity="task" id={t.id} redirectTo="/app/tasks" />}
          </span>
        }
        description={
          <span className="flex flex-wrap items-center gap-2">
            {(rankOf(me ?? "") || t.assignments.length === 1) && <PBadge n={rankOf(me ?? "") ?? rankOf(t.assignments[0]?.employeeId ?? "")} />}
            <StatusBadge status={t.status} />
            {waiting.length > 0 && <Badge tone="warn">Escalated</Badge>}
            {t.isAsap && <Badge tone="danger">ASAP</Badge>}
            <StatusBadge status={t.priority} label={`${humanize(t.priority)} priority`} />
            {isTaskOverdue(t) && <StatusBadge status="OVERDUE" />}
          </span>
        }
      />
      {toDecide.map((e) => (
        <div key={e.id} className="mb-6 max-w-3xl"><Card title="Decide: this task was sent back"><EscalationDecision ctx={ctx} e={e} people={colleagues} onTask /></Card></div>
      ))}
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <Card title="Details">
            {t.description && <p className="mb-4 whitespace-pre-wrap text-sm leading-relaxed">{t.description}</p>}
            <DetailList
              items={[
                ["Client", t.client ? <Link href={`/app/clients/${t.client.id}`} className="text-brand-700 hover:underline">{t.client.tradeName}</Link> : "Internal"],
                ["Service", t.clientService?.service.name],
                ["Client contact", t.client?.contacts[0] ? `${t.client.contacts[0].name} ${t.client.contacts[0].mobile ?? ""}` : null],
                ["Timeline", `${formatDateTime(t.startAt)} → ${formatDateTime(t.dueAt)}`],
                ["Assigned to", t.assignments.length ? (
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {t.assignments.map((a) => <span key={a.employee.id} className="inline-flex items-center gap-1">{person(a.employee)} <PBadge n={rankOf(a.employee.id)} who={a.employee.firstName} /></span>)}
                    {orderFor && open && <Link href={`/app/tasks?scope=order&person=${orderFor}`} className="text-xs font-medium text-brand-700 hover:underline">Change order of work</Link>}
                  </span>
                ) : "Unassigned"],
                ["Maker", `${person(t.maker)} · ${humanize(t.makerStatus)}`],
                ["Checker", `${person(t.checker)} · ${humanize(t.checkerStatus)}`],
                ...(t.reviewer ? [["Final reviewer (HOD)", person(t.reviewer)] as [string, string]] : []),
                ["Writing for (client side)", t.writingForRemark],
                ["Writing from (team side)", [t.writingFrom ? person(t.writingFrom) : null, t.writingFromRemark].filter(Boolean).join(" — ")],
                ["Created", `${formatDateTime(t.createdAt)} by ${t.createdBy?.name ?? "—"}`],
              ]}
            />
          </Card>

          <Card title="Remarks & attachments">
            <RemarkForm action={addRemarkAction.bind(null, t.id)} canShare={t.clientVisible && !!t.clientId} />
            {voiceNotes.length > 0 && (
              <div className="mt-4">
                <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted"><Mic className="size-3.5" aria-hidden /> Voice notes ({voiceNotes.length})</h3>
                <ul className="space-y-2">
                  {voiceNotes.map((a, i) => (
                    <li key={a.id} className="rounded-lg border border-line bg-paper/60 p-2">
                      <VoicePlayer fileId={a.file.id} seconds={a.durationSeconds} label={`Voice note ${i + 1}`} />
                      <p className="mt-1 flex items-center justify-between gap-2 px-1 text-xs text-muted">
                        <span>{a.file.uploadedBy?.name ?? "—"} · {formatDateTime(a.createdAt)}</span>
                        {canDeleteFiles(ctx) && <DeleteFileButton fileId={a.file.id} what="voice note" />}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {files.length > 0 && (
              <ul className="mt-4 flex flex-wrap gap-2">
                {files.map((a) => (
                  <li key={a.id} className="inline-flex items-center gap-1">
                    <a href={`/api/files/${a.file.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs transition-colors hover:bg-subtle">
                      {a.kind === "IMAGE" ? <ImageIcon className="size-3.5" aria-hidden /> : <FileText className="size-3.5" aria-hidden />} {a.caption ?? a.file.originalFileName}
                    </a>
                    {canDeleteFiles(ctx) && <DeleteFileButton fileId={a.file.id} what="attachment" />}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="History">
            <ol className="space-y-3 text-sm">
              {t.activities.map((a) => (
                <li key={a.id} className="border-l-2 border-line pl-3">
                  <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    {formatDateTime(a.createdAt)} · {a.actor?.name ?? "System"}
                    {a.actor?.memberships[0]?.role === "CLIENT" && <Badge tone="warn">Client</Badge>}
                    {a.clientVisible && a.actor?.memberships[0]?.role !== "CLIENT" && <Badge tone="info">Visible to client</Badge>}
                  </p>
                  <p>
                    {a.type === "COMMENT" && <span className="whitespace-pre-wrap">{a.note}</span>}
                    {a.type === "STATUS_CHANGED" && <>Status: {humanize(a.fromValue ?? "")} → <strong>{humanize(a.toValue ?? "")}</strong>{a.note && <span className="text-muted"> — {a.note}</span>}</>}
                    {a.type === "CREATED" && <>Task created{a.note ? <span className="text-muted"> — {a.note}</span> : null}</>}
                    {a.type === "UPDATED" && <>{a.note}</>}
                    {a.type === "ASSIGNED" && <>Assigned {nameOf.get(a.toValue ?? "") ?? "a team member"}</>}
                    {a.type === "UNASSIGNED" && <>Unassigned {nameOf.get(a.fromValue ?? "") ?? "a team member"}</>}
                    {a.type === "ATTACHMENT_ADDED" && <>Attached {a.toValue}</>}
                  </p>
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <div className="space-y-6">
          {editable && (
            <div id="edit" className="scroll-mt-20">
            <Card title="Edit task">
              <details open={openEdit}>
                <summary className="cursor-pointer text-sm text-muted">Entered something wrong? You (who assigned it) can edit the details until the work is started.</summary>
                <div className="mt-3">
                  <EditTaskForm
                    action={editTaskAction.bind(null, t.id)}
                    clients={t.client && !editClients.some((c) => c.value === t.client!.id) ? [{ value: t.client.id, label: t.client.tradeName }, ...editClients] : editClients}
                    d={{
                      title: t.title, clientId: t.clientId ?? "", priority: t.priority, isAsap: t.isAsap ? "on" : "", startAt: local(t.startAt), dueAt: local(t.dueAt),
                      description: t.description ?? "", writingForRemark: t.writingForRemark ?? "", writingFromRemark: t.writingFromRemark ?? "",
                    }}
                  />
                </div>
              </details>
            </Card>
            </div>
          )}
          {t.complianceEntry && (
            <Card title="Compliance filing" icon={<CalendarClock />}>
              <DetailList
                items={[
                  ["Compliance", `${t.complianceEntry.item?.name ?? "—"}${t.complianceEntry.item?.code ? ` (${t.complianceEntry.item.code})` : ""}`],
                  ["Period", t.complianceEntry.periodLabel],
                  ["Internal due date", t.complianceEntry.internalDueDate ? formatDate(t.complianceEntry.internalDueDate) : null],
                  ["Statutory due date", <span key="s">{formatDate(t.complianceEntry.dueDate)}{open && !t.complianceEntry.actionTaken && t.complianceEntry.dueDate < new Date(new Date().toDateString()) && <> <Badge tone="danger">Already passed</Badge></>}</span>],
                  ...(numberLabel ? [[numberLabel, t.complianceEntry.filingReference ? <span key="n">{t.complianceEntry.filingReference}{t.complianceEntry.filedOn && <span className="text-muted"> · filed on {formatDate(t.complianceEntry.filedOn)}</span>}</span> : <Badge key="n" tone="warn">{t.complianceEntry.actionTaken ? "Filed – number pending" : "Needed before approval"}</Badge>] as [string, React.ReactNode]] : []),
                  ["Filing", t.complianceEntry.actionTaken ? `Done${t.complianceEntry.actionTakenOn ? ` on ${formatDate(t.complianceEntry.actionTakenOn)}` : ""}` : "Not done yet: approving this task marks it done"],
                ]}
              />
              {t.complianceEntry.unallocated && !t.assignments.length && !t.makerEmployeeId && <p className="mt-3 rounded-md bg-warn-bg px-2 py-1.5 text-xs text-warn">No team is allocated to this client yet, so nobody has this task. {can(ctx, "allocations.manage") ? <Link href={`/app/allocations?client=${t.clientId ?? ""}`} className="font-medium underline">Allocate a team</Link> : "Ask an administrator to allocate a team"}: the task then goes to it by itself.</p>}
              <p className="mt-3 text-xs"><Link href={`/app/compliances/due?client=${t.clientId ?? ""}`} className="text-brand-700 hover:underline">All due dates of this client →</Link></p>
            </Card>
          )}
          {t.notice && (
            <Card title="Notice" icon={<CalendarClock />}>
              <DetailList items={[["Notice", [t.notice.department, t.notice.section, t.notice.reference].filter(Boolean).join(" · ")], ["Reply due by", formatDate(t.notice.replyDueDate)], ["Status", humanize(t.notice.status)]]} />
              <p className="mt-2 text-xs text-muted">Approving this task marks the notice replied.</p>
            </Card>
          )}
          {stages && (
            <Card title={`Work steps · ${stages.workflow.label}`} actions={<span className="text-xs text-muted">{stages.stageNo} of {stages.total} · {stages.percent}%</span>}>
              <StageForm action={setTaskStageAction.bind(null, t.id)} stages={stages.workflow.stages} current={stages.stageNo} canEdit={canStage} needs={needs} filedAt={filedStage(t.workflowCode)} />
            </Card>
          )}
          <Card title="Update status">
            {t.status === "CANCELLED" && t.cancelReason && <p className="mb-3 rounded-md bg-subtle px-3 py-2 text-sm">Cancelled: <strong>{CANCEL_REASONS[t.cancelReason as CancelReason] ?? t.cancelReason}</strong></p>}
            {actions.length === 0 ? (
              <p className="text-sm text-muted">No status changes available to you right now.</p>
            ) : (
              <>
                <TransitionForm action={taskTransitionAction.bind(null, t.id)} actions={actions.map((a) => ({ action: a, label: TASK_ACTION_LABELS[a] }))} needs={needs} />
                {actions.includes("submit") && ctx.employee && <p className="mt-3 text-xs text-muted">When you submit for review, the time you worked on this task (from “Start / resume work”) is added to your timesheet.</p>}
              </>
            )}
          </Card>
          {canEscalate && (
            <div id="escalate" className="scroll-mt-20">
              <Card title="Can't do this task?">
                {mineWaiting ? (
                  <div className="space-y-2 text-sm">
                    <p>Sent {formatDateTime(mineWaiting.createdAt)} to <strong>{mineWaiting.sentTo?.name ?? "your Team Lead"}</strong>; waiting for a decision.</p>
                    <p className="rounded-md bg-subtle px-3 py-2">{mineWaiting.reason}</p>
                    <ActionButton action={withdrawEscalationAction.bind(null, mineWaiting.id)} confirm="Take this back and do the task yourself?">Take it back, I will do it</ActionButton>
                  </div>
                ) : (
                  <details open={query.escalate === "1"}>
                    <summary className="cursor-pointer text-sm text-muted">Too much work, on leave, or not your area? Escalate it to {giverName ?? "your Team Lead"} with the reason.</summary>
                    <div className="mt-3"><EscalateForm action={escalateTaskAction.bind(null, t.id)} people={colleagues.filter((p) => p.value !== me)} to={giverName ?? "your Team Lead"} /></div>
                  </details>
                )}
              </Card>
            </div>
          )}
          {escalations.some((e) => e.status !== "PENDING") && (
            <Card title="Earlier escalations">
              <ul className="space-y-2 text-sm">
                {escalations.filter((e) => e.status !== "PENDING").map((e) => (
                  <li key={e.id}><Badge tone={e.status === "KEPT" ? "warn" : e.status === "WITHDRAWN" ? "neutral" : "ok"}>{ESCALATION_STATUS[e.status as EscalationStatus]}</Badge> <span className="text-muted">{person(e.employee)} · {formatDateTime(e.createdAt)}</span><p className="mt-0.5">{e.reason}</p>{e.decisionNote && <p className="text-xs text-muted">{e.decidedBy?.name ? `${e.decidedBy.name}: ` : ""}{e.decisionNote}</p>}</li>
                ))}
              </ul>
            </Card>
          )}
          {t.reviews.length > 0 && (
            <Card title="Checker reviews">
              <ul className="space-y-2 text-sm">
                {t.reviews.map((r) => (
                  <li key={r.id}>
                    <StatusBadge status={r.decision === "APPROVED" ? "APPROVED" : "CHANGES_REQUESTED"} /> <span className="text-muted">{person(r.reviewer)} · {formatDateTime(r.createdAt)}</span>
                    {r.comment && <p className="mt-0.5">{r.comment}</p>}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {t.clientId && can(ctx, "tasks.review") && (
            <Card title="Client portal">
              <p className="mb-2 text-sm text-muted">{t.clientVisible ? "Shared with the client." : "Not shared — internal only."} Observation: {humanize(t.clientObservationStatus)}</p>
              <SharingForm action={setClientSharingAction.bind(null, t.id)} shared={t.clientVisible} />
            </Card>
          )}
          {canAssign && (
            <Card title="Assignment">
              <AssignForm
                action={setAssigneesAction.bind(null, t.id)}
                employees={employees}
                assigned={t.assignments.map((a) => a.employeeId)}
                maker={t.makerEmployeeId ?? ""}
                checker={t.checkerEmployeeId ?? ""}
              />
            </Card>
          )}
          <Card title="Reminders">
            <ul className="mb-3 space-y-1 text-sm">
              {t.reminders.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2">
                  <span className="min-w-0">
                    {formatDateTime(r.remindAt)}{r.note && <span className="text-muted"> · {r.note}</span>}
                    <span className="block text-xs text-muted">{r.recipientEmployeeId ? (r.recipientEmployeeId === ctx.employee?.id ? "Only you" : "One person") : "Everyone on this task"}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <StatusBadge status={r.status === "SENT" ? "COMPLETED" : r.status === "CANCELLED" ? "CANCELLED" : "PLANNED"} label={humanize(r.status)} />
                    {r.status === "SCHEDULED" && <ActionButton variant="ghost" confirm="Remove this reminder?" action={cancelReminderAction.bind(null, t.id, r.id)}>Remove</ActionButton>}
                  </span>
                </li>
              ))}
              {t.reminders.length === 0 && <li className="text-muted">No reminders.</li>}
            </ul>
            <ReminderForm action={addReminderAction.bind(null, t.id)} now={dateTimeLocalInTz(new Date(), ctx.organization.timezone)} />
          </Card>
        </div>
      </div>
    </>
  );
}
