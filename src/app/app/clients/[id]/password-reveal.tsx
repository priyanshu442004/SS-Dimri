"use client";

import { useEffect, useState, useTransition } from "react";
import type { ActionState } from "@/lib/actions";

/**
 * A saved portal password, hidden until "Show" is pressed (only for members with the
 * "clients.passwords" right; the server checks again and logs every view). Hides itself after a minute.
 */
export function PasswordReveal({ reveal, label }: { reveal: () => Promise<ActionState & { password?: string }>; label: string }) {
  const [password, setPassword] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => {
    if (password === null) return;
    const t = setTimeout(() => setPassword(null), 60_000);
    return () => clearTimeout(t);
  }, [password]);
  const show = () => start(async () => {
    setError(null);
    const r = await reveal();
    if (r.ok === false || r.password === undefined) setError(r.message ?? "Could not show the password.");
    else setPassword(r.password);
  });
  const copy = async () => {
    if (password === null) return;
    await navigator.clipboard?.writeText(password).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const btn = "rounded border border-line px-1.5 py-0.5 text-xs font-medium text-brand-700 hover:bg-subtle disabled:opacity-50";
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {password === null ? (
        <>
          <span aria-label={`${label} password hidden`} className="tracking-widest text-muted">••••••</span>
          <button type="button" className={btn} onClick={show} disabled={pending} aria-label={`Show ${label} password`}>{pending ? "…" : "Show"}</button>
        </>
      ) : (
        <>
          <code className="rounded bg-subtle px-1.5 py-0.5 text-xs text-ink" data-testid={`password-${label}`}>{password}</code>
          <button type="button" className={btn} onClick={copy}>{copied ? "Copied" : "Copy"}</button>
          <button type="button" className={btn} onClick={() => setPassword(null)} aria-label={`Hide ${label} password`}>Hide</button>
        </>
      )}
      {error && <span className="text-xs text-danger">{error}</span>}
    </span>
  );
}
