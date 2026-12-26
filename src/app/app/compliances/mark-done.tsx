"use client";

import { useState, useTransition } from "react";
import { FilingPopover } from "@/components/filing-popover";
import { toast } from "@/components/toaster";
import { buttonClass } from "@/components/ui";
import { useViewOnly } from "@/components/view-only";
import { completeComplianceEntryAction } from "./actions";

/** "Mark done" of a tracker row; a return asks for its ARN / Ack. / Token / SRN and the filing date first. */
export function MarkDone({ id, name, needs }: { id: string; name: string; needs: string | null }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  if (useViewOnly()) return null;
  const save = async (v?: { reference: string; filedOn: string }) => {
    const r = await completeComplianceEntryAction(id, v);
    toast(r.message ?? (r.ok === false ? "That didn't work." : "Marked as done."), r.ok === false ? "error" : "success");
    return r.ok !== false;
  };
  if (open && needs) return <FilingPopover label={needs} what="Mark as filed" onSave={save} onClose={() => setOpen(false)} />;
  return <button type="button" disabled={pending} aria-label={`Mark done: ${name}`} onClick={() => (needs ? setOpen(true) : start(async () => { await save(); }))} className={buttonClass("secondary", "sm")}>{pending ? "Saving…" : "Mark done"}</button>;
}
