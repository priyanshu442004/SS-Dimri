/** "Plot 12, Naraina Industrial Area Phase 1, New Delhi 110028" from Nominatim's address parts. */
export function shortAddress(a: Record<string, string> | undefined, displayName?: string): string | null {
  if (!a) return displayName ?? null;
  const city = a.city ?? a.town ?? a.village ?? a.city_district ?? a.county;
  // "Delhi 110028", not "Delhi, Delhi 110028".
  const state = [a.state, a.postcode].filter(Boolean).join(" ");
  const parts = [
    [a.house_number, a.building ?? a.amenity ?? a.office ?? a.shop].filter(Boolean).join(" "),
    a.road ?? a.pedestrian ?? a.footway,
    a.neighbourhood ?? a.quarter,
    a.suburb ?? a.residential ?? a.industrial,
    a.state && city?.trim() === a.state.trim() ? undefined : city,
    state,
  ].map((x) => (x ?? "").trim()).filter(Boolean);
  const uniq = parts.filter((p, i) => parts.indexOf(p) === i);
  return uniq.length ? uniq.join(", ").slice(0, 300) : displayName?.slice(0, 300) ?? null;
}
