"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FILTER_KEYS, dash2Query, type Dash2State as State, type FilterKey } from "@/lib/perf/filters";
import { PERIOD_KEYS, PERIOD_LABELS } from "@/lib/perf/period";
import type { FilterOptions } from "@/lib/perf/scope2";

// Period, the five dimension filters, the comparison and the page switch of /new/dashboard2.

const BASE = "/new/dashboard2";
const href = (p: State) => { const s = dash2Query(p); return s ? `${BASE}?${s}` : BASE; };

const LABELS: Record<FilterKey, { label: string; from: string }> = {
  staff: { label: "Staff", from: "from employees" },
  client: { label: "Client", from: "from clients" },
  service: { label: "Service", from: "from services" },
  dept: { label: "Department", from: "from departments" },
  work: { label: "Work Type", from: "from work_types" },
};

export function FilterBar2({ state, today, compare, options, print = false }: { state: State; today: string; compare: { cur: string; prev: string }; options: FilterOptions; print?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [custom, setCustom] = useState(state.period === "custom");
  const [f, setF] = useState(state.from ?? today);
  const [t, setT] = useState(state.to ?? today);
  const go = (p: Partial<State>) => start(() => router.push(href({ ...state, ...p }), { scroll: false }));
  const any = FILTER_KEYS.some((k) => state.f[k]);
  return (
    <div className={`mx-4 mt-3 flex flex-wrap items-start gap-x-6 gap-y-3 rounded-[10px] border border-[#e3e7ef] bg-white px-5 py-3 shadow-[0_1px_3px_rgba(16,24,64,0.05)] ${pending ? "opacity-75" : ""}`} aria-busy={pending}>
      <div className="min-w-0">
        <div className="mb-1.5 text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">PERIOD</div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-0.5 rounded-full bg-[#eef1f8] p-1" role="group" aria-label="Period">
            {PERIOD_KEYS.map((k) => {
              const on = k === "custom" ? custom || state.period === "custom" : state.period === k && !custom;
              return (
                <button key={k} type="button" disabled={print} aria-pressed={on} onClick={() => (k === "custom" ? setCustom(true) : (setCustom(false), go({ period: k, page: state.page })))}
                  className={`h-[30px] rounded-full px-4 text-[12.5px] whitespace-nowrap transition ${on ? "bg-[#3b5bf6] font-bold text-white shadow-sm" : "font-medium text-[#1f2937] hover:bg-white"}`}>
                  {PERIOD_LABELS[k]}
                </button>
              );
            })}
          </div>
          {custom && !print && (
            <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e: FormEvent) => { e.preventDefault(); if (f && t) go({ period: "custom", from: f, to: t }); }}>
              <label className="sr-only" htmlFor="p2-from">From</label>
              <input id="p2-from" type="date" value={f} max={today} onChange={(e) => setF(e.target.value)} required className="h-[32px] rounded-[6px] border border-[#d3d8e0] px-2 text-[12px]" />
              <span className="text-[12px] text-[#6b7280]">to</span>
              <label className="sr-only" htmlFor="p2-to">To</label>
              <input id="p2-to" type="date" value={t} max={today} onChange={(e) => setT(e.target.value)} required className="h-[32px] rounded-[6px] border border-[#d3d8e0] px-2 text-[12px]" />
              <button type="submit" className="h-[32px] rounded-[6px] bg-[#3b5bf6] px-3 text-[12.5px] font-semibold text-white hover:bg-[#2f4ad6]">Apply</button>
            </form>
          )}
        </div>
      </div>
      <div className="hidden h-[58px] w-px bg-[#e3e7ef] lg:block" aria-hidden />
      <div className="min-w-0">
        <div className="mb-1.5 text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">DIMENSION FILTERS</div>
        <div className="flex flex-wrap items-start gap-2">
          {FILTER_KEYS.map((k) => {
            const opts = options[k];
            const value = state.f[k] ?? "";
            const name = value ? opts.find((o) => o.id === value)?.name ?? "Selected" : "All";
            return (
              <div key={k} className="flex flex-col items-center">
                <label className={`relative flex h-[34px] min-w-[112px] max-w-[210px] items-center gap-1 rounded-[6px] border px-3 text-[12.5px] ${value ? "border-[#3b5bf6] bg-[#eef1ff]" : "border-[#d3d8e0] bg-white"}`}>
                  <span className="text-[#6b7280]">{LABELS[k].label}:</span>
                  <span className="min-w-0 truncate font-bold text-[#111827]">{name}</span>
                  <span className="ml-auto pl-1 text-[9px] text-[#374151]" aria-hidden>▼</span>
                  <select aria-label={`${LABELS[k].label} filter`} disabled={print} value={value} onChange={(e) => go({ f: { ...state.f, [k]: e.target.value || undefined } })} className="absolute inset-0 cursor-pointer opacity-0">
                    <option value="">All</option>
                    {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                </label>
                <span className="mt-0.5 text-[9.5px] text-[#9ca3af]">{LABELS[k].from}</span>
              </div>
            );
          })}
          {!print && (
            <button type="button" onClick={() => go({ f: {} })} disabled={!any} className="h-[34px] px-2 text-[12.5px] font-bold text-[#3b5bf6] hover:underline disabled:cursor-default disabled:text-[#a5b4fc] disabled:no-underline">Reset</button>
          )}
        </div>
      </div>
      <div className="ml-auto min-w-0">
        <div className="mb-1.5 text-right text-[10px] font-bold tracking-[0.08em] text-[#4b5563]">COMPARING WITH</div>
        <div className="flex h-[38px] items-center justify-center gap-3 rounded-[8px] border border-[#dfe4f2] bg-[#f5f7fd] px-6 text-[12.5px] font-bold whitespace-nowrap text-[#111827]">
          <span>{compare.cur}</span><span className="font-normal text-[#6b7280]">vs</span><span>{compare.prev}</span>
        </div>
      </div>
    </div>
  );
}

/** "Page 1 of 2" and the button to the other page (top of each page). */
export function PageNav({ state, print = false }: { state: State; print?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const other: 1 | 2 = state.page === 1 ? 2 : 1;
  return (
    <div className="flex items-center gap-3">
      <span className="text-[12px] font-semibold text-[#4b5563]">Page {state.page} of 2</span>
      {!print && (
        <button type="button" onClick={() => start(() => { router.push(href({ ...state, page: other })); window.scrollTo({ top: 0 }); })} disabled={pending}
          className="h-[30px] rounded-full bg-[#3b5bf6] px-4 text-[12.5px] font-semibold text-white shadow-sm transition hover:bg-[#2f4ad6] disabled:opacity-70" data-testid="page-nav">
          {pending ? "Opening…" : state.page === 1 ? "Next page →" : "← Previous page"}
        </button>
      )}
    </div>
  );
}

/** "Ask AI": a question about the figures on screen (period and filters as shown). */
export function AskAi({ query, suggestions }: { query: string; suggestions: string[] }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [chat, setChat] = useState<{ q: string; a: string; error?: boolean }[]>([]);
  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setQ("");
    try {
      const res = await fetch("/api/perf2/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q: text, query, history: chat.filter((c) => !c.error).slice(-3).map(({ q: qq, a }) => ({ q: qq, a })) }) });
      const body = (await res.json().catch(() => ({}))) as { answer?: string; error?: string };
      setChat((c) => [...c, res.ok && body.answer ? { q: text, a: body.answer } : { q: text, a: body.error ?? "The answer could not be fetched. Please try again.", error: true }]);
    } catch {
      setChat((c) => [...c, { q: text, a: "The answer could not be fetched. Please try again.", error: true }]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      {suggestions.length > 0 && (
        <section>
          <h4 className="mb-2 border-b border-[#e3e6ec] pb-1 text-[13px] font-bold tracking-[0.03em] text-[#1c2452]">SUGGESTED QUESTIONS</h4>
          <div className="flex flex-col items-start gap-1.5">
            {suggestions.map((s) => (
              <button key={s} type="button" onClick={() => ask(s)} disabled={busy} className="rounded-full border border-[#c9b8f5] bg-[#f6f2ff] px-3.5 py-1 text-left text-[12px] text-[#5b3fd1] transition hover:bg-[#ece4ff] disabled:opacity-60">{s}</button>
            ))}
          </div>
        </section>
      )}
      {chat.length > 0 && (
        <div className="max-h-[360px] space-y-3 overflow-y-auto rounded-[8px] bg-[#f7f8fc] p-3" aria-live="polite">
          {chat.map((c, i) => (
            <div key={i} className="space-y-1.5">
              <p className="ml-6 rounded-[10px] rounded-br-[2px] bg-[#3b5bf6] px-3 py-1.5 text-[12px] text-white">{c.q}</p>
              <p className={`mr-4 rounded-[10px] rounded-bl-[2px] px-3 py-2 text-[12px] leading-relaxed whitespace-pre-line ${c.error ? "bg-[#fde4e1] text-[#b42318]" : "bg-white text-[#1f2937] shadow-[0_1px_2px_rgba(0,0,0,0.06)]"}`}>{c.a}</p>
            </div>
          ))}
        </div>
      )}
      {busy && <p className="text-[11.5px] text-[#6b7280]" data-testid="ask-busy">Reading today&apos;s figures…</p>}
      <form onSubmit={(e) => { e.preventDefault(); void ask(q); }} className="flex items-center gap-2 rounded-full border border-[#d3d8e0] bg-white py-1 pr-1 pl-4 focus-within:border-[#7c5cf0]">
        <label htmlFor="ask-ai" className="sr-only">Ask AI</label>
        <input id="ask-ai" value={q} onChange={(e) => setQ(e.target.value)} maxLength={300} placeholder={'Ask AI: e.g. "Why is utilisation low today?"'} className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-[#9ca3af]" />
        <button type="submit" disabled={busy || !q.trim()} aria-label="Ask" className="flex size-[30px] shrink-0 items-center justify-center rounded-full bg-[#7c5cf0] text-[15px] font-bold text-white transition hover:bg-[#6a48e6] disabled:opacity-50">&gt;</button>
      </form>
    </div>
  );
}
