"use client";

import { useState, useTransition } from "react";
import { isoDateInTz } from "@/lib/dates";
import { buttonClass } from "@/components/ui";

const field = "h-8 w-full rounded-md border border-line bg-surface px-2 text-xs text-ink";

/** Small form for the number the portal gave and the filing date, opened where a return is marked filed. */
export function FilingPopover({ label, what, onSave, onClose }: { label: string; what: string; onSave: (v: { reference: string; filedOn: string }) => Promise<boolean>; onClose: () => void }) {
  const today = isoDateInTz(new Date(), "Asia/Kolkata");
  const [reference, setReference] = useState("");
  const [filedOn, setFiledOn] = useState(today);
  const [pending, start] = useTransition();
  return (
    <form className="w-52 space-y-1 rounded-md border border-line bg-paper p-2 text-left text-xs font-normal text-ink shadow-lg" onSubmit={(e) => { e.preventDefault(); start(async () => { if (await onSave({ reference, filedOn })) onClose(); }); }}>
      <p className="font-medium">{what}</p>
      <input value={reference} onChange={(e) => setReference(e.target.value)} required maxLength={100} autoFocus autoComplete="off" placeholder={`${label} (mandatory)`} aria-label={label} className={field} />
      <input value={filedOn} onChange={(e) => setFiledOn(e.target.value)} type="date" required max={today} aria-label="Filed on" className={field} />
      <span className="flex gap-1">
        <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>{pending ? "Saving…" : "Save"}</button>
        <button type="button" disabled={pending} onClick={onClose} className={buttonClass("secondary", "sm")}>Cancel</button>
      </span>
    </form>
  );
}
