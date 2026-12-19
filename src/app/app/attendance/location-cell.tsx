import { distanceText, mapLink } from "@/lib/domain/geofence";

// Attendance location (tracker S.No. 176, 8 Dec 2026): the map location of every mark — in, lunch, out —
// with how far it was from the place chosen and whether it was inside its range.

type Dec = { toString(): string } | null | undefined;
const n = (d: Dec) => (d == null ? null : Number(d.toString()));

function Point({ label, lat, lng, fence, distanceM, place, address }: { label: string; lat: Dec; lng: Dec; fence?: string | null; distanceM?: number | null; place?: string | null; address?: string | null }) {
  const la = n(lat);
  const lo = n(lng);
  if (la == null || lo == null) return null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="text-muted">{label}:</span>
      {/* The street address (tracker S.No. 194), filled in a moment after the mark. */}
      <span className="max-w-64 truncate text-ink" title={address ?? undefined}>{address ?? <span className="text-muted">address loading…</span>}</span>
      <a href={mapLink(la, lo)} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-700 hover:underline">Map</a>
      {fence === "IN" && <span className="rounded bg-ok-bg px-1 text-[10px] font-medium text-ok" title={place ?? undefined}>At {place ?? "place"} · {distanceText(distanceM)}</span>}
      {fence === "OUT" && <span className="rounded bg-danger-bg px-1 text-[10px] font-medium text-danger" title={place ?? undefined}>Outside · {distanceText(distanceM)} from {place ?? "the place"}</span>}
      {fence === "PASS" && <span className="rounded bg-info-bg px-1 text-[10px] font-medium text-info" title={place ?? undefined}>Allowed once by admin{distanceM != null ? ` · ${distanceText(distanceM)} from ${place ?? "the place"}` : ""}</span>}
    </span>
  );
}

export type LocatedRecord = {
  timeInLatitude: Dec; timeInLongitude: Dec; timeInFence: string | null; timeInDistanceM: number | null; timeInPlaceName: string | null;
  timeOutLatitude: Dec; timeOutLongitude: Dec; timeOutFence: string | null; timeOutDistanceM: number | null; timeOutPlaceName: string | null;
  lunchOutLatitude: Dec; lunchOutLongitude: Dec; lunchInLatitude: Dec; lunchInLongitude: Dec;
  timeInAddress?: string | null; lunchOutAddress?: string | null; lunchInAddress?: string | null; timeOutAddress?: string | null;
  timeIn: Date | null;
};

export function LocationCell({ r }: { r: LocatedRecord }) {
  const any = [r.timeInLatitude, r.timeOutLatitude, r.lunchOutLatitude, r.lunchInLatitude].some((x) => x != null);
  if (!any) return r.timeIn ? <span className="rounded bg-danger-bg px-1 text-[10px] font-medium text-danger">No map</span> : <>—</>;
  return (
    <span className="block space-y-0.5 text-xs">
      <Point label="In" lat={r.timeInLatitude} lng={r.timeInLongitude} fence={r.timeInFence} distanceM={r.timeInDistanceM} place={r.timeInPlaceName} address={r.timeInAddress} />
      <Point label="Lunch" lat={r.lunchOutLatitude} lng={r.lunchOutLongitude} address={r.lunchOutAddress} />
      <Point label="Back" lat={r.lunchInLatitude} lng={r.lunchInLongitude} address={r.lunchInAddress} />
      <Point label="Out" lat={r.timeOutLatitude} lng={r.timeOutLongitude} fence={r.timeOutFence} distanceM={r.timeOutDistanceM} place={r.timeOutPlaceName} address={r.timeOutAddress} />
    </span>
  );
}

/** A client check-in / check-out's place check, for the visits list. */
export function VisitFence({ fence, distanceM, lat, lng, address }: { fence: string | null; distanceM: number | null; lat: Dec; lng: Dec; address?: string | null }) {
  const la = n(lat);
  const lo = n(lng);
  return (
    <>
      {address && <span className="mr-1 text-ink">{address}</span>}
      {la != null && lo != null && <a href={mapLink(la, lo)} target="_blank" rel="noopener noreferrer" className="text-brand-700 hover:underline">map</a>}
      {fence === "OUT" && <span className="ml-1 rounded bg-danger-bg px-1 text-[10px] font-medium text-danger">outside · {distanceText(distanceM)}</span>}
      {fence === "PASS" && <span className="ml-1 rounded bg-info-bg px-1 text-[10px] font-medium text-info">allowed once by admin</span>}
    </>
  );
}
