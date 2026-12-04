"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Cake, Check, PartyPopper, Send, X } from "lucide-react";
import type { ActionState } from "@/lib/actions";

type Person = { id: string; name: string; role: string | null; photoFileId: string | null; years: number | null };

const CONFETTI = ["#F2A93B", "#1F3D62", "#E4572E", "#2BB673", "#7C5CFF", "#F25F8E"];

/**
 * Today's birthdays for administrators (client, 4 Dec 2026): shown once a day in each browser after
 * signing in, with a little confetti and a one-click "Send wishes" (an in-app notification to the person).
 */
export function BirthdayPopup({ people, day, userId, wish }: { people: Person[]; day: string; userId: string; wish: (employeeId: string) => Promise<ActionState> }) {
  const key = `bday-seen:${userId}:${day}`;
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [, start] = useTransition();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!people.length) return;
    try {
      if (localStorage.getItem(key)) return;
    } catch { /* private mode: show it anyway */ }
    const t = setTimeout(() => setOpen(true), 350);
    return () => clearTimeout(t);
  }, [key, people.length]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function close() {
    setOpen(false);
    try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
  }

  if (!open) return null;
  const one = people.length === 1;
  const first = (n: string) => n.split(" ")[0];

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center p-4" role="dialog" aria-modal="true" aria-labelledby="bday-title" data-testid="birthday-popup">
      <button type="button" aria-label="Close" onClick={close} className="bday-backdrop absolute inset-0 bg-night/55 backdrop-blur-[2px]" />
      <div className="bday-card relative w-full max-w-md overflow-hidden rounded-2xl bg-surface shadow-[0_30px_80px_-24px_rgb(15_29_51/.6)]">
        {/* Confetti */}
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
          {Array.from({ length: 28 }, (_, i) => (
            <span key={i} className="bday-confetti absolute top-0 block rounded-[2px]"
              style={{ left: `${(i * 37) % 100}%`, width: i % 3 ? 7 : 5, height: i % 3 ? 11 : 5, background: CONFETTI[i % CONFETTI.length], ["--d" as string]: `${(i % 9) * 140}ms`, ["--x" as string]: `${((i * 53) % 60) - 30}px`, ["--r" as string]: `${(i * 97) % 360}deg` }} />
          ))}
        </div>

        <div className="relative bg-[linear-gradient(135deg,#1F3D62_0%,#2C5A8C_55%,#F2A93B_160%)] px-6 pb-12 pt-7 text-center text-white">
          <button ref={closeRef} type="button" onClick={close} aria-label="Close" className="absolute right-3 top-3 rounded-full p-1.5 text-white/75 transition-colors hover:bg-white/15 hover:text-white">
            <X className="size-4" aria-hidden />
          </button>
          <span className="bday-cake mx-auto grid size-14 place-items-center rounded-2xl bg-white/15 ring-1 ring-white/25">
            <Cake className="size-7 text-marigold" aria-hidden />
          </span>
          <p className="mt-3 text-xs font-medium uppercase tracking-[0.18em] text-white/70">Today&apos;s celebration</p>
          <h2 id="bday-title" className="mt-1 font-editorial text-2xl leading-tight">
            {one ? <>Happy birthday, {first(people[0].name)}!</> : <>{people.length} birthdays today</>}
          </h2>
        </div>

        <ul className="relative -mt-7 space-y-2 px-5">
          {people.map((p, i) => (
            <li key={p.id} className="bday-row flex items-center gap-3 rounded-xl border border-line bg-surface p-3 shadow-sm" style={{ ["--d" as string]: `${200 + i * 90}ms` }}>
              {p.photoFileId
                // eslint-disable-next-line @next/next/no-img-element -- private file behind the access-checked file route
                ? <img src={`/api/files/${p.photoFileId}?inline=1`} alt="" className="size-11 shrink-0 rounded-full object-cover ring-2 ring-marigold/60" />
                : <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-marigold/20 text-sm font-semibold text-ink ring-2 ring-marigold/60">{p.name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</span>}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.name}</span>
                <span className="block truncate text-xs text-muted">{[p.role, p.years && p.years > 0 && p.years < 100 ? `turns ${p.years}` : null].filter(Boolean).join(" · ") || "Team member"}</span>
              </span>
              {sent[p.id]?.ok ? (
                <span className="bday-pop inline-flex items-center gap-1 rounded-lg bg-ok-bg px-2.5 py-1.5 text-xs font-medium text-ok" title={sent[p.id].text}><Check className="size-3.5" aria-hidden /> Wished</span>
              ) : sent[p.id] ? (
                <span className="max-w-32 text-right text-xs text-danger">{sent[p.id].text}</span>
              ) : (
                <button type="button" disabled={busy === p.id}
                  onClick={() => { setBusy(p.id); start(async () => { const r = await wish(p.id); setBusy(null); setSent((s) => ({ ...s, [p.id]: { ok: !!r.ok, text: r.message ?? (r.ok ? "Sent" : "Could not send") } })); }); }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-paper transition-transform hover:scale-[1.03] active:scale-95 disabled:opacity-60">
                  <Send className="size-3.5" aria-hidden /> {busy === p.id ? "Sending…" : "Send wishes"}
                </button>
              )}
            </li>
          ))}
        </ul>

        <div className="flex items-center justify-between gap-3 px-5 pb-5 pt-4">
          <p className="flex items-center gap-1.5 text-xs text-muted"><PartyPopper className="size-3.5 text-marigold" aria-hidden /> Wishes arrive in their notifications.</p>
          <button type="button" onClick={close} className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-subtle">Close</button>
        </div>
      </div>
    </div>
  );
}
