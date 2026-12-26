"use client";

import { isoDateInTz } from "@/lib/dates";
import { inputCls } from "@/components/form";

export const todayIst = () => isoDateInTz(new Date(), "Asia/Kolkata");

/** The number the portal gave (ARN, Ack., Token, SRN) and the day filed: asked for wherever a return is approved or marked filed. */
export function FilingFields({ label, compact = false, idPrefix = "" }: { label: string; compact?: boolean; idPrefix?: string }) {
  return (
    <div className={compact ? "space-y-1" : "grid gap-3 rounded-md border border-warn/40 bg-warn-bg/40 p-3 sm:grid-cols-2"}>
      <label className="block text-sm"><span className="mb-1 block font-medium">{label} <span className="text-danger">*</span></span>
        <input name="reference" id={idPrefix ? `${idPrefix}-reference` : undefined} maxLength={100} autoComplete="off" placeholder="As on the portal's acknowledgement" className={inputCls} />
      </label>
      <label className="block text-sm"><span className="mb-1 block font-medium">Filed on <span className="text-danger">*</span></span>
        <input name="filedOn" type="date" max={todayIst()} defaultValue={todayIst()} className={inputCls} />
      </label>
    </div>
  );
}
