"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { clsx } from "clsx";
import { AlertTriangle, ChevronLeft, ChevronRight, ChevronDown } from "lucide-react";

// The dashboard's due-date calendar (client's "Home screen" mock-up, Dec 2026): a month with a dot for each
// kind of due date on a day — compliance, notice / appeal, utility bill — and beside it the next 7 days,
// overdue and upcoming lists. Clicking a day lists what is due on it.

type Kind = "compliance" | "notice" | "utility";
type Status = "done" | "overdue" | "open" | "upcoming" | "no_date";
type Item = { key: string; kind: Kind; due: string; internalDue: string | null; itemId: string | null; title: string; form: string | null; period: string | null; department: string; clientId: string | null; client: string | null; status: Status; maker: string | null; taskId: string | null; step: string | null; unallocated: boolean; href?: string | null };
type Group = { key: string; kind: Kind; due: string; title: string; form: string | null; period: string | null; department: string; items: Item[]; counts: Record<Status, number> };
export type DueCalendarData = { month: string; today: string; gridFrom: string; gridTo: string; days: Record<string, Group[]>; next7: Group[]; overdue: Group[]; upcoming: Group[]; overdueCount: number };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const KIND: Record<Kind, { label: string; dot: string; chip: string }> = {
  compliance: { label: "Compliance", dot: "bg-[#2a78d6]", chip: "bg-info-bg text-info" },
  notice: { label: "Notice / appeal", dot: "bg-stamp-bright", chip: "bg-stamp-soft text-stamp" },
  utility: { label: "Utility bill", dot: "bg-[#7a4fd6]", chip: "bg-[#efe8fb] text-[#5b3aa8]" },
};
const STATUS: Record<Status, { label: string; cls: string }> = {
  overdue: { label: "Overdue", cls: "text-danger" },
  open: { label: "In progress", cls: "text-info" },
  upcoming: { label: "Task on its date", cls: "text-muted" },
  no_date: { label: "Waits for a date", cls: "text-warn" },
  done: { label: "Done", cls: "text-ok" },
};
const ORDER: Status[] = ["overdue", "open", "upcoming", "no_date", "done"];

const day = (iso: string) => Number(iso.slice(8, 10));
const mon = (iso: string) => SHORT[Number(iso.slice(5, 7)) - 1];
const addDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const longDate = (iso: string) => `${day(iso)} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const total = (g: Group) => ORDER.reduce((n, s) => n + g.counts[s], 0);

export function DueCalendar({ data, allHref = "/app/compliances/due" }: { data: DueCalendarData; allHref?: string }) {
  const path = usePathname();
  const params = useSearchParams();
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<"next7" | "overdue" | "upcoming">("next7");
  const monthHref = (m: string) => {
    const p = new URLSearchParams(params.toString());
    p.set("cal", m);
    return `${path}?${p}#due-calendar`;
  };
  const [y, mo] = data.month.split("-").map(Number);
  const cells: string[] = [];
  for (let d = data.gridFrom; d <= data.gridTo; d = addDay(d, 1)) cells.push(d);
  const listed = selected ? data.days[selected] ?? [] : data[tab];

  return (
    <section id="due-calendar" aria-label="Due date calendar" className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="rounded-2xl border border-marigold/40 bg-[#fdf7e9] p-4 shadow-[0_1px_2px_rgb(15_29_51/.04)] sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="font-editorial text-xl text-stamp">Due Date Calendar</h2>
          <div className="flex items-center gap-1">
            <Link href={monthHref(shiftMonth(data.month, -1))} scroll={false} aria-label="Previous month" className="grid size-8 place-items-center rounded-md text-ink/70 hover:bg-white/70"><ChevronLeft className="size-4" /></Link>
            <span className="min-w-32 text-center text-sm font-semibold text-ink" aria-live="polite">{MONTHS[mo - 1]} {y}</span>
            <Link href={monthHref(shiftMonth(data.month, 1))} scroll={false} aria-label="Next month" className="grid size-8 place-items-center rounded-md text-ink/70 hover:bg-white/70"><ChevronRight className="size-4" /></Link>
          </div>
        </div>
        <div role="grid" aria-label={`${MONTHS[mo - 1]} ${y}`} className="grid grid-cols-7 gap-y-1 text-center">
          {WEEK.map((w) => <div key={w} role="columnheader" className="pb-1 text-xs font-medium text-muted">{w}</div>)}
          {cells.map((d) => {
            const groups = data.days[d] ?? [];
            const inMonth = d.slice(0, 7) === data.month;
            const kinds = (["compliance", "notice", "utility"] as Kind[]).filter((k) => groups.some((g) => g.kind === k));
            const count = groups.reduce((n, g) => n + total(g), 0);
            const isToday = d === data.today;
            const isSel = d === selected;
            const overdue = groups.some((g) => g.counts.overdue > 0);
            const label = `${longDate(d)}${count ? `: ${count} due (${kinds.map((k) => `${groups.filter((g) => g.kind === k).reduce((n, g) => n + total(g), 0)} ${KIND[k].label.toLowerCase()}`).join(", ")})` : ""}`;
            return (
              <div key={d} role="gridcell" className="flex justify-center">
                <button
                  type="button"
                  disabled={!count}
                  onClick={() => setSelected(isSel ? null : d)}
                  aria-label={label}
                  aria-pressed={isSel}
                  data-day={d}
                  className={clsx(
                    "flex h-12 w-full max-w-12 flex-col items-center justify-center rounded-lg text-sm transition-colors",
                    !inMonth && "text-ink/30",
                    inMonth && count ? "font-bold text-ink" : inMonth && "text-ink/70",
                    count && "cursor-pointer hover:bg-white/80",
                    isToday && "border border-stamp-bright/40 bg-stamp-soft",
                    isSel && "ring-2 ring-brand-700",
                  )}
                >
                  <span className={clsx(overdue && inMonth && "text-danger")}>{day(d)}</span>
                  <span className="mt-0.5 flex h-1.5 gap-0.5" aria-hidden>{kinds.map((k) => <span key={k} className={clsx("size-1.5 rounded-full", KIND[k].dot)} />)}</span>
                </button>
              </div>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-marigold/30 pt-3 text-xs text-ink/80">
          {(Object.keys(KIND) as Kind[]).map((k) => <span key={k} className="inline-flex items-center gap-1.5"><span className={clsx("size-2 rounded-full", KIND[k].dot)} />{KIND[k].label}</span>)}
        </div>
      </div>

      <div className="flex min-w-0 flex-col rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgb(15_29_51/.04)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          {selected ? (
            <>
              <h2 className="text-sm font-semibold text-ink">Due on {longDate(selected)}</h2>
              <button type="button" onClick={() => setSelected(null)} className="text-xs font-medium text-brand-700 hover:underline">Back to the lists</button>
            </>
          ) : (
            <div role="tablist" aria-label="Due dates" className="flex flex-wrap gap-1">
              {([["next7", "Due in next 7 days"], ["overdue", `Overdue${data.overdueCount ? ` (${data.overdueCount})` : ""}`], ["upcoming", "Upcoming (8–30 days)"]] as const).map(([k, l]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                  className={clsx("rounded-md px-2.5 py-1 text-sm transition-colors", tab === k ? "bg-ink font-medium text-paper" : "text-muted hover:bg-subtle hover:text-ink", k === "overdue" && data.overdueCount > 0 && tab !== k && "text-danger")}>
                  {l}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="max-h-[27rem] flex-1 overflow-y-auto px-2 py-2" role={selected ? undefined : "tabpanel"}>
          {listed.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted">
              {selected ? "Nothing due on this day." : tab === "overdue" ? "Nothing overdue. Well done." : tab === "next7" ? "Nothing due in the next 7 days." : "Nothing due from day 8 to day 30."}
            </p>
          ) : (
            <ul className="divide-y divide-line">{listed.map((g) => <Row key={g.key} g={g} allHref={allHref} />)}</ul>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-xs">
          <span className="text-muted">Overdue = internal due date (2 days before the due date) passed.</span>
          <Link href={`${allHref}?view=${selected ? "upcoming" : tab === "overdue" ? "overdue" : "upcoming"}${selected ? `&from=${selected}&to=${selected}` : tab === "upcoming" ? "&days=30" : ""}`} className="font-medium text-brand-700 hover:underline">See all →</Link>
        </div>
      </div>
    </section>
  );
}

function Row({ g, allHref }: { g: Group; allHref: string }) {
  const n = total(g);
  const one = n === 1 ? g.items[0] : null;
  const [open, setOpen] = useState(false);
  const title = one
    ? `${one.client ? `${one.client} – ` : ""}${g.title}${g.period ? ` (${g.period})` : ""}`
    : `${g.title}${g.period ? ` · ${g.period}` : ""}`;
  const href = one ? (one.href ? one.href : one.taskId ? `/app/tasks/${one.taskId}` : one.clientId ? `/app/clients/${one.clientId}` : allHref) : `${allHref}?view=upcoming&item=${g.items[0]?.itemId ?? ""}&from=${g.due}&to=${g.due}`;
  return (
    <li className="px-2 py-2.5">
      <div className="flex items-start gap-3">
        <span className={clsx("grid w-11 shrink-0 overflow-hidden rounded-lg text-center", KIND[g.kind].chip)} aria-label={`${KIND[g.kind].label}, due ${longDate(g.due)}`}>
          <span className="pt-1 text-[10px] font-semibold tracking-wide">{mon(g.due)}</span>
          <span className="pb-1 font-editorial text-xl leading-none">{day(g.due)}</span>
        </span>
        <div className="min-w-0 flex-1">
          <Link href={href} className="block truncate text-sm font-semibold text-ink hover:underline">{title}</Link>
          {one ? (
            <p className="truncate text-xs text-muted">
              {[g.department, g.form, one.maker].filter(Boolean).join(" · ")}
              {" · "}<span className={STATUS[one.status].cls}>{one.step && one.status !== "done" ? one.step : STATUS[one.status].label}</span>
              {one.internalDue && one.status !== "done" && <> · internal {day(one.internalDue)} {mon(one.internalDue).toLowerCase()}</>}
              {one.unallocated && <span className="ml-1 inline-flex items-center gap-0.5 text-warn"><AlertTriangle className="size-3" aria-hidden />no team</span>}
            </p>
          ) : (
            <p className="text-xs text-muted">
              {g.department} · {n} clients:{" "}
              {ORDER.filter((s) => g.counts[s]).map((s, i) => <span key={s} className={STATUS[s].cls}>{i ? ", " : ""}{g.counts[s]} {STATUS[s].label.toLowerCase()}</span>)}
            </p>
          )}
        </div>
        {!one && (
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} the clients for ${g.title}`} className="grid size-7 shrink-0 place-items-center rounded-md text-muted hover:bg-subtle hover:text-ink">
            <ChevronDown className={clsx("size-4 transition-transform", open && "rotate-180")} />
          </button>
        )}
      </div>
      {open && !one && (
        <ul className="ml-14 mt-2 space-y-1 border-l border-line pl-3 text-xs">
          {g.items.map((i) => (
            <li key={i.key} className="flex flex-wrap items-baseline justify-between gap-x-2">
              <Link href={i.href ? i.href : i.taskId ? `/app/tasks/${i.taskId}` : i.clientId ? `/app/clients/${i.clientId}` : allHref} className="truncate font-medium text-ink hover:underline">{i.client ?? "The firm"}</Link>
              <span className={STATUS[i.status].cls}>{i.step && i.status !== "done" ? i.step : STATUS[i.status].label}{i.maker ? ` · ${i.maker}` : ""}</span>
            </li>
          ))}
          {n > g.items.length && <li><Link href={href} className="text-brand-700 hover:underline">+{n - g.items.length} more →</Link></li>}
        </ul>
      )}
    </li>
  );
}
