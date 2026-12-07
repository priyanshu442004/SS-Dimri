"use client";

import { useState } from "react";
import { clsx } from "clsx";
import { Search } from "lucide-react";
import { ActionForm, SubmitButton, type FormState } from "@/components/form";

type Item = { id: string; label: string; hint: string; group: string };
type Act = (p: FormState, fd: FormData) => Promise<FormState>;

/** One list of staff members or clients: ticked = they can see it; untick to hide. Search, Select all / Unselect all. */
function Checklist({ title, items, hidden, setHidden, name }: { title: string; items: Item[]; hidden: Set<string>; setHidden: (s: Set<string>) => void; name: string }) {
  const [q, setQ] = useState("");
  const [only, setOnly] = useState<"all" | "visible" | "hidden">("all");
  const needle = q.trim().toLowerCase();
  const shown = items.filter((i) => (!needle || i.label.toLowerCase().includes(needle) || i.hint.toLowerCase().includes(needle)) && (only === "all" || (only === "hidden") === hidden.has(i.id)));
  const visible = items.length - hidden.size;
  const update = (fn: (s: Set<string>) => void) => { const s = new Set(hidden); fn(s); setHidden(s); };
  return (
    <fieldset className="flex min-w-0 flex-col rounded-xl border border-line bg-surface">
      <legend className="sr-only">{title}</legend>
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <span className={clsx("rounded-full px-2 py-0.5 text-[11px] font-medium", hidden.size ? "bg-warn-bg text-warn" : "bg-ok-bg text-ok")}>{visible} of {items.length} visible</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-2.5">
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label={`Search ${title.toLowerCase()}`} className="h-8 w-full rounded-md border border-line bg-surface pl-8 pr-2 text-sm" />
        </div>
        <select value={only} onChange={(e) => setOnly(e.target.value as typeof only)} aria-label={`Show ${title.toLowerCase()}`} className="h-8 rounded-md border border-line bg-surface px-1.5 text-xs">
          <option value="all">All</option><option value="visible">Visible only</option><option value="hidden">Hidden only</option>
        </select>
        <button type="button" onClick={() => update((s) => shown.forEach((i) => s.delete(i.id)))} className="h-8 rounded-md border border-line bg-surface px-2 text-xs font-medium text-brand-700 hover:bg-subtle">Select all{needle || only !== "all" ? " shown" : ""}</button>
        <button type="button" onClick={() => update((s) => shown.forEach((i) => s.add(i.id)))} className="h-8 rounded-md border border-line bg-surface px-2 text-xs font-medium text-ink hover:bg-subtle">Unselect all{needle || only !== "all" ? " shown" : ""}</button>
      </div>
      <ul className="max-h-[26rem] min-h-40 divide-y divide-line/60 overflow-y-auto text-sm">
        {shown.length === 0 && <li className="p-3 text-muted">Nothing matches.</li>}
        {shown.map((i) => (
          <li key={i.id}>
            <label className={clsx("flex cursor-pointer items-center gap-2.5 px-3 py-1.5 hover:bg-subtle/60", hidden.has(i.id) && "bg-paper/70")}>
              <input type="checkbox" className="size-4 accent-ink" checked={!hidden.has(i.id)} onChange={(e) => update((s) => (e.target.checked ? s.delete(i.id) : s.add(i.id)))} aria-label={i.label} />
              <span className="min-w-0 flex-1">
                <span className={clsx("block truncate", hidden.has(i.id) ? "text-muted line-through" : "text-ink")}>{i.label}</span>
                {i.hint && <span className="block truncate text-[11px] text-muted">{i.hint}</span>}
              </span>
              {hidden.has(i.id) && <span className="shrink-0 text-[11px] font-medium text-warn">Hidden</span>}
            </label>
          </li>
        ))}
      </ul>
      {[...hidden].map((id) => <input key={id} type="hidden" name={name} value={id} />)}
    </fieldset>
  );
}

export function AccessForm({ action, kind, scopeKey, employees, clients, hiddenEmployeeIds, hiddenClientIds }: {
  action: Act; kind: string; scopeKey: string; employees: Item[]; clients: Item[]; hiddenEmployeeIds: string[]; hiddenClientIds: string[];
}) {
  const [hideE, setHideE] = useState(() => new Set(hiddenEmployeeIds));
  const [hideC, setHideC] = useState(() => new Set(hiddenClientIds));
  return (
    <ActionForm action={action} className="space-y-3">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="key" value={scopeKey} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Checklist title="Staff members" items={employees} hidden={hideE} setHidden={setHideE} name="hideEmployee" />
        <Checklist title="Clients" items={clients} hidden={hideC} setHidden={setHideC} name="hideClient" />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className="text-xs text-muted">{hideE.size} staff member{hideE.size === 1 ? "" : "s"} and {hideC.size} client{hideC.size === 1 ? "" : "s"} will be hidden</span>
        <SubmitButton>Save access</SubmitButton>
      </div>
    </ActionForm>
  );
}
