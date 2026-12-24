import Link from "next/link";
import { ClipboardCheck, Clock4, ListChecks, TriangleAlert } from "lucide-react";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { addDays, dateOnly, formatDate, formatTime, isoDateInTz, minutesToHhmm, toIsoDate } from "@/lib/dates";
import { sortByPriority } from "@/lib/domain/daily-plan";
import { lineState, REVIEW_LABEL, type LineState, type ReviewOutcome } from "@/lib/domain/midday-review";
import { byRank } from "@/lib/domain/task-order";
import { middayOpensAt, middayRows, type MiddayRow } from "@/lib/services/midday-review";
import { reporteeIds } from "@/lib/services/office-rules";
import { rankOfLine, taskRanks } from "@/lib/services/task-order";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, EmptyState, Notice, Stat } from "@/components/ui";
import { PBadge } from "../tasks/p-badge";
import { MiddayForm } from "./midday-forms";
import { allOnTrackAction, saveMiddayAction } from "./plan-actions";

type SP = Record<string, string | string[] | undefined>;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
const STATES: { key: LineState; label: string; tone: "ok" | "info" | "warn" | "neutral" }[] = [
  { key: "done", label: "Done", tone: "ok" },
  { key: "working", label: "Being worked on", tone: "info" },
  { key: "waiting", label: "Waiting", tone: "warn" },
  { key: "open", label: "Not started", tone: "neutral" },
];

type Item = NonNullable<MiddayRow["person"]["plan"]>["items"][number];
const stateOf = (i: Item) => lineState({ status: i.status, startedAt: i.startedAt, workedMinutes: i.workedMinutes, taskStatus: i.linkedTask?.status ?? null });

/**
 * Timesheet → Post-lunch review (client, 21 Dec 2026): after lunch the Team Lead sees what each person at work was
 * given and did in the first half of the day, and says "on track" or what needs attention.
 */
export async function MiddayTab({ ctx, sp }: { ctx: AppContext; sp: SP }) {
  const tz = ctx.organization.timezone;
  const today = isoDateInTz(new Date(), tz);
  const iso = typeof sp.date === "string" && ISO.test(sp.date) && sp.date <= today ? sp.date : today;
  const admin = can(ctx, "org.manage");
  const mine = (await reporteeIds(ctx)).length > 0;
  const onlyMine = mine && (!admin || sp.scope !== "all");
  const [rows, opens] = await Promise.all([middayRows(ctx, iso, onlyMine, true), middayOpensAt(ctx.organization.id, tz, iso)]);
  const ranks = await taskRanks(ctx.organization.id, rows.map((r) => r.person.employee.id));
  const open = iso === today && new Date() >= opens;
  const waiting = rows.filter((r) => !r.review && r.person.worked);
  // Those still to be reviewed first; then the ones needing attention.
  const order = (r: MiddayRow) => (!r.review ? 0 : r.review.outcome === "ATTENTION" ? 1 : 2);
  const sorted = [...rows].sort((a, b) => order(a) - order(b));
  const base = `/app/timesheet?tab=midday${onlyMine ? "" : "&scope=all"}`;
  const href = (d: string) => `${base}&date=${d}`;
  const sum = (k: "done" | "working" | "open") => rows.reduce((s, r) => s + r.half[k], 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Link href={href(toIsoDate(addDays(dateOnly(iso), -1)))} className="rounded border border-line px-2 py-1 hover:bg-subtle">← Previous day</Link>
        <strong>{formatDate(dateOnly(iso))}{iso === today && " · today"}</strong>
        {iso < today && <Link href={href(toIsoDate(addDays(dateOnly(iso), 1)))} className="rounded border border-line px-2 py-1 hover:bg-subtle">Next day →</Link>}
        {admin && mine && (
          <span className="ml-auto flex gap-1 rounded-lg border border-line p-0.5 text-xs">
            <Link href={`/app/timesheet?tab=midday&date=${iso}`} className={`rounded-md px-2 py-1 ${onlyMine ? "bg-ink text-paper" : "hover:bg-subtle"}`}>My team</Link>
            <Link href={`/app/timesheet?tab=midday&scope=all&date=${iso}`} className={`rounded-md px-2 py-1 ${!onlyMine ? "bg-ink text-paper" : "hover:bg-subtle"}`}>Everyone</Link>
          </span>
        )}
      </div>

      {iso === today && !open && <Notice tone="info">The review opens at {formatTime(opens, tz)}, when lunch ends. You are notified then. The list below already shows how the morning is going.</Notice>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Still to review" value={open ? waiting.length : iso < today ? waiting.length : "—"} hint={iso < today ? "Not reviewed that day" : `of ${rows.length} at work`} icon={<ClipboardCheck />} tone={open && waiting.length ? "warn" : "ok"} />
        <Stat label="Done so far" value={sum("done")} hint="Tasks and plan lines" icon={<ListChecks />} tone="ok" />
        <Stat label="Being worked on" value={sum("working")} icon={<Clock4 />} tone="info" />
        <Stat label="Not started" value={sum("open")} icon={<TriangleAlert />} tone={sum("open") ? "warn" : "neutral"} />
      </div>

      {rows.length === 0 ? (
        <EmptyState kind="people" title={iso === today ? "Nobody at work yet" : "Nobody was at work"}>{mine || admin ? "People of your team who are marked in appear here with their work of the day." : "The people who report to you appear here."}</EmptyState>
      ) : (
        <>
          {open && waiting.length > 1 && (
            <div className="flex flex-wrap items-center gap-3">
              <ActionButton action={allOnTrackAction.bind(null, onlyMine)} confirm={`Mark all ${waiting.length} people still to review as on track?`}>Mark all {waiting.length} on track</ActionButton>
              <span className="text-sm text-muted">Or check each person below.</span>
            </div>
          )}
          <div className="grid items-start gap-4 xl:grid-cols-2">
            {sorted.map((r) => <PersonCard key={r.person.employee.id} r={r} />)}
          </div>
        </>
      )}
    </div>
  );

  function PersonCard({ r }: { r: MiddayRow }) {
    const e = r.person.employee;
    const items = byRank(sortByPriority(r.person.plan?.items ?? []), (i) => rankOfLine(ranks, e.id, i));
    const all = r.half.done + r.half.working + r.half.waiting + r.half.open;
    return (
      <Card title={nameOf(e)} actions={r.review ? <Badge tone={r.review.outcome === "ATTENTION" ? "warn" : "ok"}>{REVIEW_LABEL[r.review.outcome as ReviewOutcome]}</Badge> : open ? <Badge tone="info">To review</Badge> : null}>
        <p className="text-sm">
          <strong>{r.half.done} of {all}</strong> done{r.half.minutes > 0 && <> · {minutesToHhmm(r.half.minutes)} on the timer</>}
          {!r.person.plan?.planSubmittedAt && <> · <span className="text-warn">morning plan not sent</span></>}
          {r.escalated > 0 && <> · <Link href="/app/notifications?tab=requests" className="font-medium text-warn hover:underline">{r.escalated} task{r.escalated === 1 ? "" : "s"} escalated</Link></>}
        </p>
        {r.person.plan?.progressAt ? <p className="mt-1 text-sm text-muted">Own update at {formatTime(r.person.plan.progressAt, tz)}{r.person.plan.progressNote && <>: <span className="text-ink">{r.person.plan.progressNote}</span></>}</p> : null}
        {all === 0 ? <p className="mt-2 text-sm text-muted">No work is listed for the day.</p> : (
          <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-subtle" aria-hidden>
            <span className="bg-ok" style={{ width: `${(r.half.done / all) * 100}%` }} /><span className="bg-info" style={{ width: `${(r.half.working / all) * 100}%` }} /><span className="bg-warn" style={{ width: `${(r.half.waiting / all) * 100}%` }} />
          </div>
        )}
        <div className="mt-3 space-y-3">
          {STATES.map((s) => {
            const lines = grouped(items.filter((i) => stateOf(i) === s.key));
            if (!lines.length) return null;
            const count = lines.reduce((n, l) => n + l.items.length, 0);
            return (
              <details key={s.key} open={count <= 6 || s.key === "working"}>
                <summary className="cursor-pointer text-sm"><Badge tone={s.tone}>{s.label} · {count}</Badge></summary>
                <ul className="mt-1.5 space-y-1 pl-1 text-sm">
                  {lines.slice(0, 15).map((l) => (
                    <li key={l.key} className="flex flex-wrap items-baseline gap-x-1.5">
                      <PBadge n={rankOfLine(ranks, e.id, l.items[0])} who={e.firstName} />
                      {l.items.length > 1 ? <span>{l.items[0].task} <span className="text-xs text-muted">· {l.items.length} clients</span></span> : (
                        <span>{l.items[0].taskId ? <Link href={`/app/tasks/${l.items[0].taskId}`} className="hover:underline">{l.items[0].task}</Link> : l.items[0].task} <span className="text-xs text-muted">· {l.items[0].clientName ?? "Internal"}{l.items[0].workedMinutes > 0 && ` · ${minutesToHhmm(l.items[0].workedMinutes)}`}{l.items[0].reason && ` · ${l.items[0].reason}`}</span></span>
                      )}
                    </li>
                  ))}
                  {lines.length > 15 && <li className="text-xs text-muted">and {lines.length - 15} more</li>}
                </ul>
              </details>
            );
          })}
        </div>
        {r.review && (
          <p className="mt-3 rounded-md bg-subtle px-3 py-2 text-sm">
            {r.review.remark && <>{r.review.remark}<br /></>}
            <span className="text-xs text-muted">Reviewed by {r.review.by ?? "—"} at {formatTime(r.review.reviewedAt, tz)}, with {r.review.doneCount} done, {r.review.workingCount} being worked on and {r.review.notStarted} left.</span>
          </p>
        )}
        {open && r.person.worked && !ctx.viewOnly && (
          <div className="mt-4 space-y-2 border-t border-line pt-3">
            {r.review ? <details><summary className="cursor-pointer text-sm text-brand-700">Change the review</summary><div className="pt-3"><MiddayForm action={saveMiddayAction.bind(null, e.id)} name={e.firstName} again /></div></details> : <MiddayForm action={saveMiddayAction.bind(null, e.id)} name={e.firstName} again={false} />}
            {can(ctx, "tasks.use") && (
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium text-brand-700">
                <Link href={`/app/tasks?scope=order&person=${e.id}`} className="hover:underline">Change order of work</Link>
                {can(ctx, "tasks.create") && <Link href={`/app/tasks/new?person=${e.id}`} className="hover:underline">Give a task</Link>}
              </p>
            )}
          </div>
        )}
      </Card>
    );
  }
}

/** The same return for many clients is one line ("GSTR-1 · 40 clients"). */
function grouped(items: Item[]) {
  const by = new Map<string, Item[]>();
  for (const i of items) {
    const k = i.linkedTask?.complianceEntry ? `c|${i.task}` : i.id;
    by.set(k, [...(by.get(k) ?? []), i]);
  }
  return [...by].map(([key, list]) => ({ key, items: list }));
}
