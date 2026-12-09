"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { KeyRound } from "lucide-react";
import type { ClientLoginsBlock } from "@/lib/ai/blocks";
import { revealClientPasswordAction } from "@/app/app/clients/actions";

// The login card of an assistant answer (9 Dec 2026). The password is fetched here, from the ERP —
// the server checks the "clients.passwords" right and the client's reach again and logs every view —
// so it never passes through the AI model and is never saved with the chat. A new answer shows the
// passwords straight away; an old chat re-opened shows them only on "Show". Hidden again after a minute.

const FRESH_MS = 3 * 60_000;
const HIDE_AFTER_MS = 60_000;
const btn = "rounded border border-line px-1.5 py-0.5 text-xs font-medium text-brand-700 hover:bg-subtle disabled:opacity-50";

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" className={btn} aria-label={label} onClick={async () => {
      await navigator.clipboard?.writeText(value).catch(() => undefined);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }}>{copied ? "Copied" : "Copy"}</button>
  );
}

/**
 * Passwords already fetched on this page, by card + client + portal: the answer is drawn again when it
 * finishes streaming, and must neither ask the server (and log a view) twice nor forget it was hidden.
 */
const seen = new Map<string, { password: string | null; at: number; pending?: Promise<string | null> }>();

function Password({ cardKey, clientId, client, portal, label, auto }: { cardKey: string; clientId: string; client: string; portal: string; label: string; auto: boolean }) {
  const key = `${cardKey}|${clientId}|${portal}`;
  const [password, setPassword] = useState<string | null>(() => {
    const s = seen.get(key);
    return s?.password && Date.now() - s.at < HIDE_AFTER_MS ? s.password : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const show = () => start(async () => {
    setError(null);
    const req = revealClientPasswordAction(clientId, portal).then((r) => {
      if (r.ok === false || r.password === undefined) { setError(r.message ?? "Could not show the password."); seen.delete(key); return null; }
      seen.set(key, { password: r.password, at: Date.now() });
      return r.password;
    });
    seen.set(key, { password: null, at: Date.now(), pending: req });
    const pw = await req;
    if (pw !== null) setPassword(pw);
  });
  const hide = () => { seen.set(key, { password: null, at: 0 }); setPassword(null); };
  const autoDone = useRef(false);
  useEffect(() => {
    if (autoDone.current) return;
    autoDone.current = true;
    const s = seen.get(key);
    // Drawn again while its password was still on the way: wait for that answer instead of asking again.
    if (s?.pending) { void s.pending.then((pw) => { if (pw !== null) setPassword(pw); }); return; }
    if (auto && !s) show();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per card, when a new answer appears
  }, [auto, key]);
  useEffect(() => {
    if (password === null) return;
    const left = HIDE_AFTER_MS - (Date.now() - (seen.get(key)?.at ?? Date.now()));
    const t = setTimeout(hide, Math.max(0, left));
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [password, key]);
  const what = `${label} password of ${client}`;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {password === null ? (
        <>
          <span aria-label={`${what} hidden`} className="tracking-widest text-muted">••••••</span>
          <button type="button" className={btn} onClick={show} disabled={pending} aria-label={`Show ${what}`}>{pending ? "…" : "Show"}</button>
        </>
      ) : (
        <>
          <code className="select-all break-all rounded bg-subtle px-1.5 py-0.5 text-[13px] text-ink" data-testid="ai-login-password">{password}</code>
          <CopyButton value={password} label={`Copy ${what}`} />
          <button type="button" className={btn} onClick={hide} aria-label={`Hide ${what}`}>Hide</button>
        </>
      )}
      {error && <span className="text-xs text-danger">{error}</span>}
    </span>
  );
}

export function ClientLoginsCard({ block }: { block: ClientLoginsBlock }) {
  // Decided once per card: a fresh answer reveals at once, a re-opened old one waits for "Show".
  const [fresh] = useState(() => Date.now() - Date.parse(block.createdAt) < FRESH_MS);
  return (
    <section className="rounded-xl border border-line bg-surface p-3 shadow-sm" data-testid="ai-client-logins">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
        <KeyRound className="size-4 text-stamp" aria-hidden />Portal login{block.clients.reduce((n, c) => n + c.logins.length, 0) > 1 ? "s" : ""}{block.about ? ` — ${block.about}` : ""}
      </h3>
      <div className="space-y-3">
        {block.clients.map((c) => (
          <div key={c.clientId} data-testid="ai-login-client">
            <p className="mb-1 text-sm font-medium text-ink"><a href={`/app/clients/${c.clientId}`} className="hover:underline">{c.client}</a> <span className="text-xs font-normal text-muted">{c.code}</span></p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {c.logins.map((l) => (
                <li key={l.portal} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[8rem_1fr_1fr] sm:items-center" data-testid="ai-login" data-portal={l.portal}>
                  <span className="font-semibold text-ink">{l.label}</span>
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted">User ID</span>
                    {l.userId ? <><code className="select-all break-all rounded bg-subtle px-1.5 py-0.5 text-[13px] text-ink" data-testid="ai-login-user">{l.userId}</code><CopyButton value={l.userId} label={`Copy ${l.label} user ID of ${c.client}`} /></> : <span className="text-xs text-muted">not saved</span>}
                  </span>
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted">Password</span>
                    {!l.hasPassword ? <span className="text-xs text-muted">not saved</span>
                      : block.canSeePasswords ? <Password cardKey={block.createdAt} clientId={c.clientId} client={c.client} portal={l.portal} label={l.label} auto={fresh} />
                      : <span className="text-xs text-muted">saved (you need the right to see it)</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted">
        {block.note ? `${block.note}. ` : ""}
        {block.canSeePasswords ? "Each password view is logged. Hidden again after a minute." : "Passwords are shown only to people an administrator allows (Employees → the person → Module access & extra rights)."}
        {" "}Missing or wrong? Update it on the client&apos;s page → Details.
      </p>
    </section>
  );
}
