"use client";

import { useState } from "react";
import { ActionForm, FormError, SubmitButton, TextField, type FormState } from "@/components/form";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
export type PickClient = { id: string; name: string; code: string | null; group?: string | null };

/** Searchable tick list of clients (posted as clientIds[]). */
function ClientChecklist({ clients }: { clients: PickClient[] }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const t = q.trim().toLowerCase();
  const shown = clients.filter((c) => !t || c.name.toLowerCase().includes(t) || (c.code ?? "").toLowerCase().includes(t)).slice(0, 300);
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">Clients <span className="font-normal text-muted">· {picked.size} ticked</span></legend>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search client name or code" aria-label="Search clients" className="mb-2 h-9 w-full rounded-md border border-line bg-surface px-3 text-sm" />
      <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-line p-1.5">
        {shown.length === 0 && <p className="p-2 text-sm text-muted">No client matches.</p>}
        {shown.map((c) => (
          <label key={c.id} className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm ${picked.has(c.id) ? "bg-brand-50" : "hover:bg-subtle"}`}>
            <input type="checkbox" name="clientIds[]" value={c.id} checked={picked.has(c.id)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(c.id); else n.delete(c.id); setPicked(n); }} className="size-4 accent-brand-700" />
            <span className="min-w-0 flex-1 truncate">{c.name}</span>
            <span className="shrink-0 text-xs text-muted">{[c.code, c.group && `in ${c.group}`].filter(Boolean).join(" · ")}</span>
          </label>
        ))}
      </div>
      <FormError name="clientIds[]" />
    </fieldset>
  );
}

export function GroupCreateForm({ action, clients }: { action: Act; clients: PickClient[] }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <TextField label="Group name" name="name" required placeholder="e.g. DNS group, Secure Machines" />
      <ClientChecklist clients={clients} />
      <SubmitButton>Save group</SubmitButton>
    </ActionForm>
  );
}

export function GroupAddForm({ action, clients }: { action: Act; clients: PickClient[] }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <ClientChecklist clients={clients} />
      <SubmitButton size="sm" variant="secondary">Add to this group</SubmitButton>
    </ActionForm>
  );
}

export function GroupRenameForm({ action, name }: { action: Act; name: string }) {
  return (
    <ActionForm action={action}>
      <TextField label="Group name" name="name" required defaultValue={name} />
      <SubmitButton size="sm" variant="secondary">Rename</SubmitButton>
    </ActionForm>
  );
}
