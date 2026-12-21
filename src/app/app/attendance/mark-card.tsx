"use client";

import { useViewOnly } from "@/components/view-only";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clock4, LogOut, MapPin } from "lucide-react";
import { buttonClass } from "@/components/ui";
import { inputCls, useSubmitWithoutReset, type FormState } from "@/components/form";
import { toast } from "@/components/toaster";
import { ClientPlacePicker, type PlaceClient } from "./client-place-picker";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type Location = "OFFICE" | "CLIENT_OFFICE" | "CLIENT_VISIT";

/** Mark-out before the day's end (1 Dec 2026): what the "leaving early?" dialog tells the person. */
export type EarlyInfo = {
  /** The day's end and the half-day time, as instants (ms), with their "HH:MM" text. */
  endsAt: number;
  endText: string;
  halfDayAt: number;
  halfDayText: string;
  /** Permission to leave early, if asked today. */
  permission: "APPROVED" | "PENDING" | "REJECTED" | null;
  permissionAt?: string | null;
  /** The firm's time zone, for "it is … now". */
  tz: string;
  /** Multi-client visit team marked in at the office (2 Dec 2026): marking out at a client makes it the shorter client day. */
  atClient?: { endsAt: number; endText: string; halfDayAt: number; halfDayText: string } | null;
};

/** The device clock, read only when a button is pressed (the server re-checks with its own clock). */
const clockNow = () => Date.now();
const mins = (ms: number) => Math.max(1, Math.round(ms / 60000));
const dur = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);

/**
 * Mark in / mark out (office rules 1–2). The map location is required: without it the button
 * explains how to allow it instead of marking. The work location (office / client office /
 * client visit) is recorded with the time. Location is read once, only when the button is pressed.
 */
export function MarkCard({ action, kind, showLateReason, labels, clients, defaultLocation, defaultPlace, warning, firmStart = "09:30", photo = "OPTIONAL", early, team = "STANDARD" }: {
  action: Act;
  kind: "in" | "out";
  showLateReason: boolean;
  labels: Record<Location, string>;
  clients: PlaceClient[];
  /** The firm's office start, shown when the client has no opening time of its own. */
  firmStart?: string;
  /** Selfie at attendance (Settings): OFF hides it, REQUIRED asks for it (tracker S.No. 94). */
  photo?: string;
  defaultLocation?: Location | null;
  defaultPlace?: string | null;
  /** Shown above the button, e.g. "Leaving before 17:30 counts as a half day". */
  warning?: string | null;
  /** Mark out only: the day's end, so marking out before it asks first. */
  early?: EarlyInfo | null;
  /** The person's team (2 Dec 2026): the backend team keeps office hours at a client too. */
  team?: string;
}) {
  const viewOnly = useViewOnly();
  // The "leaving before your day ends?" dialog: opened by the page's own check, or by the server's.
  const [ask, setAsk] = useState<{ at: number; serverText?: string } | null>(null);
  // A question from the server (marking out before the day's end) opens the dialog instead of a toast.
  // "Yes, mark out" was pressed: sent with the next submit (a ref, so no re-render can reset it).
  const leaveConfirmed = useRef(false);
  const [, formAction, pending] = useActionState(async (prev: FormState, fd: FormData) => {
    if (leaveConfirmed.current) fd.set("confirmEarly", "on");
    const r = await action(prev, fd);
    leaveConfirmed.current = false;
    if (r.confirm) setAsk({ at: clockNow(), serverText: r.confirm });
    // Announced here, not in an effect: after a mark the step closes and this form leaves the page.
    else if (r.message) toast(r.message, r.ok === false ? "error" : "success");
    return r;
  }, {});
  const formRef = useRef<HTMLFormElement>(null);
  const onSubmit = useSubmitWithoutReset(formAction);
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const [where, setWhere] = useState<Location | "">(defaultLocation ?? (kind === "in" ? "" : "OFFICE"));
  const id = useId();
  // The day's end for the place chosen at mark-out (a client place can mean the shorter client day).
  const dayEnd = early ? (where && where !== "OFFICE" && early.atClient ? { ...early, ...early.atClient } : early) : null;

  function setConfirmEarly(on: boolean) {
    leaveConfirmed.current = on;
  }

  /** The button: checks the form, asks before an early mark-out, then reads the location and sends. */
  function press() {
    if (!validate()) return;
    const t = clockNow();
    if (kind === "out" && dayEnd && t < dayEnd.endsAt) { setConfirmEarly(false); setAsk({ at: t }); return; }
    submitWithLocation();
  }

  function confirmLeave() {
    setAsk(null);
    setConfirmEarly(true);
    submitWithLocation();
  }

  function validate() {
    const form = formRef.current;
    if (!form) return false;
    setLocError(null);
    if (!where) {
      setLocError(kind === "in" ? "Choose where you are working today." : "Choose where you are marking out from.");
      return false;
    }
    if (photo === "REQUIRED" && !(form.elements.namedItem("photo") as HTMLInputElement | null)?.files?.length) {
      setLocError("Take a live photo (selfie) first: it is required for attendance.");
      return false;
    }
    if (where !== "OFFICE" && !(form.elements.namedItem("workPlace") as HTMLInputElement).value.trim()) {
      setLocError(where === "CLIENT_OFFICE" ? "Enter the client whose office you are at." : "Enter the client you are visiting.");
      return false;
    }
    return true;
  }

  function submitWithLocation() {
    const form = formRef.current;
    if (!form) return;
    if (!("geolocation" in navigator)) {
      setLocError("This device or browser cannot share its location, and attendance needs the map location. Use your phone's browser instead.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        (form.elements.namedItem("latitude") as HTMLInputElement).value = pos.coords.latitude.toFixed(6);
        (form.elements.namedItem("longitude") as HTMLInputElement).value = pos.coords.longitude.toFixed(6);
        (form.elements.namedItem("accuracy") as HTMLInputElement).value = String(Math.round(pos.coords.accuracy ?? 0));
        setLocating(false);
        form.requestSubmit();
      },
      (err) => {
        setLocating(false);
        setLocError(
          err.code === err.PERMISSION_DENIED
            ? "Location is blocked for this site. Allow it (tap the lock or ⓘ icon next to the address, then Location → Allow) and press the button again. Attendance without the map location is not considered."
            : "Your location could not be found. Turn on location (GPS) on your phone, move near a window if indoors, and try again.",
        );
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  }

  if (viewOnly) return null;
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="latitude" />
      <input type="hidden" name="longitude" />
      <input type="hidden" name="accuracy" />
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">{kind === "in" ? "Where are you working today?" : "Where are you marking out from?"}</legend>
        {kind === "out" && <p className="-mt-1 mb-2 text-xs text-muted">Where you are now — it can be different from where you marked in.</p>}
        <div className="grid gap-2 sm:grid-cols-3">
          {(Object.keys(labels) as Location[]).map((k) => (
            <label key={k} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${where === k ? "border-ink bg-paper font-medium" : "border-line hover:border-ink/30"}`}>
              <input type="radio" name="workLocation" value={k} checked={where === k} onChange={() => setWhere(k)} className="accent-ink" />
              {labels[k]}
            </label>
          ))}
        </div>
      </fieldset>
      {where && where !== "OFFICE" && (
        // A new place starts empty; going back to the morning's place brings its client back.
        <ClientPlacePicker key={where} clients={clients} defaultValue={where === defaultLocation ? defaultPlace : null} label={where === "CLIENT_OFFICE" ? "Client office" : kind === "out" ? "Client you are at" : "Client you are visiting"} firmStart={firmStart}
          timing={kind === "out" ? "none" : team === "STANDARD" ? "office" : "client"} />
      )}
      {showLateReason && (
        <div>
          <label htmlFor={`${id}-late`} className="mb-1 block text-sm font-medium">Reason for late arrival</label>
          <input id={`${id}-late`} name="lateReason" className={inputCls} placeholder="Shown to your Team Lead" />
        </div>
      )}
      {photo !== "OFF" && (
        <div>
          <label htmlFor={`${id}-photo`} className="mb-1 block text-sm font-medium">Live photo (selfie){photo === "REQUIRED" ? "" : " (optional)"}</label>
          <input id={`${id}-photo`} name="photo" type="file" accept="image/*" capture="user" required={photo === "REQUIRED"} className="block w-full text-sm file:mr-3 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm file:transition-colors hover:file:bg-paper" />
        </div>
      )}
      {warning && <p className="rounded-lg border border-marigold/40 bg-warn-bg px-3 py-2 text-sm text-warn">{warning}</p>}
      {/* Check-in green, check-out red (tracker S.No. 93). */}
      <button type="button" onClick={press} disabled={pending || locating} className={buttonClass("primary", "md", `relative h-12 w-full px-6 text-base sm:w-auto ${kind === "in" ? "!bg-ok hover:!bg-ok/90" : "!bg-danger hover:!bg-danger/90"} !text-white`)}>
        <span className="relative grid size-5 place-items-center">
          {(locating || pending) && <span aria-hidden className="absolute inset-0 animate-ping rounded-full bg-marigold/60" />}
          <MapPin className="relative size-4" aria-hidden />
        </span>
        {locating ? "Getting location…" : pending ? "Saving…" : kind === "in" ? "Mark in" : "Mark out"}
      </button>
      <p className="text-xs text-muted">Your map location is required and saved only at this moment. Nothing is tracked in the background.</p>
      <p role="alert" aria-live="assertive" className={locError ? "rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger" : "sr-only"}>{locError}</p>
      {ask && <LeaveEarlyDialog at={ask.at} early={dayEnd} serverText={ask.serverText} onStay={() => { setAsk(null); setConfirmEarly(false); }} onLeave={confirmLeave} />}
    </form>
  );
}

/** "Leaving before your day ends?" — shown before an early mark-out; nothing is marked until "Yes, mark out". */
function LeaveEarlyDialog({ at, early, serverText, onStay, onLeave }: { at: number; early: EarlyInfo | null; serverText?: string; onStay: () => void; onLeave: () => void }) {
  const stayRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    stayRef.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onStay(); };
    document.addEventListener("keydown", key);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = prev; };
  }, [onStay]);
  const now = new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(early ? { timeZone: early.tz } : {}) });
  const left = early ? mins(early.endsAt - at) : null;
  const halfDay = early ? at < early.halfDayAt : false;
  // Rendered on the page body: the card around the form animates with a transform, which would trap a fixed overlay.
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center p-3 sm:items-center" role="alertdialog" aria-modal="true" aria-labelledby="leave-early-title" aria-describedby="leave-early-text">
      <button type="button" aria-label="Stay marked in" onClick={onStay} className="cv-panel-backdrop absolute inset-0 bg-night/45 backdrop-blur-[3px]" />
      <div className="app-rise relative w-full max-w-md overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_30px_80px_-20px_rgb(15_29_51/.6)]">
        <div className="h-1.5 bg-gradient-to-r from-marigold via-warn to-danger" aria-hidden />
        <div className="p-5 sm:p-6">
          <div className="flex items-start gap-4">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-warn-bg text-warn"><Clock4 className="size-6" aria-hidden /></span>
            <div className="min-w-0">
              <h2 id="leave-early-title" className="font-editorial text-xl leading-tight text-ink">Leaving before your day ends?</h2>
              <p id="leave-early-text" className="mt-1.5 text-sm text-muted">
                {early ? <>Your day ends at <strong className="text-ink">{early.endText}</strong>. It is <strong className="text-ink">{now}</strong> now — <strong className="text-ink">{dur(left!)}</strong> early.</> : serverText}
              </p>
            </div>
          </div>
          {early && (
            <ul className="mt-4 space-y-2 rounded-xl border border-line bg-paper/60 p-3 text-sm">
              {halfDay && <li className="flex gap-2 text-danger"><span aria-hidden>•</span><span>Before {early.halfDayText}, today counts as a <strong>half day</strong>.</span></li>}
              <li className="flex gap-2 text-ink"><span aria-hidden className="text-muted">•</span>
                <span>{early.permission === "APPROVED" ? <>Your Team Lead allowed you to leave{early.permissionAt ? ` at ${early.permissionAt}` : " early"} today.</> : early.permission === "PENDING" ? <>Your request to leave early is still waiting for your Team Lead.</> : early.permission === "REJECTED" ? <>Your request to leave early was <strong>not approved</strong>.</> : <>Leaving early needs your Team Lead&apos;s permission — none was asked for today.</>}</span>
              </li>
              <li className="flex gap-2 text-muted"><span aria-hidden>•</span><span>Once marked out, it cannot be undone for today.</span></li>
            </ul>
          )}
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button ref={stayRef} type="button" onClick={onStay} className={buttonClass("secondary", "md", "h-11")}>No, stay marked in</button>
            <button type="button" onClick={onLeave} className={buttonClass("primary", "md", "h-11 !bg-danger hover:!bg-danger/90 !text-white")}><LogOut className="size-4" aria-hidden /> Yes, mark out</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
