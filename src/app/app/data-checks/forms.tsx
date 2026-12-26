"use client";

import { useState, useTransition } from "react";
import { SearchSelect } from "@/components/pickers";
import { buttonClass } from "@/components/ui";
import { toast } from "@/components/toaster";
import { useViewOnly } from "@/components/view-only";
import { closeRemovedTasksAction, joinNamesAction } from "./actions";

const FORM = "close-removed";
const say = (r: { ok?: boolean; message?: string }) => toast(r.message ?? (r.ok === false ? "That didn't work." : "Done."), r.ok === false ? "error" : "success");

export function CloseTick({ id, name }: { id: string; name: string }) {
  return useViewOnly() ? null : <input type="checkbox" form={FORM} name="id" value={id} aria-label={`Tick ${name}`} className="size-4 accent-brand-700" />;
}

/** Closes the ticked tasks, or every task of the list, after a second click. */
export function CloseBar({ all }: { all: string[] }) {
  const [pending, start] = useTransition();
  const [ask, setAsk] = useState<string[] | null>(null);
  const [note, setNote] = useState("");
  if (useViewOnly()) return null;
  const ticked = () => new FormData(document.getElementById(FORM) as HTMLFormElement).getAll("id").map(String);
  const pick = (ids: string[]) => { if (ids.length) setAsk(ids); else toast("Tick the tasks to close first.", "error"); };
  return (
    <form id={FORM} onSubmit={(e) => { e.preventDefault(); pick(ticked()); }} className="rounded-lg border border-line bg-surface p-3">
      {ask ? (
        <div className="flex flex-wrap items-center gap-3" role="alertdialog" aria-label="Close these tasks?">
          <p className="text-sm"><strong>Close {ask.length} task{ask.length === 1 ? "" : "s"}?</strong> <span className="text-muted">They leave everyone&apos;s lists with the reason &ldquo;Compliance removed from the client&rdquo;, and are not made again.</span></p>
          <span className="flex gap-2">
            <button type="button" disabled={pending} className={buttonClass("primary", "sm")} onClick={() => start(async () => { const r = await closeRemovedTasksAction({ ids: ask, note }); say(r); if (r.ok !== false) setAsk(null); })}>{pending ? "Closing…" : `Yes, close ${ask.length}`}</button>
            <button type="button" disabled={pending} className={buttonClass("secondary", "sm")} onClick={() => setAsk(null)}>No, keep them</button>
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm"><span className="mb-1 block font-medium">Note (optional)</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. Agreed on 28 Dec" className="h-10 w-72 max-w-full rounded-md border border-line bg-surface px-3 text-sm" />
          </label>
          <button type="submit" className={buttonClass("primary", "md")}>Close ticked</button>
          <button type="button" className={buttonClass("secondary", "md")} onClick={() => pick(all)}>Close all {all.length}</button>
        </div>
      )}
    </form>
  );
}

/** One typed name: the client it means, and Join. */
export function JoinName({ nameKey, written, clients, suggested }: { nameKey: string; written: string; clients: { value: string; label: string }[]; suggested?: string }) {
  const [pending, start] = useTransition();
  if (useViewOnly()) return null;
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
      e.preventDefault();
      const clientId = String(new FormData(e.currentTarget).get("clientId") ?? "");
      if (!clientId) { toast("Choose the client first.", "error"); return; }
      start(async () => say(await joinNamesAction([{ key: nameKey, clientId }])));
    }}>
      <div className="w-64 max-w-full"><SearchSelect label={`Client meant by “${written}”`} name="clientId" options={clients} defaultValue={suggested} placeholder="Search clients…" /></div>
      <button type="submit" disabled={pending} className={buttonClass("secondary", "md")}>{pending ? "Joining…" : "Join"}</button>
    </form>
  );
}

/** Joins every name the ERP recognises, in one go. */
export function JoinAll({ pairs }: { pairs: { key: string; clientId: string }[] }) {
  const [pending, start] = useTransition();
  if (useViewOnly() || !pairs.length) return null;
  return <button type="button" disabled={pending} className={buttonClass("primary", "md")} onClick={() => start(async () => say(await joinNamesAction(pairs)))}>{pending ? "Joining…" : `Join all ${pairs.length} recognised`}</button>;
}
