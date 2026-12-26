"use client";

import { byRank } from "@/lib/domain/task-order";
import { useMemo, useState } from "react";
import { ArrowDownUp, Plus, Trash2 } from "lucide-react";
import { ActionForm, inputCls, SubmitButton, type FormState } from "@/components/form";
import { SuggestInput } from "@/components/suggest-input";
import { Badge } from "@/components/ui";
import { PBadge } from "../tasks/p-badge";
import { ALL_CLIENTS_NAME, matchClient, notAClient, OFFICE_NAME } from "@/lib/domain/client-names";
import { AutoLines } from "./plan-auto-lines";
import { ReasonPicker } from "./reason-picker";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
export type PlanStatus = "DONE" | "PENDING" | "CARRIED_FORWARD";
type Status = PlanStatus;
export type Keyed<T> = T & { _k: string };

export type EditorLine = {
  id?: string;
  clientId?: string | null;
  clientName?: string | null;
  task: string;
  expectedBy?: string | null;
  /** URGENT, HIGH, MEDIUM or LOW (tracker S.No. 129). */
  priority?: string | null;
  origin: "PLANNED" | "CARRIED" | "NEW";
  carriedFromId?: string | null;
  status?: Status | null;
  reason?: string | null;
  /** What a line not done waits for: the client or our team (null = not said). */
  pendingWith?: "CLIENT" | "TEAM" | null;
  /** Shown only: where an old-work line came from. */
  note?: string | null;
  /** A task or bill that joined the plan by itself: shown grouped, not edited here. */
  auto?: boolean;
  /** Shown only: P1, P2 … in the order of work. */
  rank?: number;
};

const PRIORITY: { value: string; label: string; cls: string }[] = [
  { value: "URGENT", label: "Urgent", cls: "border-danger/40 bg-danger-bg text-danger" },
  { value: "HIGH", label: "High", cls: "border-marigold bg-warn-bg text-warn" },
  { value: "MEDIUM", label: "Medium", cls: "border-line bg-surface text-ink" },
  { value: "LOW", label: "Low", cls: "border-line bg-paper text-muted" },
];
const RANK: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

const STATUS: { value: Status; label: string }[] = [
  { value: "DONE", label: "Done" },
  { value: "PENDING", label: "Pending" },
  { value: "CARRIED_FORWARD", label: "Carried forward" },
];

let seq = 0;
const key = () => `k${++seq}`;

/**
 * Morning plan (client, task, expected completion), the EOD report (each line Done / Pending /
 * Carried Forward, a reason for unfinished ones, and new work), and the Team Lead's edit.
 * Lines are posted as JSON in one hidden field.
 */
export function PlanEditor({ action, mode, lines: initial, clients, today, submitLabel, draftLabel, extraButtons, note }: {
  action: Act;
  mode: "plan" | "eod" | "lead";
  lines: EditorLine[];
  clients: { value: string; label: string }[];
  today: string;
  submitLabel: string;
  draftLabel?: string;
  extraButtons?: { intent: string; label: string; variant?: "secondary" | "ghost" }[];
  note?: string | null;
}) {
  const [lines, setLines] = useState(() => byRank(initial, (l) => l.rank).map((l) => ({ ...l, _k: key() })));
  // When the saved lines change on the server (the plan was sent, the Team Lead edited it), show them.
  // A new priority number alone does not touch what is being typed.
  const signature = JSON.stringify(initial.map(({ rank: _rank, ...l }) => l));
  const rankOf = new Map(initial.map((l) => [l.id, l.rank]));
  const [seen, setSeen] = useState(signature);
  if (signature !== seen) {
    setSeen(signature);
    setLines(byRank(initial, (l) => l.rank).map((l) => ({ ...l, _k: key() })));
  }
  const clientChoices = useMemo(() => [...clients.map((c) => ({ id: c.value, label: c.label })), { id: "office", label: OFFICE_NAME }, { id: "all", label: ALL_CLIENTS_NAME }], [clients]);
  const known = useMemo(() => clients.map((c) => ({ id: c.value, tradeName: c.label })), [clients]);
  // A name that is not in the list is said at once; a line saved earlier under such a name may stay as it is.
  const unknownClient = (l: EditorLine) => !!l.clientName?.trim() && !l.clientId && !notAClient(l.clientName) && !matchClient(known, l.clientName);
  const eod = mode === "eod";
  const update = (k: string, patch: Partial<EditorLine>) => setLines((ls) => ls.map((l) => (l._k === k ? { ...l, ...patch } : l)));
  const updateMany = (keys: string[], patch: Partial<EditorLine>) => setLines((ls) => ls.map((l) => (keys.includes(l._k) ? { ...l, ...patch } : l)));
  const autoLines = lines.filter((l) => l.auto);
  const typed = lines.filter((l) => !l.auto);
  const add = () => setLines((ls) => [...ls, { _k: key(), task: "", origin: eod ? "NEW" : "PLANNED", clientName: "", expectedBy: today, priority: "MEDIUM", status: eod ? "DONE" : null }]);
  // Urgent first, then High, Medium, Low; then the nearest expected date (also done on save).
  const sortLines = () => setLines((ls) => ls.map((l, i) => ({ l, i })).sort((a, b) => (RANK[a.l.priority ?? "MEDIUM"] ?? 2) - (RANK[b.l.priority ?? "MEDIUM"] ?? 2) || (a.l.expectedBy || "9999").localeCompare(b.l.expectedBy || "9999") || a.i - b.i).map((x) => x.l));
  const payload = JSON.stringify(
    lines.filter((l) => l.task.trim()).map(({ _k: _key, note: _note, auto: _auto, rank: _r, ...l }) => {
      const id = notAClient(l.clientName) ? null : matchClient(known, l.clientName)?.id ?? l.clientId;
      return { ...l, clientId: id ?? null, clientName: l.clientName?.trim() || null, expectedBy: l.expectedBy || null, priority: l.priority || null };
    }),
  );

  return (
    <ActionForm action={action}>
      <input type="hidden" name="items" value={payload} />
      <AutoLines lines={autoLines.map((l) => ({ ...l, rank: rankOf.get(l.id) }))} eod={eod} update={updateMany} />
      {typed.length === 0 && autoLines.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-center text-sm text-muted">{eod ? "No lines yet. Add the work you did today." : "No tasks yet. Add what you will work on today."}</p>}
      <ol className="space-y-3">
        {typed.map((l, i) => (
          <li key={l._k} className="rounded-lg border border-line bg-surface p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
              {l.id && rankOf.get(l.id) ? <PBadge n={rankOf.get(l.id)} /> : <span className="font-mono text-muted" title="Gets its priority number when the plan is saved">{i + 1}.</span>}
              {l.origin === "CARRIED" && <Badge tone="info">Old work</Badge>}
              {l.origin === "NEW" && <Badge tone="brand">New work</Badge>}
              {l.note && <span className="text-muted">{l.note}</span>}
              {/* The EOD report answers for every line of the plan: only work added here can be taken out again. */}
              {(!eod || (l.origin === "NEW" && !l.carriedFromId)) && <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x._k !== l._k))} className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-subtle hover:text-danger" aria-label={`Remove line ${i + 1}`}>
                <Trash2 className="size-3.5" aria-hidden /> Remove
              </button>}
            </div>
            <div className="grid gap-2 sm:grid-cols-[1fr_2fr_10rem_8rem]">
              <label className="text-xs font-medium">Client
                <SuggestInput ariaLabel="Client" options={clientChoices} openOnFocus value={l.clientName ?? ""} onChange={(v) => update(l._k, { clientName: v, clientId: null })} placeholder="Choose from the list" className="mt-1" />
                {unknownClient(l) && <span className="mt-1 block font-normal text-warn">Not in your client list: choose one from it, or Office / Other.</span>}
              </label>
              <label className="text-xs font-medium">Task
                <input value={l.task} onChange={(e) => update(l._k, { task: e.target.value })} placeholder="What will be done" className={`${inputCls} mt-1`} required />
              </label>
              <label className="text-xs font-medium">Expected completion
                <input type="date" value={l.expectedBy ?? ""} onChange={(e) => update(l._k, { expectedBy: e.target.value })} className={`${inputCls} mt-1`} />
              </label>
              <label className="text-xs font-medium">Priority
                <select value={l.priority ?? "MEDIUM"} onChange={(e) => update(l._k, { priority: e.target.value })} className={`${inputCls} mt-1 ${PRIORITY.find((p) => p.value === (l.priority ?? "MEDIUM"))?.cls ?? ""}`}>
                  {PRIORITY.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                </select>
              </label>
            </div>
            {eod && (
              <div className="mt-3 grid gap-2 sm:grid-cols-[auto_1fr] sm:items-end">
                <fieldset>
                  <legend className="mb-1 text-xs font-medium">Status</legend>
                  <div className="flex flex-wrap gap-1.5">
                    {STATUS.map((s) => (
                      <label key={s.value} className={`cursor-pointer rounded-md border px-2.5 py-1.5 text-xs transition-colors ${l.status === s.value ? (s.value === "DONE" ? "border-ok bg-ok-bg font-medium text-ok" : "border-marigold bg-warn-bg font-medium text-warn") : "border-line hover:border-ink/30"}`}>
                        <input type="radio" className="sr-only" name={`st-${l._k}`} checked={l.status === s.value} onChange={() => update(l._k, { status: s.value })} />
                        {s.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                {l.status && l.status !== "DONE" && (
                  <div className="flex flex-wrap items-end gap-2">
                  <ReasonPicker value={l.reason} onChange={(v) => update(l._k, { reason: v })} label={`Reason, line ${i + 1}`} />
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={add} className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-ink/30 px-3 py-2 text-sm font-medium hover:bg-paper">
          <Plus className="size-4" aria-hidden /> {eod ? "Add work not in the plan" : "Add a task"}
        </button>
        {lines.length > 1 && (
          <button type="button" onClick={sortLines} className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-paper" title="Urgent first, then High, Medium, Low; then the nearest expected date">
            <ArrowDownUp className="size-4" aria-hidden /> Sort by priority
          </button>
        )}
      </div>
      {eod && (
        <label className="block text-sm font-medium">Note for your Team Lead (optional)
          <textarea name="eodNote" defaultValue={note ?? ""} rows={2} className={`${inputCls} mt-1`} />
        </label>
      )}
      <div className="flex flex-wrap gap-2 border-t border-line pt-3">
        <SubmitButton name="intent" value={mode === "lead" ? "edit_approve" : "submit"}>{submitLabel}</SubmitButton>
        {draftLabel && <SubmitButton name="intent" value="save" variant="secondary">{draftLabel}</SubmitButton>}
        {extraButtons?.map((b) => <SubmitButton key={b.intent} name="intent" value={b.intent} variant={b.variant ?? "secondary"}>{b.label}</SubmitButton>)}
      </div>
    </ActionForm>
  );
}
