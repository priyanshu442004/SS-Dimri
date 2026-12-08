"use client";

import { useState } from "react";
import { clsx } from "clsx";
import { Search } from "lucide-react";
import { ActionForm, SubmitButton, type FormState } from "@/components/form";

type Item = { id: string; label: string; hint: string; group: string; /** For one person: in their own line (role / team line). */ inLine?: boolean };
type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type Mode = "ALL" | "MANUAL";

/**
 * "Select Clients" / "Select Staff" (client feedback 8 Dec 2026): first the choice — Select All or
 * Select Manually. Only Select Manually opens the full list, where each one is ticked by hand, with
 * Search and Select All / Unselect All. Nothing is ticked for them by default.
 */
function Picker({ title, noun, modeName, showName, items, initialHidden, initialManual, note }: {
  title: string; noun: string; modeName: string; showName: string; items: Item[]; initialHidden: string[]; initialManual: boolean; note?: string;
}) {
  const [mode, setMode] = useState<Mode>(initialManual ? "MANUAL" : "ALL");
  // Ticked = may see it. A manual selection already saved opens as it was; a new one starts empty.
  const [picked, setPicked] = useState<Set<string>>(() => (initialManual ? new Set(items.filter((i) => !initialHidden.includes(i.id)).map((i) => i.id)) : new Set()));
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = items.filter((i) => !needle || i.label.toLowerCase().includes(needle) || i.hint.toLowerCase().includes(needle));
  const update = (fn: (s: Set<string>) => void) => { const s = new Set(picked); fn(s); setPicked(s); };
  // Only the ticked ones are sent; everything else in the firm is hidden from them.
  const show = mode === "MANUAL" ? [...picked] : [];
  const group = `${modeName}-choice`;
  const lineItems = items.filter((i) => i.inLine);
  const forPerson = items.some((i) => i.inLine !== undefined);

  return (
    <fieldset className="flex min-w-0 flex-col rounded-xl border border-line bg-surface" data-testid={`picker-${modeName}`}>
      <legend className="sr-only">{title}</legend>
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        <span className={clsx("rounded-full px-2 py-0.5 text-[11px] font-medium", mode === "ALL" ? "bg-ok-bg text-ok" : picked.size ? "bg-brand-50 text-brand-700" : "bg-warn-bg text-warn")}>
          {mode === "ALL" ? `All ${items.length} ${noun}` : `${picked.size} of ${items.length} selected`}
        </span>
      </div>
      <div role="radiogroup" aria-label={title} className="flex flex-wrap gap-2 p-3">
        {(["ALL", "MANUAL"] as const).map((m) => (
          <label key={m} className={clsx("flex flex-1 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm", mode === m ? "border-brand-600 bg-brand-50/60" : "border-line hover:bg-subtle/60")}>
            <input type="radio" name={group} value={m} checked={mode === m} onChange={() => setMode(m)} className="mt-0.5 accent-ink" />
            <span>
              <span className="block font-medium text-ink">{m === "ALL" ? "Select All" : "Select Manually"}</span>
              <span className="block text-[11px] text-muted">{m === "ALL" ? (forPerson ? `Sees the ${noun} of their role and line (${lineItems.length})` : `Sees every ${noun.replace(/s$/, "")} their role allows`) : `Sees only the ${noun} you tick below${forPerson ? " (any of the firm)" : ""}`}</span>
            </span>
          </label>
        ))}
      </div>
      <input type="hidden" name={modeName} value={mode} />
      {mode === "MANUAL" && (
        <>
          {note && <p className="border-t border-line px-3 pt-2 text-[11px] text-muted">{note}</p>}
          <div className="flex flex-wrap items-center gap-2 border-y border-line p-2.5">
            <div className="relative min-w-40 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label={`Search ${noun}`} className="h-8 w-full rounded-md border border-line bg-surface pl-8 pr-2 text-sm" />
            </div>
            <div className="flex flex-wrap gap-2">
              {forPerson && lineItems.length > 0 && (
                <button type="button" onClick={() => update((s) => lineItems.forEach((i) => s.add(i.id)))} className="h-8 rounded-md border border-line bg-surface px-2 text-xs font-medium text-brand-700 hover:bg-subtle">Tick their line ({lineItems.length})</button>
              )}
              <button type="button" onClick={() => update((s) => shown.forEach((i) => s.add(i.id)))} className="h-8 rounded-md border border-line bg-surface px-2 text-xs font-medium text-brand-700 hover:bg-subtle">Select All{needle ? " shown" : ""}</button>
              <button type="button" onClick={() => update((s) => shown.forEach((i) => s.delete(i.id)))} className="h-8 rounded-md border border-line bg-surface px-2 text-xs font-medium text-ink hover:bg-subtle">Unselect All{needle ? " shown" : ""}</button>
            </div>
          </div>
          <ul className="max-h-[26rem] min-h-40 divide-y divide-line/60 overflow-y-auto text-sm" aria-label={`${title} list`}>
            {shown.length === 0 && <li className="p-3 text-muted">Nothing matches.</li>}
            {shown.map((i) => (
              <li key={i.id}>
                <label className={clsx("flex cursor-pointer items-center gap-2.5 px-3 py-1.5 hover:bg-subtle/60", picked.has(i.id) && "bg-brand-50/40")}>
                  <input type="checkbox" className="size-4 accent-ink" checked={picked.has(i.id)} onChange={(e) => update((s) => (e.target.checked ? s.add(i.id) : s.delete(i.id)))} aria-label={i.label} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 truncate text-ink">{i.label}{i.inLine && <span className="shrink-0 rounded bg-ok-bg px-1 text-[10px] font-medium text-ok">In their line</span>}</span>
                    {i.hint && <span className="block truncate text-[11px] text-muted">{i.hint}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {picked.size === 0 && <p className="border-t border-line px-3 py-2 text-xs text-warn">Nothing ticked: they will see no {noun}{noun === "staff members" ? " (except themselves)" : ""}.</p>}
        </>
      )}
      {show.map((id) => <input key={id} type="hidden" name={showName} value={id} />)}
    </fieldset>
  );
}

export function AccessForm({ action, kind, scopeKey, employees, clients, hiddenEmployeeIds, hiddenClientIds, manualEmployees, manualClients, stacked = false, person }: {
  action: Act; kind: string; scopeKey: string; employees: Item[]; clients: Item[]; hiddenEmployeeIds: string[]; hiddenClientIds: string[]; manualEmployees: boolean; manualClients: boolean;
  /** One list under the other (narrow column on the employee page). */
  stacked?: boolean;
  /** First name when the form is for one person: the lists hold only what their role and line let them see. */
  person?: string;
}) {
  return (
    <ActionForm action={action} className="space-y-3">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="key" value={scopeKey} />
      <div className={clsx("grid gap-4", !stacked && "lg:grid-cols-2")}>
        <Picker title="Select Clients" noun="clients" modeName="clientMode" showName="showClient" items={clients} initialHidden={hiddenClientIds} initialManual={manualClients} note={person ? `All ${clients.length} clients of the firm are listed; “In their line” = the clients ${person} sees now by role and team line. Whatever you tick is exactly what ${person} sees — a client outside their line is given to them too.` : undefined} />
        <Picker title="Select Staff" noun="staff members" modeName="staffMode" showName="showEmployee" items={employees} initialHidden={hiddenEmployeeIds} initialManual={manualEmployees} note={person ? `All ${employees.length} staff members of the firm are listed; “In their line” = the people ${person} sees now. Whatever you tick is exactly what ${person} sees in the staff lists — ticking someone outside their line does not make ${person} their Team Lead.` : undefined} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span className="text-xs text-muted">With Select Manually, a client or staff member added later stays unticked until you tick it here.</span>
        <SubmitButton>Save access</SubmitButton>
      </div>
    </ActionForm>
  );
}
