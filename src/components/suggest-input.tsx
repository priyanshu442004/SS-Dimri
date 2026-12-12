"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { clsx } from "clsx";
import { Search } from "lucide-react";
import { FieldShell, inputCls, useFieldError } from "@/components/form";
import { highlightParts, searchItems } from "@/lib/domain/search-match";
import type { SuggestKind, Suggestion } from "@/lib/domain/suggest";

// Text box with matching suggestions while typing (client, 12 Dec 2026: every search box suggests, similar
// spellings included, without typing the whole name). The list comes from the page (`options`) or from the
// server (`kinds`, only records the person may see). Free text stays allowed: Enter searches what was typed.

const MAX_SHOWN = 8;
const DEBOUNCE_MS = 160;
const searchText = (s: Suggestion) => `${s.label} ${s.sub ?? ""}`;

/** Suggestions from the server for `q`, a little after the last key; older answers are dropped. */
export function useSuggestions(kinds: readonly SuggestKind[] | undefined, q: string): { items: Suggestion[]; loading: boolean } {
  const key = kinds?.join(",") ?? "";
  const [answer, setAnswer] = useState<{ key: string; q: string; items: Suggestion[] }>({ key: "", q: "", items: [] });
  const needle = q.trim();
  useEffect(() => {
    if (!key || !needle) return;
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/suggest?kinds=${key}&q=${encodeURIComponent(needle)}`, { signal: stop.signal });
        const items = res.ok ? ((await res.json()) as { items: Suggestion[] }).items : [];
        setAnswer({ key, q: needle, items });
      } catch {
        // Typed on (aborted) or offline: the box still searches with Enter.
        if (!stop.signal.aborted) setAnswer({ key, q: needle, items: [] });
      }
    }, DEBOUNCE_MS);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [key, needle]);
  if (!key || !needle || answer.key !== key) return { items: [], loading: !!key && !!needle };
  // While the next answer is on its way, the last one is narrowed here, so the list does not flicker.
  const current = answer.q === needle;
  return { items: current ? answer.items : searchItems(answer.items, needle, searchText), loading: !current };
}

export function Highlight({ text, query }: { text: string; query: string }) {
  return <>{highlightParts(text, query).map((p, i) => (p.hit ? <mark key={i} className="bg-transparent font-semibold text-brand-700">{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

type Props = {
  name?: string;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  defaultValue?: string;
  /** Controlled use (with onChange). */
  value?: string;
  onChange?: (value: string) => void;
  onPick?: (s: Suggestion) => void;
  options?: readonly Suggestion[];
  kinds?: readonly SuggestKind[];
  /** Show the first choices as soon as the box is entered (a field to fill, not a search). */
  openOnFocus?: boolean;
  /** Submit the surrounding form when a suggestion is chosen. */
  submitOnPick?: boolean;
  icon?: boolean;
  /** Width and position, on the wrapper. */
  className?: string;
  inputClassName?: string;
  maxLength?: number;
  required?: boolean;
  invalid?: boolean;
};

export function SuggestInput({ name, id: givenId, ariaLabel, placeholder, defaultValue = "", value: controlled, onChange, onPick, options, kinds, openOnFocus, submitOnPick, icon, className, inputClassName, maxLength, required, invalid }: Props) {
  const auto = useId();
  const id = givenId ?? auto;
  const [inner, setInner] = useState(defaultValue);
  const value = controlled ?? inner;
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const remote = useSuggestions(kinds, open ? value : "");

  const needle = value.trim();
  const local = options ? (needle && typed ? searchItems(options, needle, searchText) : openOnFocus ? options : []) : [];
  const shown = (options ? local : remote.items).slice(0, MAX_SHOWN);
  const visible = open && (shown.length > 0 || (typed && needle.length > 0));

  useEffect(() => { (list.current?.children[active] as HTMLElement | undefined)?.scrollIntoView?.({ block: "nearest" }); }, [active]);

  const set = (v: string) => { setInner(v); onChange?.(v); };
  const pick = (s: Suggestion) => {
    // The field must hold the chosen text before the form is sent.
    flushSync(() => { set(s.value ?? s.label); setOpen(false); setTyped(false); setActive(-1); });
    onPick?.(s);
    if (submitOnPick) input.current?.form?.requestSubmit();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && shown.length) { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp" && shown.length) { e.preventDefault(); setActive((a) => Math.max(a - 1, -1)); }
    else if (e.key === "Enter" && visible && shown[active]) { e.preventDefault(); pick(shown[active]); }
    else if (e.key === "Escape" && visible) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
  };

  return (
    <div className={clsx("relative", className)}>
      {icon && <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted" aria-hidden />}
      <input
        ref={input}
        id={id}
        name={name}
        role="combobox"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={visible}
        aria-controls={`${id}-list`}
        aria-activedescendant={visible && shown[active] ? `${id}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        maxLength={maxLength}
        required={required}
        placeholder={placeholder}
        value={value}
        onChange={(e) => { set(e.target.value); setTyped(true); setOpen(true); setActive(-1); }}
        onFocus={() => { if (openOnFocus) { setTyped(false); setOpen(true); } }}
        onBlur={() => { setOpen(false); setActive(-1); }}
        onKeyDown={onKey}
        className={clsx(inputClassName ?? inputCls, icon && "pl-9")}
      />
      {visible && (
        <ul ref={list} id={`${id}-list`} role="listbox" aria-label="Suggestions"
          className="suggest-in absolute left-0 z-40 mt-1 max-h-72 w-max min-w-full max-w-[min(26rem,88vw)] overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-[0_18px_40px_-20px_rgb(15_29_51/.5)]">
          {shown.length === 0 && <li role="presentation" className="px-2.5 py-2 text-sm text-muted">{remote.loading ? "Searching…" : "No match. Try a part of the name."}</li>}
          {shown.map((s, i) => (
            <li key={`${s.kind ?? ""}|${s.id ?? s.label}|${i}`} id={`${id}-${i}`} role="option" aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); pick(s); }} onMouseEnter={() => setActive(i)}
              className={clsx("flex cursor-pointer items-baseline gap-3 rounded-md px-2.5 py-1.5 text-sm text-ink", i === active && "bg-subtle")}>
              <span className="min-w-0 flex-1 truncate"><Highlight text={s.label} query={typed ? needle : ""} /></span>
              {s.sub && <span className="max-w-40 shrink-0 truncate text-xs text-muted">{s.sub}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The search box of a list page (a GET form): suggestions while typing; choosing one searches at once. */
export function SearchBox({ className = "w-64", inputClassName = "h-10 w-full rounded-md border border-line bg-surface px-3 text-sm", ...props }: Omit<Props, "value" | "onChange" | "submitOnPick" | "openOnFocus"> ) {
  return <SuggestInput name="q" icon submitOnPick maxLength={100} {...props} className={className} inputClassName={inputClassName} />;
}

/** A labelled form field with suggestions; anything else may still be typed. */
export function SuggestField({ label, name, hint, required, className, ...props }: { label: string; hint?: string } & Omit<Props, "name" | "id" | "invalid" | "ariaLabel" | "submitOnPick" | "icon"> & { name: string }) {
  const error = useFieldError(name);
  const id = `${name}-${useId()}`;
  return (
    <FieldShell {...{ label, id, hint, required, className, error }}>
      <SuggestInput {...props} id={id} name={name} openOnFocus invalid={!!error} />
    </FieldShell>
  );
}
