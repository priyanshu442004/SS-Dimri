"use client";

import { useState, useTransition } from "react";
import { inputCls } from "@/components/form";
import { buttonClass } from "@/components/ui";
import { toast } from "@/components/toaster";
import { useViewOnly } from "@/components/view-only";
import { reviewTasksAction } from "./actions";
import { todayIst } from "./filing-fields";

export const BULK_FORM = "bulk-review";
const small = "h-8 w-full rounded-md border border-line bg-surface px-2 text-xs";
const say = (r: { ok?: boolean; message?: string }) => toast(r.message ?? (r.ok === false ? "That didn't work." : "Saved."), r.ok === false ? "error" : "success");

/**
 * Approve, or send back with a remark, straight from the list (client, 18 Dec 2026, S.No. 201). A return asks for
 * its ARN / Ack. / Token / SRN right here: it cannot be approved without it (26 Dec 2026). The same two boxes
 * are read by "Approve" for the ticked tasks above the list.
 */
export function ReviewRow({ id, title, needs }: { id: string; title: string; needs: string | null }) {
  const viewOnly = useViewOnly();
  const [back, setBack] = useState(false);
  const [reference, setReference] = useState("");
  const [filedOn, setFiledOn] = useState(todayIst);
  const [comment, setComment] = useState("");
  const [pending, start] = useTransition();
  if (viewOnly) return null;
  if (back) {
    return (
      <form className="min-w-52 space-y-2" onSubmit={(e) => { e.preventDefault(); start(async () => { const r = await reviewTasksAction({ action: "request_changes", items: [{ id }], comment }); say(r); if (r.ok !== false) setBack(false); }); }}>
        <label className="block text-xs font-medium">What needs to change?
          <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} required autoFocus maxLength={2000} className={`mt-1 ${inputCls}`} />
        </label>
        <div className="flex items-center gap-2">
          <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>{pending ? "Sending…" : "Send back"}</button>
          <button type="button" onClick={() => setBack(false)} className="text-sm text-muted hover:text-ink">Cancel</button>
        </div>
      </form>
    );
  }
  const approve = () => start(async () => say(await reviewTasksAction({ action: "approve", items: [{ id, reference, filedOn }] })));
  return (
    <div className={needs ? "w-48 space-y-1" : undefined}>
      {needs && (
        <>
          <input form={BULK_FORM} name={`ref:${id}`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} autoComplete="off" placeholder={`${needs} (mandatory)`} aria-label={`${needs} of ${title}`} className={small} />
          <input form={BULK_FORM} name={`on:${id}`} type="date" value={filedOn} max={todayIst()} onChange={(e) => setFiledOn(e.target.value)} aria-label={`Filed on, ${title}`} className={small} />
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending} onClick={approve} className={buttonClass("primary", "sm")}>{pending ? "Saving…" : "Approve"}<span className="sr-only">: {title}</span></button>
        <button type="button" disabled={pending} onClick={() => setBack(true)} className="whitespace-nowrap text-sm font-medium text-danger hover:underline" aria-label={`Send back: ${title}`}>Send back</button>
      </div>
    </div>
  );
}

/** Tick box of a row, read by the bar above the list. */
export function BulkTick({ id, title }: { id: string; title: string }) {
  return useViewOnly() ? null : <input type="checkbox" form={BULK_FORM} name="id" value={id} aria-label={`Tick ${title}`} className="size-4 accent-brand-700" />;
}

/** Approve, send back or mark Not applicable for all the ticked tasks (client, 26 Dec 2026). */
export function BulkReviewBar({ mayCancel }: { mayCancel: boolean }) {
  const viewOnly = useViewOnly();
  const [mode, setMode] = useState<null | "request_changes" | "cancel">(null);
  const [comment, setComment] = useState("");
  const [failed, setFailed] = useState<string[]>([]);
  const [pending, start] = useTransition();
  if (viewOnly) return null;
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>(`input[type=checkbox][name=id][form=${BULK_FORM}]`)];
  const run = (action: "approve" | "request_changes" | "cancel") => {
    const fd = new FormData(document.getElementById(BULK_FORM) as HTMLFormElement);
    // The phone and the desktop list are both in the page: the filled one counts.
    const typed = (k: string) => fd.getAll(k).map(String).find((v) => v.trim()) ?? "";
    const items = [...new Set(fd.getAll("id").map(String))].map((id) => ({ id, reference: typed(`ref:${id}`), filedOn: typed(`on:${id}`) }));
    if (!items.length) { toast("Tick the tasks first.", "error"); return; }
    if (action !== "approve" && !comment.trim()) { toast(action === "cancel" ? "Write why it is not applicable." : "Write what needs to change.", "error"); return; }
    start(async () => {
      const r = await reviewTasksAction({ action, items, comment: action === "approve" ? "" : comment });
      say(r);
      setFailed(r.failed ?? []);
      if (r.ok !== false) { setMode(null); setComment(""); for (const b of boxes()) b.checked = false; }
    });
  };
  return (
    <div className="mb-3 rounded-lg border border-line bg-surface p-3">
      <form id={BULK_FORM} onSubmit={(e) => { e.preventDefault(); if (mode) run(mode); }} className="flex flex-wrap items-center gap-2 text-sm">
        <label className="mr-1 flex items-center gap-2 font-medium"><input type="checkbox" aria-label="Tick all on this page" className="size-4 accent-brand-700" onChange={(e) => { for (const b of boxes()) b.checked = e.target.checked; }} />Tick all on this page</label>
        <span className="text-muted">For the ticked tasks:</span>
        <button type="button" disabled={pending} onClick={() => run("approve")} className={buttonClass("primary", "sm")}>{pending ? "Working…" : "Approve ticked"}</button>
        <button type="button" disabled={pending} aria-expanded={mode === "request_changes"} onClick={() => setMode(mode === "request_changes" ? null : "request_changes")} className={buttonClass("secondary", "sm")}>Send back ticked</button>
        {mayCancel && <button type="button" disabled={pending} aria-expanded={mode === "cancel"} onClick={() => setMode(mode === "cancel" ? null : "cancel")} className={buttonClass("secondary", "sm")}>Not applicable (N.A.)</button>}
        {mode && (
          <span className="flex w-full flex-wrap items-center gap-2 pt-1">
            <input value={comment} onChange={(e) => setComment(e.target.value)} autoFocus maxLength={500} placeholder={mode === "cancel" ? "Why is it not applicable? (kept on the task and in the tracker)" : "What needs to change?"} aria-label={mode === "cancel" ? "Reason, not applicable" : "What needs to change in the ticked tasks"} className={`min-w-0 flex-1 ${inputCls}`} />
            <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>{mode === "cancel" ? "Mark N.A." : "Send back"}</button>
          </span>
        )}
      </form>
      <p className="mt-2 text-xs text-muted">A return is approved only with its ARN / Ack. / Token / SRN: type it in the row first. Without a number the task stays here.</p>
      {failed.length > 0 && <ul className="mt-2 space-y-0.5 rounded-md bg-danger-bg px-3 py-2 text-xs text-danger" role="alert">{failed.slice(0, 10).map((f, i) => <li key={i}>{f}</li>)}{failed.length > 10 && <li>and {failed.length - 10} more</li>}</ul>}
    </div>
  );
}
