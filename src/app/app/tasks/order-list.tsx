import Link from "next/link";
import { ArrowDown, ArrowUp, ChevronsUp } from "lucide-react";
import { ActionButton } from "@/components/action-button";
import { Badge, StatusBadge } from "@/components/ui";
import { formatDateTime } from "@/lib/dates";
import { isTaskOverdue } from "@/lib/domain/derived";
import type { OrderedTask } from "@/lib/services/task-order";
import { moveTaskAction } from "./actions";
import { PBadge } from "./p-badge";
import { PlaceInput } from "./place-input";

const SHOWN = 20;

/** One person's work in order, P1 … Pn: type a number or use the arrows. Used in Order of work and in the plan a lead opens. */
export function OrderList({ list, employeeId, tz, escalated, readOnly }: { list: OrderedTask[]; employeeId: string; tz: string; escalated: Set<string>; readOnly: boolean }) {
  const row = (t: OrderedTask, i: number) => (
    <li key={`${t.taskId}|${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 text-sm">
      {readOnly ? <PBadge n={i + 1} /> : <PlaceInput employeeId={employeeId} taskKey={t.taskId} title={t.title} place={i + 1} max={list.length} />}
      <span className="min-w-0 flex-1 basis-48">
        {t.href ? <Link href={t.href} className="font-medium text-brand-700 hover:underline">{t.title}</Link> : <span className="font-medium">{t.title}</span>}
        <span className="block text-xs text-muted">{[t.client ?? "Internal", t.dueAt && `due ${formatDateTime(t.dueAt, tz)}`, t.itemId && !t.compliance ? "in today's plan" : null].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="flex flex-wrap gap-1">{t.compliance && <Badge tone="info">Compliance</Badge>}{t.isAsap && <Badge tone="danger">Urgent</Badge>}{!t.itemId && isTaskOverdue(t) && <StatusBadge status="OVERDUE" />}{escalated.has(t.taskId) && <Badge tone="warn">Escalated</Badge>}{t.status !== "ASSIGNED" && <StatusBadge status={t.status} />}</span>
      {!readOnly && (
        <span className="flex gap-1">
          {i > 1 && <ActionButton variant="ghost" action={moveTaskAction.bind(null, employeeId, t.taskId, 1)}><ChevronsUp className="size-4" aria-hidden /><span className="sr-only">Do {t.title} first</span></ActionButton>}
          {i > 0 && <ActionButton variant="ghost" action={moveTaskAction.bind(null, employeeId, t.taskId, i)}><ArrowUp className="size-4" aria-hidden /><span className="sr-only">Move {t.title} up</span></ActionButton>}
          {i < list.length - 1 && <ActionButton variant="ghost" action={moveTaskAction.bind(null, employeeId, t.taskId, i + 2)}><ArrowDown className="size-4" aria-hidden /><span className="sr-only">Move {t.title} down</span></ActionButton>}
        </span>
      )}
    </li>
  );
  return (
    <>
      <ol className="divide-y divide-line">{list.slice(0, SHOWN).map(row)}</ol>
      {list.length > SHOWN && (
        <details className="border-t border-line">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-brand-700">Show P{SHOWN + 1} to P{list.length}</summary>
          <ol className="divide-y divide-line border-t border-line">{list.slice(SHOWN).map((t, i) => row(t, i + SHOWN))}</ol>
        </details>
      )}
    </>
  );
}
