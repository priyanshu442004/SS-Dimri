"use client";

import { useState, useTransition } from "react";
import { clsx } from "clsx";
import { Cake, Check, Send } from "lucide-react";
import { useViewOnly } from "@/components/view-only";
import type { ActionState } from "@/lib/actions";
import { birthdayWhen } from "@/lib/domain/birthdays";

type Person = { id: string; name: string; role: string | null; photoFileId: string | null; dateText: string; inDays: number; wished: boolean };

const initials = (name: string) => name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();

/** Birthdays of the coming week, on everyone's dashboard (client, 12 Dec 2026). On the day, wishes go with one click. */
export function BirthdayCard({ people, wish }: { people: Person[]; wish: (employeeId: string) => Promise<ActionState> }) {
  return (
    <section aria-label="Birthdays this week" data-testid="birthday-card" className="mb-6 rounded-xl border border-marigold/50 bg-marigold-soft/40 px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><Cake className="size-4 text-warn" aria-hidden /> {people.some((p) => p.inDays === 0) ? "Birthday today" : "Birthdays this week"}</h2>
      <ul className="mt-2.5 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {people.map((p) => <PersonRow key={p.id} person={p} wish={wish} />)}
      </ul>
    </section>
  );
}

function PersonRow({ person: p, wish }: { person: Person; wish: (employeeId: string) => Promise<ActionState> }) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();
  const today = p.inDays === 0;
  const viewOnly = useViewOnly();
  const wished = p.wished || !!result?.ok;
  const send = () => start(async () => { const r = await wish(p.id); setResult({ ok: !!r.ok, text: r.message ?? (r.ok ? "Sent" : "Could not send") }); });
  return (
    <li className={clsx("flex min-w-0 items-center gap-3 rounded-lg border bg-surface p-2.5", today ? "border-marigold" : "border-line")}>
      {p.photoFileId
        // eslint-disable-next-line @next/next/no-img-element -- private file behind the access-checked file route
        ? <img src={`/api/files/${p.photoFileId}?inline=1`} alt="" className="size-9 shrink-0 rounded-full object-cover" />
        : <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-marigold/20 text-xs font-semibold text-ink">{initials(p.name)}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium" title={p.name}>{p.name}</span>
        <span className="block truncate text-xs text-muted"><span className={clsx(today && "font-semibold text-warn")}>{birthdayWhen(p.inDays)}</span> · {p.dateText}</span>
        {result && !result.ok && <span role="alert" className="block text-xs text-danger">{result.text}</span>}
      </span>
      {today && (wished
        ? <span title={result?.text} className="inline-flex shrink-0 items-center gap-1 rounded-md bg-ok-bg px-2 py-1 text-xs font-medium text-ok"><Check className="size-3.5" aria-hidden /> Wished</span>
        : viewOnly ? null : <button type="button" onClick={send} disabled={busy} aria-label={`Send wishes to ${p.name}`} className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-ink px-2.5 py-1.5 text-xs font-medium text-paper transition-transform active:scale-95 disabled:opacity-60"><Send className="size-3.5" aria-hidden /> {busy ? "Sending…" : "Send wishes"}</button>)}
    </li>
  );
}
