/**
 * Attendance geofence (client feedback 8 Dec 2026): attendance is marked only within the range of the place
 * chosen — the office, or the client's location (a client may have several). Pure: no I/O.
 */

export const GEOFENCE_MODES = { ENFORCE: "Block attendance outside the range", FLAG: "Allow, but flag it in the reports", OFF: "Off (no location check)" } as const;
export type GeofenceMode = keyof typeof GEOFENCE_MODES;
export const isGeofenceMode = (v: unknown): v is GeofenceMode => typeof v === "string" && v in GEOFENCE_MODES;

/** The device's own accuracy counts in the person's favour up to this many metres (GPS drift indoors). */
export const ACCURACY_ALLOWANCE_M = 100;

export type Point = { latitude: number; longitude: number };
export type Place = Point & { id: string; name: string; radiusM: number | null };

/** Great-circle distance in metres (haversine). */
export function distanceM(a: Point, b: Point): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

export type FenceCheck =
  | { status: "NONE" }
  | { status: "IN" | "OUT"; place: Place; distanceM: number; radiusM: number };

/**
 * Where a mark stands against the places it may be made at: the nearest place, its distance and whether
 * it is within that place's range (plus the device's accuracy, at most ACCURACY_ALLOWANCE_M).
 * "NONE" when there is no place with a location to check against.
 */
export function checkFence(at: Point, places: readonly Place[], defaultRadiusM: number, accuracyM?: number | null): FenceCheck {
  if (!places.length) return { status: "NONE" };
  const slack = Math.min(Math.max(0, accuracyM ?? 0), ACCURACY_ALLOWANCE_M);
  let best: { place: Place; distanceM: number; radiusM: number; inside: boolean } | null = null;
  for (const p of places) {
    const d = distanceM(at, p);
    const r = p.radiusM ?? defaultRadiusM;
    const inside = d <= r + slack;
    // Prefer a place the mark is inside; otherwise the nearest (by how far outside its range).
    if (!best || (inside && !best.inside) || (inside === best.inside && d - r < best.distanceM - best.radiusM)) best = { place: p, distanceM: d, radiusM: r, inside };
  }
  return { status: best!.inside ? "IN" : "OUT", place: best!.place, distanceM: best!.distanceM, radiusM: best!.radiusM };
}

/** "45 m" / "2.3 km". */
export function distanceText(m: number | null | undefined): string {
  if (m == null) return "—";
  return m < 1000 ? `${m} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;
}

/** A Google Maps link for a point (no API key needed). */
export function mapLink(latitude: number, longitude: number): string {
  return `https://www.google.com/maps?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`;
}

/**
 * Coordinates from what an administrator pastes: "28.6519, 77.1407", or a Google Maps link
 * (…/@28.6519,77.1407,17z, …?q=28.6519,77.1407, …!3d28.6519!4d77.1407). Null when none is found.
 */
export function parseCoordinates(input: string): Point | null {
  const s = decodeURIComponent(input.trim());
  const ok = (lat: number, lon: number) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
  const pick = (re: RegExp) => {
    const m = s.match(re);
    if (!m) return null;
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    return ok(lat, lon) ? { latitude: lat, longitude: lon } : null;
  };
  return (
    pick(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ??
    pick(/[?&](?:q|query|ll|destination)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) ??
    pick(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/) ??
    pick(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/)
  );
}

/** The message shown when a mark is outside the range and the firm blocks it. */
export function outsideMessage(what: string, c: Extract<FenceCheck, { status: "IN" | "OUT" }>, accuracyM?: number | null): string {
  const approx = accuracyM && accuracyM > ACCURACY_ALLOWANCE_M ? ` Your device gives only an approximate location (±${distanceText(Math.round(accuracyM))}): turn on GPS / precise location, or use your phone.` : "";
  return `You are ${distanceText(c.distanceM)} from ${c.place.name}; ${what} is allowed only within ${distanceText(c.radiusM)} of it.${approx} If you are at a different place, choose that place; if the place's location is wrong, ask the administrator to correct it.`;
}
