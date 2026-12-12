"use client";

import { ChevronDown } from "lucide-react";
import { inputCls } from "@/components/form";
import type { EditorLine, Keyed, PlanStatus } from "./plan-editor";

const STATUS: { value: PlanStatus; label: string }[] = [
  { value: "DONE", label: "Done" },
  { value: "PENDING", label: "Pending" },
  { value: "CARRIED_FORWARD", label: "Carried forward" },
];

/** Done / Pending / Carried forward. */
export function StatusPicker({ name, value, onChange, label }: { name: string; value: PlanStatus | null | undefined; onChange: (s: PlanStatus) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {STATUS.map((s) => (
        <label key={s.value} className={`cursor-pointer rounded-md border px-2.5 py-1.5 text-xs transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand-700 ${value === s.value ? (s.value === "DONE" ? "border-ok bg-ok-bg font-medium text-ok" : "border-marigold bg-warn-bg font-medium text-warn") : "border-line bg-surface hover:border-ink/30"}`}>
          <input type="radio" className="sr-only" name={name} checked={value === s.value} onChange={() => onChange(s.value)} />
          {s.label}
        </label>
      ))}
    </div>
  );
}

const day = (iso: string) => iso.split("-").reverse().join("-");
const REASON_HINT = "e.g. waiting for data from the client";

/**
 * Compliance tasks and bills that joined the plan by themselves. They are not typed in or removed here, so they
 * take one line per compliance ("Advance tax · 29 clients") instead of a card each; at the end of the day one
 * choice answers for the whole group, and any client can still be answered on its own.
 */
export function AutoLines({ lines, eod, update }: { lines: Keyed<EditorLine>[]; eod: boolean; update: (keys: string[], patch: Partial<EditorLine>) => void }) {
  if (!lines.length) return null;
  const groups = new Map<string, Keyed<EditorLine>[]>();
  for (const l of lines) groups.set(l.task, [...(groups.get(l.task) ?? []), l]);
  return (
    <section aria-label="Added automatically" className="overflow-hidden rounded-lg border border-line">
      <p className="border-b border-line bg-paper px-3 py-2 text-xs text-muted"><strong className="text-ink">Added automatically ({lines.length})</strong> · compliance tasks and bills given to you. {eod ? "Answer for the whole group, or open it for a single client." : "They are part of your plan; nothing to type."}</p>
      <ul className="divide-y divide-line">
        {[...groups].map(([task, rows]) => <AutoGroup key={task} task={task} rows={rows} eod={eod} update={update} />)}
      </ul>
    </section>
  );
}

function AutoGroup({ task, rows, eod, update }: { task: string; rows: Keyed<EditorLine>[]; eod: boolean; update: (keys: string[], patch: Partial<EditorLine>) => void }) {
  const keys = rows.map((r) => r._k);
  const status = rows.every((r) => r.status === rows[0].status) ? rows[0].status : null;
  const reason = rows.every((r) => r.reason === rows[0].reason) ? rows[0].reason ?? "" : "";
  const open = rows.filter((r) => !r.status).length;
  const due = [...new Set(rows.map((r) => r.expectedBy).filter(Boolean))].sort()[0];
  const one = rows.length === 1;
  return (
    <li className="p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-sm"><span className="font-medium">{task}</span>
          <span className="block text-xs text-muted">{one ? rows[0].clientName ?? "Office" : `${rows.length} clients`}{due && ` · due ${day(due)}`}{eod && !one && !status && <span className="text-warn"> · {open ? `${open} without an answer` : "different answers"}</span>}</span>
        </p>
        {eod && <StatusPicker name={`g-${rows[0]._k}`} value={status} label={`Status of ${task}`} onChange={(s) => update(keys, { status: s })} />}
      </div>
      {eod && status && status !== "DONE" && (
        <input value={reason} onChange={(e) => update(keys, { reason: e.target.value })} placeholder={`Reason it is not done, ${REASON_HINT}`} aria-label={`Reason for ${task}`} className={`${inputCls} mt-2`} required />
      )}
      {!one && (
        <details className="group mt-1.5">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-brand-700"><ChevronDown className="size-3 transition-transform group-open:rotate-180" aria-hidden /> Show the clients</summary>
          <ul className={eod ? "mt-2 divide-y divide-line rounded-md border border-line bg-paper" : "mt-2 columns-1 gap-6 text-xs sm:columns-2 lg:columns-3"}>
            {rows.map((r) => eod ? (
              <li key={r._k} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                <span className="min-w-0 flex-1 truncate">{r.clientName ?? "Office"}</span>
                {r.status && r.status !== "DONE" && status === null && <input value={r.reason ?? ""} onChange={(e) => update([r._k], { reason: e.target.value })} placeholder="Reason" aria-label={`Reason for ${r.clientName ?? task}`} className="h-8 w-full rounded-md border border-line bg-surface px-2 text-xs sm:w-56" required />}
                <StatusPicker name={`s-${r._k}`} value={r.status} label={`Status of ${task} for ${r.clientName ?? "the office"}`} onChange={(s) => update([r._k], { status: s })} />
              </li>
            ) : <li key={r._k} className="break-inside-avoid py-0.5">{r.clientName ?? "Office"}</li>)}
          </ul>
        </details>
      )}
    </li>
  );
}
