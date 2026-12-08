"use client";

import { useRef, useState } from "react";
import { Crosshair, MapPin } from "lucide-react";
import { ActionForm, SubmitButton, TextField, type FormState } from "@/components/form";
import { ActionButton } from "@/components/action-button";
import { buttonClass } from "@/components/ui";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type Place = { id: string; name: string; address: string | null; latitude: number; longitude: number; radiusM: number | null };

const mapLink = (lat: number, lon: number) => `https://www.google.com/maps?q=${lat.toFixed(6)},${lon.toFixed(6)}`;

/**
 * Where attendance may be marked (geofence, client 8 Dec 2026): the office's or one client's locations,
 * each with a range. A location is set by standing there and pressing "My current location", or by
 * pasting a Google Maps link / "lat, long".
 */
export function GeoPlaces({ places, defaultRadiusM, canEdit, saveAction, removeAction, noun }: {
  places: Place[]; defaultRadiusM: number; canEdit: boolean; saveAction: Act; removeAction: (id: string) => Promise<FormState>; noun: string;
}) {
  return (
    <div className="space-y-3">
      {places.length === 0 ? (
        <p className="text-sm text-muted">No location set{canEdit ? ` — attendance at ${noun} is not checked against a location until one is added.` : "."}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line text-sm" aria-label="Locations">
          {places.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <MapPin className="size-4 shrink-0 text-brand-700" aria-hidden />
              <span className="min-w-40 flex-1">
                <span className="block font-medium text-ink">{p.name}</span>
                <span className="block text-xs text-muted">{p.address ? `${p.address} · ` : ""}Range {p.radiusM ?? defaultRadiusM} m{p.radiusM ? "" : " (default)"}</span>
              </span>
              <a href={mapLink(p.latitude, p.longitude)} target="_blank" rel="noreferrer" className="text-xs font-medium text-brand-700 hover:underline">Open map</a>
              {canEdit && <ActionButton variant="ghost" action={() => removeAction(p.id)} confirm={`Remove the location “${p.name}”?`}>Remove</ActionButton>}
            </li>
          ))}
        </ul>
      )}
      {canEdit && <AddPlace action={saveAction} defaultRadiusM={defaultRadiusM} />}
    </div>
  );
}

function AddPlace({ action, defaultRadiusM }: { action: Act; defaultRadiusM: number }) {
  const coords = useRef<HTMLInputElement>(null);
  const [locating, setLocating] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  function here() {
    setNote(null);
    if (!("geolocation" in navigator)) return setNote("This browser cannot give its location; paste a Google Maps link instead.");
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        if (coords.current) coords.current.value = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
        setNote(`Location found (accuracy about ${Math.round(pos.coords.accuracy)} m).${pos.coords.accuracy > 100 ? " That is not precise: use a phone with GPS on, or paste the Google Maps link." : ""}`);
      },
      () => { setLocating(false); setNote("Location not available. Allow location for this site, or paste a Google Maps link."); },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  }
  return (
    <details className="rounded-lg border border-line p-3">
      <summary className="cursor-pointer text-sm font-medium text-brand-700">+ Add a location</summary>
      <ActionForm action={action} resetOnSuccess className="mt-3 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Name" name="name" required placeholder="e.g. Head office, Naraina, Rohini branch" />
          <TextField label="Address" name="address" placeholder="As on the letterhead (optional)" />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="geo-coordinates">Location on the map <span className="text-danger">*</span></label>
          <div className="flex flex-wrap gap-2">
            <input ref={coords} id="geo-coordinates" name="coordinates" required placeholder="Google Maps link, or 28.6519, 77.1407" className="h-10 min-w-60 flex-1 rounded-md border border-line bg-surface px-3 text-sm" />
            <button type="button" onClick={here} disabled={locating} className={buttonClass("secondary", "md")}><Crosshair className="size-4" aria-hidden />{locating ? "Finding…" : "My current location"}</button>
          </div>
          <p className="mt-1 text-xs text-muted">{note ?? "Stand at the place and press “My current location”, or open the place in Google Maps and paste its link."}</p>
        </div>
        <TextField label="Range (metres)" name="radiusM" type="number" min={25} max={5000} placeholder={String(defaultRadiusM)} hint={`Blank = the firm's default (${defaultRadiusM} m)`} className="max-w-48" />
        <SubmitButton>Add location</SubmitButton>
      </ActionForm>
    </details>
  );
}
