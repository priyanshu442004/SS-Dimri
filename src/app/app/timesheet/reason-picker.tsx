"use client";

import { inputCls } from "@/components/form";
import { EOD_REASONS, joinReason, splitReason } from "@/lib/domain/daily-plan";

/** Why a line is not done: chosen from the list, with a note. "Other" needs the note. */
export function ReasonPicker({ value, onChange, label, compact = false }: { value: string | null | undefined; onChange: (reason: string) => void; label: string; compact?: boolean }) {
  const { choice, note } = splitReason(value);
  const other = choice === "Other";
  const cls = compact ? "h-8 rounded-md border border-line bg-surface px-2 text-xs" : inputCls;
  return (
    <div className={`flex min-w-0 flex-wrap items-end gap-2 ${compact ? "w-full sm:w-auto" : "flex-1"}`}>
      <label className={compact ? "min-w-0" : "text-xs font-medium"}>{!compact && <span className="mb-1 block">Reason (required)</span>}
        <select value={choice} onChange={(e) => onChange(joinReason(e.target.value, note))} required aria-label={label} className={`${cls} ${compact ? "max-w-52" : "sm:w-64"}`}>
          <option value="">Choose the reason…</option>
          {EOD_REASONS.map((r) => <option key={r.label} value={r.label}>{r.label}</option>)}
        </select>
      </label>
      <label className={compact ? "min-w-0 flex-1" : "min-w-44 flex-1 text-xs font-medium"}>{!compact && <span className="mb-1 block">Note {other ? "(required)" : "(optional)"}</span>}
        <input value={note} onChange={(e) => onChange(joinReason(choice, e.target.value))} required={other} maxLength={400} placeholder={other ? "Write the reason" : compact ? "Note (optional)" : "e.g. bank statement of November"} aria-label={`Note, ${label}`} className={`${cls} ${compact ? "w-full sm:w-44" : ""}`} />
      </label>
    </div>
  );
}
