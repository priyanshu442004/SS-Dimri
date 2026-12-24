"use client";

import { useState, useTransition } from "react";
import { toast } from "@/components/toaster";
import { moveTaskAction } from "./actions";

/** The number itself can be typed: 3 + Enter puts the work at P3 (client, 23 Dec 2026). */
export function PlaceInput({ employeeId, taskKey, title, place, max }: { employeeId: string; taskKey: string; title: string; place: number; max: number }) {
  const [value, setValue] = useState(String(place));
  const [pending, start] = useTransition();
  const save = () => {
    const n = Math.min(Math.max(Math.trunc(Number(value)) || place, 1), max);
    setValue(String(n));
    if (n === place) return;
    start(async () => {
      const r = await moveTaskAction(employeeId, taskKey, n);
      toast(r.message ?? (r.ok === false ? "Not changed." : "Changed."), r.ok === false ? "error" : "success");
      if (r.ok === false) setValue(String(place));
    });
  };
  return (
    <label className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700">P
      <input value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, "").slice(0, 4))} onFocus={(e) => e.target.select()} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
        inputMode="numeric" disabled={pending} aria-label={`Priority number of ${title}`} className="h-8 w-11 rounded-md border border-brand-200 bg-brand-50 text-center text-sm tabular-nums focus:border-ink focus:outline-none disabled:opacity-50" />
    </label>
  );
}
