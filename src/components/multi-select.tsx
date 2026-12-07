"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { ChevronDown, Search } from "lucide-react";

// A filter dropdown where several values can be ticked (client feedback 7 Dec 2026: every dropdown on the
// client, team member and team allocation pages gets "Select all" and lets any option be unticked).
// It posts one hidden field per ticked value (?dept=a&dept=b). Nothing ticked, or everything ticked,
// posts nothing: no filter.

export type MultiOption = { value: string; label: string };

export function MultiSelect({
  name,
  label,
  options,
  defaultValue = [],
  allLabel,
  className,
  onChange,
  noneValue,
}: {
  name: string;
  /** What the values are, for the screen reader and the button ("Department"). */
  label: string;
  options: MultiOption[];
  defaultValue?: readonly string[];
  /** Button text when no filter is set ("All departments"). */
  allLabel: string;
  className?: string;
  onChange?: (values: string[]) => void;
  /** Posted when nothing (or everything) is ticked, for filters whose missing value means a default view. */
  noneValue?: string;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const known = useMemo(() => new Set(options.map((o) => o.value)), [options]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(defaultValue.filter((v) => known.has(v))));

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  useEffect(() => {
    const form = box.current?.closest("form");
    if (!form) return;
    const reset = () => setPicked(new Set());
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, []);

  const set = (next: Set<string>) => { setPicked(next); onChange?.([...next]); };
  const needle = q.trim().toLowerCase();
  const shown = needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  const all = picked.size === options.length && options.length > 0;
  const filtering = picked.size > 0 && !all;
  const text = !filtering ? allLabel : picked.size === 1 ? options.find((o) => picked.has(o.value))?.label ?? allLabel : `${label}: ${picked.size} selected`;

  return (
    <div ref={box} className={clsx("relative", className)}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-label={`${label}: ${text}`}
        onClick={() => setOpen((o) => !o)}
        className={clsx(
          "flex h-10 w-full items-center gap-2 rounded-md border bg-surface px-2.5 text-left text-sm",
          filtering ? "border-brand-600/60 text-ink" : "border-line text-ink",
        )}
      >
        <span className="min-w-0 flex-1 truncate">{text}</span>
        {filtering && <span className="rounded-full bg-brand-50 px-1.5 text-[11px] font-medium text-brand-700">{picked.size}</span>}
        <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden />
      </button>
      {open && (
        <div className="app-rise absolute left-0 z-40 mt-1 w-72 max-w-[85vw] rounded-lg border border-line bg-surface shadow-[0_18px_40px_-20px_rgb(15_29_51/.5)]">
          {options.length > 8 && (
            <div className="relative border-b border-line p-2">
              <Search className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label={`Search ${label.toLowerCase()}`} className="h-8 w-full rounded-md border border-line bg-surface pl-7 pr-2 text-sm" />
            </div>
          )}
          <div className="flex items-center gap-1 border-b border-line px-2 py-1.5 text-xs">
            <button type="button" className="rounded px-2 py-1 font-medium text-brand-700 hover:bg-subtle" onClick={() => set(new Set([...picked, ...shown.map((o) => o.value)]))}>Select all</button>
            <button type="button" className="rounded px-2 py-1 font-medium text-muted hover:bg-subtle hover:text-ink" onClick={() => { const s = new Set(picked); shown.forEach((o) => s.delete(o.value)); set(s); }}>Unselect all</button>
            <span className="ml-auto pr-1 text-muted">{picked.size} of {options.length}</span>
          </div>
          <ul id={`${id}-list`} role="listbox" aria-multiselectable="true" aria-label={label} className="max-h-64 overflow-y-auto p-1">
            {shown.length === 0 && <li className="px-2.5 py-2 text-sm text-muted">No match.</li>}
            {shown.map((o) => (
              <li key={o.value} role="option" aria-selected={picked.has(o.value)}>
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-subtle">
                  <input
                    type="checkbox"
                    className="accent-ink"
                    checked={picked.has(o.value)}
                    onChange={(e) => { const s = new Set(picked); if (e.target.checked) s.add(o.value); else s.delete(o.value); set(s); }}
                  />
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="flex justify-end border-t border-line p-1.5">
            <button type="button" className="rounded px-2.5 py-1 text-xs font-medium hover:bg-subtle" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
      {filtering ? [...picked].map((v) => <input key={v} type="hidden" name={name} value={v} />) : noneValue && <input type="hidden" name={name} value={noneValue} />}
    </div>
  );
}
