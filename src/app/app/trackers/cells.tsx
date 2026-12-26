"use client";

import { useState, useTransition } from "react";
import { buttonClass } from "@/components/ui";
import clsx from "clsx";
import { toast } from "@/components/toaster";
import { useViewOnly } from "@/components/view-only";
import { ActionButton } from "@/components/action-button";
import { FilingPopover } from "@/components/filing-popover";
import type { MissingPick } from "@/lib/services/compliance-autotasks";
import { createMissingTasksAction, saveReferenceAction, setApplicableAction, tickStepAction } from "./actions";

/**
 * One cell of the client × step matrix. On an open task the steps can be ticked right here: a click on a step
 * not yet done marks it (and the ones before it) done; a click on the last step done un-ticks it. The filing
 * step asks for the ARN / Ack. / Token / SRN: without it a return is not filed (client, 26 Dec 2026).
 */
export function StepCell({ taskId, n, name, state, label, cls, mark, last, tickable, needs, filedAt }: { taskId: string | null; n: number; name: string; state: string; label: string; cls: string; mark: string; last: boolean; tickable: boolean; needs?: string | null; filedAt?: number | null }) {
  const [pending, start] = useTransition();
  const [asking, setAsking] = useState(false);
  const done = state === "done" || state === "na";
  const viewOnly = useViewOnly();
  if (!taskId || !tickable || viewOnly) return <span title={`${n}. ${name}: ${label}`} className={clsx("mx-auto grid size-6 place-items-center rounded text-xs font-semibold", cls)}>{mark}</span>;
  const target = done ? (last ? n - 1 : null) : n;
  const save = async (to: number, filing?: { reference: string; filedOn: string }) => {
    const r = await tickStepAction(taskId, to, filing);
    toast(r.message ?? (r.ok === false ? "That didn't work." : "Step updated."), r.ok === false ? "error" : "success");
    return r.ok !== false;
  };
  const asks = !done && !!needs && !!filedAt && n >= filedAt;
  return (
    <span className="relative inline-block">
    <button
      type="button"
      disabled={pending || target === null}
      aria-label={done ? `Step ${n} ${name}: done${last ? " (click to un-tick)" : ""}` : `Mark step ${n} done: ${name}`}
      title={done ? `${n}. ${name}: done${last ? " — click to un-tick" : ""}` : `Click to mark done: ${n}. ${name}`}
      className={clsx("mx-auto grid size-6 place-items-center rounded text-xs font-semibold outline-offset-1", cls, target !== null && "cursor-pointer ring-brand-500 hover:ring-2", pending && "animate-pulse")}
      onClick={() => {
        if (target === null) return;
        if (asks) { setAsking((x) => !x); return; }
        if (!window.confirm(done ? `Un-tick step ${n} (${name})?` : `Mark step ${n} (${name})${n > 1 ? " and the steps before it" : ""} done?`)) return;
        start(async () => { await save(target); });
      }}
    >
      {mark}
    </button>
    {asking && <span className="absolute right-0 top-7 z-30"><FilingPopover label={needs!} what={`Step ${n}: ${name}`} onSave={(v) => save(n, v)} onClose={() => setAsking(false)} /></span>}
    </span>
  );
}

/** Filed on / ARN of a return, typed in the row (Enter saves), also after its task is closed (client video, 24 Dec 2026). */
export function FiledCell({ taskId, client, filedOn, filedText, evidence, today, refLabel = "ARN" }: { taskId: string | null; client: string; filedOn: string | null; filedText: string; evidence: string | null; today: string; refLabel?: string }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const viewOnly = useViewOnly();
  const field = "h-8 rounded-md border border-line bg-surface px-2 text-xs";
  if (open && taskId) {
    return (
      <form className="flex w-44 flex-col gap-1" onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(async () => {
          const r = await saveReferenceAction(taskId, { reference: String(fd.get("reference") ?? ""), filedOn: String(fd.get("filedOn") ?? "") || null });
          toast(r.message ?? (r.ok === false ? "That didn't work." : "Saved."), r.ok === false ? "error" : "success");
          if (r.ok !== false) setOpen(false);
        });
      }}>
        <input name="reference" defaultValue={evidence ?? ""} maxLength={100} autoFocus placeholder={refLabel} aria-label={`${refLabel} of ${client}`} className={field} />
        <input name="filedOn" type="date" defaultValue={filedOn ?? ""} max={today} aria-label={`Filed on, ${client}`} className={field} />
        <span className="flex gap-1">
          <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>{pending ? "Saving…" : "Save"}</button>
          <button type="button" disabled={pending} onClick={() => setOpen(false)} className={buttonClass("secondary", "sm")}>Cancel</button>
        </span>
      </form>
    );
  }
  return (
    <>
      {filedText}
      {evidence && <div className="max-w-40 truncate text-muted" title={evidence}>{evidence}</div>}
      {taskId && !viewOnly && <button type="button" onClick={() => setOpen(true)} aria-label={`${evidence ? "Change" : "Add"} ${refLabel} of ${client}`} className="block text-brand-700 hover:underline">{evidence ? "Change" : `Add ${refLabel}`}</button>}
    </>
  );
}

export function CreateMissing({ picks, label, confirm }: { picks: MissingPick[]; label: string; confirm?: string }) {
  return <ActionButton action={() => createMissingTasksAction(picks)} confirm={confirm}>{label}</ActionButton>;
}

/** "Not applicable" on a row with no task yet: the return is taken off that client. */
export function NotApplicable({ itemId, clientId }: { itemId: string; clientId: string }) {
  return <ActionButton variant="ghost" action={() => setApplicableAction({ itemId, clientIds: [clientId], yes: false })} confirm="Not applicable to this client? It is taken off the client's compliances (its open tasks are closed, with the reason).">Not applicable</ActionButton>;
}

type ApplyRow = { id: string; name: string; pan: string | null; gstin: string | null; inDept: boolean; yes: boolean; date: string | null };

/**
 * Applicable to which clients (client video, 18 Dec 2026): every client with Yes / No for the chosen return;
 * tick clients and press Yes or No, or use the row's own button.
 */
export function ApplicabilityList({ itemId, rows, needsDate, dateLabel, canEdit: mayEdit }: { itemId: string; rows: ApplyRow[]; needsDate: boolean; dateLabel: string; canEdit: boolean }) {
  const canEdit = !useViewOnly() && mayEdit;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [date, setDate] = useState("");
  const [pending, start] = useTransition();
  const run = (ids: string[], yes: boolean) => {
    if (!ids.length) { toast("Tick the clients first.", "error"); return; }
    if (!window.confirm(`${yes ? "Applicable" : "Not applicable"} for ${ids.length} client${ids.length === 1 ? "" : "s"}?${yes ? "" : " Their open tasks of it are closed."}`)) return;
    start(async () => {
      const r = await setApplicableAction({ itemId, clientIds: ids, yes, date: yes && date ? date : null });
      toast(r.message ?? (r.ok === false ? "That didn't work." : "Saved."), r.ok === false ? "error" : "success");
      if (r.ok !== false) setPicked(new Set());
    });
  };
  const all = picked.size === rows.length && rows.length > 0;
  return (
    <div className="space-y-3">
      {canEdit && (
        <div className="sticky top-14 z-10 flex flex-wrap items-end gap-2 rounded-md border border-line bg-surface p-2 text-sm">
          <span className="self-center text-muted">{picked.size} ticked</span>
          {needsDate && (
            <label className="text-xs text-muted">{dateLabel} (for Yes)
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="block h-9 rounded-md border border-line bg-surface px-2 text-sm" />
            </label>
          )}
          <button type="button" disabled={pending} onClick={() => run([...picked], true)} className={buttonClass("primary", "sm")}>Yes — applicable</button>
          <button type="button" disabled={pending} onClick={() => run([...picked], false)} className={buttonClass("secondary", "sm")}>No — not applicable</button>
          {pending && <span className="self-center text-xs text-muted">Saving…</span>}
        </div>
      )}
      <div className="overflow-x-auto rounded-md border border-line">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-subtle text-left text-xs text-muted">
            <tr>
              {canEdit && <th className="w-10 px-2 py-2"><input type="checkbox" aria-label="Tick all" checked={all} onChange={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.id)))} /></th>}
              <th className="px-2 py-2">Client</th><th className="px-2 py-2">GSTIN / PAN</th><th className="px-2 py-2">Applicable</th>{needsDate && <th className="px-2 py-2">{dateLabel}</th>}{canEdit && <th className="px-2 py-2" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id} className={picked.has(r.id) ? "bg-brand-50" : undefined}>
                {canEdit && <td className="px-2 py-1.5"><input type="checkbox" aria-label={`Tick ${r.name}`} checked={picked.has(r.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} /></td>}
                <td className="px-2 py-1.5"><a href={`/app/clients/${r.id}`} className="font-medium text-ink hover:underline">{r.name}</a></td>
                <td className="px-2 py-1.5 text-xs text-muted">{r.gstin ?? r.pan ?? "—"}</td>
                <td className="px-2 py-1.5">{r.yes ? <span className="rounded bg-ok-bg px-1.5 py-0.5 text-xs font-medium text-ok">Yes</span> : <span className="rounded bg-subtle px-1.5 py-0.5 text-xs font-medium text-muted">No</span>}</td>
                {needsDate && <td className="px-2 py-1.5 text-xs">{r.date ?? (r.yes ? <span className="text-warn">date not entered</span> : "—")}</td>}
                {canEdit && (
                  <td className="px-2 py-1.5 text-right">
                    <button type="button" disabled={pending} onClick={() => run([r.id], !r.yes)} className="text-xs font-medium text-brand-700 hover:underline">{r.yes ? "Mark No" : "Mark Yes"}</button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
