import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { prisma } from "@/lib/db";
import { formatDate, todayDateOnly } from "@/lib/dates";
import { complianceStatus, COMPLIANCE_STATUS_LABELS } from "@/lib/domain/compliance";
import { automaticWithoutDate, describeSchedule, planOccurrences, plusDays, startDateLabel } from "@/lib/domain/compliance-schedule";
import { stageProgress } from "@/lib/domain/compliance-workflows";
import { extensionMap, holidaySet, loadRules, stateCodeOf } from "@/lib/services/compliance-rules";
import { Badge, Card } from "@/components/ui";

const name = (p: { firstName: string; lastName: string | null } | null) => (p ? `${p.firstName} ${p.lastName ?? ""}`.trim() : null);

/**
 * The client's compliances (client overview): for each, the date its automatic tasks start from, the next
 * task and due date, the latest filing with its task and step, and who makes / checks / reviews it.
 */
export async function ClientCompliances({ clientId, organizationId, edit, gstRegistrations }: { clientId: string; organizationId: string; edit: boolean; gstRegistrations: { gstin: string }[] }) {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { timezone: true } });
  const today = todayDateOnly(org.timezone);
  const [links, rules, holidays, extensions, entries] = await Promise.all([
    prisma.clientCompliance.findMany({
      where: { clientId },
      include: {
        item: { select: { id: true, department: true, name: true, frequency: true, sortOrder: true } },
        maker: { select: { firstName: true, lastName: true } }, checker: { select: { firstName: true, lastName: true } }, reviewer: { select: { firstName: true, lastName: true } },
      },
      orderBy: { item: { sortOrder: "asc" } },
    }),
    loadRules(organizationId), holidaySet(organizationId), extensionMap(organizationId),
    prisma.complianceEntry.findMany({
      where: { clientId, complianceItemId: { not: null } },
      orderBy: { dueDate: "desc" },
      take: 400,
      select: { id: true, complianceItemId: true, periodLabel: true, dueDate: true, internalDueDate: true, actionTaken: true, filedOn: true, filingReference: true, reminderLeadDays: true, taskId: true, task: { select: { status: true, workflowCode: true, stageNo: true } } },
    }),
  ]);
  const latest = new Map<string, (typeof entries)[number]>();
  for (const e of entries) if (!latest.has(e.complianceItemId!)) latest.set(e.complianceItemId!, e);
  const follows = (itemId: string) => { const r = rules.get(itemId); return !!r?.schedule && r.autoTasks && automaticWithoutDate(r.schedule, r.isOptional); };
  const automatic = links.filter((l) => rules.get(l.complianceItemId)?.autoTasks && rules.get(l.complianceItemId)?.schedule && (l.startDate || follows(l.complianceItemId))).length;
  const state = stateCodeOf({ gstRegistrations });

  return (
    <Card
      title={`Compliances (${links.length})`}
      icon={<CalendarClock />}
      actions={<Link className="text-sm text-brand-700 hover:underline" href={`/app/compliances/due?client=${clientId}`}>Due dates</Link>}
    >
      {links.length === 0 ? <p className="text-sm text-muted">No compliances chosen yet.{edit && " Pick the departments under Details."}</p> : (
        <div className="space-y-4 text-sm">
          <p className="text-xs text-muted">
            {automatic} of {links.length} create their tasks automatically, each period.{edit && automatic < links.length && <> The others wait for a date: set it under <Link href={`/app/clients/${clientId}?tab=details`} className="text-brand-700 hover:underline">Details</Link>.</>}
          </p>
          {[...new Set(links.map((l) => l.item.department))].map((dept) => (
            <div key={dept}>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">{dept}</p>
              <ul className="mt-1 divide-y divide-line rounded-lg border border-line">
                {links.filter((l) => l.item.department === dept).map((l) => {
                  const rule = rules.get(l.complianceItemId);
                  const s = rule?.schedule ?? null;
                  const next = s ? planOccurrences({ schedule: s, startDate: l.startDate, leadDays: rule!.leadDays, internalDays: rule!.internalDays, holidays, stateCode: state, extensions: extensions.get(l.complianceItemId), automatic: follows(l.complianceItemId) }, today, plusDays(today, 800))[0] : undefined;
                  const e = latest.get(l.complianceItemId);
                  const st = e ? complianceStatus(e, today) : null;
                  const step = e?.task ? stageProgress(e.task.workflowCode, e.task.stageNo) : null;
                  const team = [name(l.maker) && `maker ${name(l.maker)}`, name(l.checker) && `checker ${name(l.checker)}`, name(l.reviewer) && `reviewer ${name(l.reviewer)}`].filter(Boolean).join(" · ");
                  return (
                    <li key={l.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">{l.item.name}</p>
                        <p className="text-xs text-muted">
                          {s ? describeSchedule(s) : "No fixed due date"}
                          {s && (l.startDate ? <> · {startDateLabel(s)} <strong className="text-ink">{formatDate(l.startDate)}</strong></> : follows(l.complianceItemId) ? <> · <span className="text-ok">automatic</span></> : <> · <span className="text-warn">{rule!.autoTasks ? "waits for a date" : "automatic tasks off"}</span></>)}
                          {team && <> · {team}</>}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
                        {next && <span className="text-muted">Next: {next.label} · {next.scheduled ? `task ${formatDate(next.taskDate)} · ` : ""}due <strong className="text-ink">{formatDate(next.due)}</strong></span>}
                        {e && st && (
                          <span className="flex items-center gap-1.5">
                            <span className="text-muted">{e.periodLabel ?? formatDate(e.dueDate)}:</span>
                            <Badge tone={st === "COMPLETED" ? "ok" : st === "OVERDUE" ? "danger" : st === "DUE_THIS_WEEK" ? "warn" : "info"}>{st === "COMPLETED" && !e.actionTaken ? "Filed, task still open" : COMPLIANCE_STATUS_LABELS[st]}</Badge>
                            {step && st !== "COMPLETED" && <span className="text-muted">{step.stageNo ? `step ${step.stageNo}/${step.total}` : "not started"}</span>}
                            {e.taskId && <Link href={`/app/tasks/${e.taskId}`} className="font-medium text-brand-700 hover:underline">Task</Link>}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
