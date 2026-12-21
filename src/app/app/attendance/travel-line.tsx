import { Navigation } from "lucide-react";
import { formatTime, minutesToHhmm } from "@/lib/dates";
import type { TravelLeg } from "@/lib/domain/travel";

/** One journey between two places: "Travel: Client A → Client B · 11:05 – 11:40 · 0:35". */
export function LegLine({ leg: l, tz }: { leg: TravelLeg; tz: string }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
      <Navigation className="size-3.5 text-info" aria-hidden />
      <span>Travel: {l.from} → {l.to}</span>
      <span className="text-xs">
        {formatTime(l.start, tz)} – {l.end ? formatTime(l.end, tz) : "now"} · <strong className="text-ink">{minutesToHhmm(l.minutes)}</strong>
        {l.waitMinutes > 0 && ` · waited ${minutesToHhmm(l.waitMinutes)} before check-in`}
        {!l.recorded && " · from check-out to next check-in"}
      </span>
    </li>
  );
}
