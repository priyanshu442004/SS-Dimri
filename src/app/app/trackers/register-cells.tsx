"use client";

import clsx from "clsx";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "@/components/toaster";
import { Badge, buttonClass } from "@/components/ui";
import { useViewOnly } from "@/components/view-only";
import type { Tone } from "@/lib/domain/tracker-registers";
import type { RowTarget } from "@/lib/services/tracker-registers";
import { revealClientPasswordAction } from "../clients/actions";
import { saveRowAction } from "./actions";

const TONE: Record<Tone, string> = {
  ok: "border-ok/40 bg-ok-bg text-ok", info: "border-info/40 bg-info-bg text-info", warn: "border-warn/40 bg-warn-bg text-warn", danger: "border-danger/40 bg-danger-bg text-danger", neutral: "border-line bg-subtle text-ink",
};

/** Login ID and masked password (S.No. 214): the eye shows it for a minute, Copy takes it without showing; the server logs each view. */
export function LoginCell({ clientId, client, portal, label, loginId, hasPassword, status, reveal }: { clientId: string; client: string; portal: string; label: string; loginId: string | null; hasPassword: boolean; status: string | null; reveal: boolean }) {
  const [password, setPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  useEffect(() => {
    if (password === null) return;
    const t = setTimeout(() => setPassword(null), 60_000);
    return () => clearTimeout(t);
  }, [password]);
  const get = async () => {
    if (password !== null) return password;
    const r = await revealClientPasswordAction(clientId, portal);
    if (r.ok === false || r.password === undefined) { toast(r.message ?? "Could not get the password.", "error"); return null; }
    return r.password;
  };
  const icon = "grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-subtle hover:text-ink disabled:opacity-50";
  if (!loginId && !hasPassword) return <span className="text-muted" title={`No ${label} login saved in the client profile`}>Not saved</span>;
  return (
    <div className="w-36">
      <div className="truncate font-mono text-[11px] text-ink" title={loginId ?? undefined}>{loginId ?? "No login ID"}</div>
      {hasPassword ? (
        <div className="flex items-center gap-0.5">
          {password === null ? <span aria-label={`${label} password of ${client} hidden`} className="mr-0.5 tracking-widest text-muted">••••••</span> : <code className="mr-0.5 min-w-0 truncate rounded bg-subtle px-1 text-[11px] text-ink" title={password}>{password}</code>}
          {reveal && (
            <>
              <button type="button" className={icon} disabled={pending} aria-label={`${password === null ? "Show" : "Hide"} ${label} password of ${client}`} title={password === null ? "Show for a minute (the view is logged)" : "Hide"}
                onClick={() => (password !== null ? setPassword(null) : start(async () => setPassword(await get())))}>{password === null ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}</button>
              <button type="button" className={icon} disabled={pending} aria-label={`Copy ${label} password of ${client}`} title="Copy (the view is logged)"
                onClick={() => start(async () => {
                  const p = await get();
                  if (p === null) return;
                  const ok = await navigator.clipboard?.writeText(p).then(() => true, () => false);
                  if (!ok) { setPassword(p); toast("Couldn't copy by itself: the password is shown, copy it from there.", "warning"); return; }
                  setCopied(true); setTimeout(() => setCopied(false), 1500);
                })}>{copied ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}</button>
            </>
          )}
        </div>
      ) : <span className="text-muted">no password</span>}
      {status === "INCORRECT" && <Badge tone="danger">Password incorrect</Badge>}
      {status === "NOT_AVAILABLE" && <Badge tone="warn">Not available</Badge>}
    </div>
  );
}

type StatusOption = { value: string; label: string; tone: Tone };
/** The status drop-down of a row. Filed asks for the reference and date, Hold / Pending / Not applicable for the reason. */
export function StatusCell({ target, client, status, options, reason, reference, filedOn, refLabel, today, askFiled, askReason, current }: {
  target: RowTarget; client: string; status: string; options: StatusOption[]; reason: string | null; reference: string | null; filedOn: string | null; refLabel: string; today: string; askFiled: string[]; askReason: string[]; /** The status it has, when it is not one to choose (Filed – number pending). */ current?: StatusOption;
}) {
  const viewOnly = useViewOnly();
  const [chosen, setChosen] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const now = options.find((o) => o.value === status) ?? current;
  if (viewOnly) return <Badge tone={now?.tone ?? "neutral"}>{now?.label ?? status}</Badge>;
  const save = (next: string, extra: Record<string, string> = {}) => start(async () => {
    const r = await saveRowAction(target, { status: next, ...extra });
    toast(r.message ?? (r.ok === false ? "That didn't work." : "Saved."), r.ok === false ? "error" : "success");
    if (r.ok !== false || !(askFiled.includes(next) || askReason.includes(next))) setChosen(null);
  });
  const field = "h-8 w-full rounded-md border border-line bg-surface px-2 text-xs text-ink";
  const shown = chosen ?? status, tone = (shown === status ? now : options.find((o) => o.value === shown))?.tone ?? "neutral";
  const filed = chosen !== null && askFiled.includes(chosen), why = chosen !== null && askReason.includes(chosen);
  return (
    <div className="w-48">
      <select aria-label={`Status of ${client}`} value={shown} disabled={pending} className={clsx("h-8 w-full rounded-md border px-1.5 text-xs font-medium", TONE[tone], pending && "animate-pulse")}
        onChange={(e) => { const v = e.target.value; if (v === status) { setChosen(null); return; } setChosen(v); if (!askFiled.includes(v) && !askReason.includes(v)) save(v); }}>
        {current && !options.some((o) => o.value === current.value) && <option value={current.value} className="bg-surface text-ink">{current.label}</option>}
        {options.map((o) => <option key={o.value} value={o.value} className="bg-surface text-ink">{o.label}</option>)}
      </select>
      {(filed || why) && (
        <form className="mt-1 space-y-1 rounded-md border border-line bg-paper p-1.5" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); save(chosen!, Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)]))); }}>
          {filed && <input name="reference" required maxLength={100} autoFocus defaultValue={reference ?? ""} placeholder={`${refLabel} (mandatory)`} aria-label={`${refLabel} of ${client}`} className={field} />}
          {filed && <input name="filedOn" type="date" required max={today} defaultValue={filedOn ?? today} aria-label={`Filed on, ${client}`} className={field} />}
          {why && <input name="reason" required maxLength={500} autoFocus defaultValue={reason ?? ""} placeholder="Reason (mandatory)" aria-label={`Reason, ${client}`} className={field} />}
          <span className="flex gap-1">
            <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>{pending ? "Saving…" : "Save"}</button>
            <button type="button" disabled={pending} onClick={() => setChosen(null)} className={buttonClass("secondary", "sm")}>Cancel</button>
          </span>
        </form>
      )}
    </div>
  );
}
