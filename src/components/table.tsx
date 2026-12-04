"use client";

import { clsx } from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

// Every table pages itself (client, 4 Dec 2026: "the user needs to scroll to the bottom to get to the next
// page"): a few rows at a time, with Previous / Next above and below the table. Rows stay server-rendered;
// this only hides the rows outside the current page (attribute data-pg-off, see globals.css), so forms,
// checkboxes and links inside them keep working. A row marked data-pin (e.g. a Total row) shows on every page.

const SIZES = [10, 25, 50, 100] as const;
const STORE = "erp.table.rows";
export const DEFAULT_ROWS = 10;

function readSize(): number {
  try {
    const v = Number(window.localStorage.getItem(STORE));
    return (SIZES as readonly number[]).includes(v) ? v : DEFAULT_ROWS;
  } catch {
    return DEFAULT_ROWS;
  }
}

// The browser's choice of rows per page, shared by every table (and every tab: "storage" events).
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  window.addEventListener("storage", fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", fn);
  };
}
function saveSize(n: number) {
  try { window.localStorage.setItem(STORE, String(n)); } catch { /* private mode */ }
  listeners.forEach((fn) => fn());
}

function bodyRows(t: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(t.tBodies).flatMap((b) => Array.from(b.rows)).filter((r) => !r.hasAttribute("data-pin"));
}

function Pager({ page, pages, size, total, onPage, onSize, place }: {
  page: number; pages: number; size: number; total: number; onPage: (p: number) => void; onSize: (n: number) => void; place: "top" | "bottom";
}) {
  const first = (page - 1) * size + 1;
  const last = Math.min(total, page * size);
  return (
    <nav aria-label={place === "top" ? "Table pages" : "Table pages (bottom)"} data-testid={`table-pager-${place}`}
      className={clsx("flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted", place === "top" ? "mb-2" : "mt-2")}>
      <span data-testid="table-pager-range">{first}–{last} of {total}</span>
      <span className="flex items-center gap-2">
        {place === "top" && (
          <label className="flex items-center gap-1">
            Rows
            <select value={size} onChange={(e) => onSize(Number(e.target.value))} className="h-7 rounded-md border border-line bg-surface px-1 text-xs text-ink" aria-label="Rows per page">
              {SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
        <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2 font-medium text-ink hover:bg-paper disabled:cursor-not-allowed disabled:opacity-40">
          <ChevronLeft className="size-3.5" aria-hidden /> Previous
        </button>
        <span className="tabular-nums">Page {page} of {pages}</span>
        <button type="button" onClick={() => onPage(page + 1)} disabled={page >= pages}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-surface px-2 font-medium text-ink hover:bg-paper disabled:cursor-not-allowed disabled:opacity-40">
          Next <ChevronRight className="size-3.5" aria-hidden />
        </button>
      </span>
    </nav>
  );
}

export function Table({ children, minWidth = 640, paginate = true }: { children: ReactNode; minWidth?: number; paginate?: boolean }) {
  const ref = useRef<HTMLTableElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const size = useSyncExternalStore(subscribe, readSize, () => DEFAULT_ROWS);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);

  // Count the rows, and again whenever they change (filters, a row removed, new data after an action).
  useEffect(() => {
    const t = ref.current;
    if (!t || !paginate) return;
    const count = () => setTotal(bodyRows(t).length);
    count();
    const mo = new MutationObserver(count);
    for (const b of Array.from(t.tBodies)) mo.observe(b, { childList: true });
    mo.observe(t, { childList: true });
    return () => mo.disconnect();
  }, [paginate]);

  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(page, pages);

  // Show only this page's rows.
  useEffect(() => {
    const t = ref.current;
    if (!t) return;
    const rows = bodyRows(t);
    const on = paginate && rows.length > size;
    rows.forEach((r, i) => {
      const hide = on && (i < (current - 1) * size || i >= current * size);
      if (hide) r.setAttribute("data-pg-off", "");
      else r.removeAttribute("data-pg-off");
    });
  }, [current, size, total, paginate]);

  const go = useCallback((p: number) => {
    setPage(Math.max(1, Math.min(p, pages)));
    // From the bottom pager, bring the top of the table back into view.
    const top = wrap.current?.getBoundingClientRect().top ?? 0;
    if (top < 0) wrap.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [pages]);
  const resize = useCallback((n: number) => {
    setPage(1);
    saveSize(n);
  }, []);

  const showPager = paginate && total > size;
  return (
    <div ref={wrap} className="scroll-mt-24">
      {showPager && <Pager place="top" page={current} pages={pages} size={size} total={total} onPage={go} onSize={resize} />}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgb(15_29_51/.04)]">
        <table
          ref={ref}
          className="w-full border-collapse text-sm [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-paper [&_tbody_tr:last-child>td]:border-b-0"
          style={{ minWidth }}
        >
          {children}
        </table>
      </div>
      {showPager && <Pager place="bottom" page={current} pages={pages} size={size} total={total} onPage={go} onSize={resize} />}
    </div>
  );
}
