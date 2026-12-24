import "server-only";
import { addDays, toIsoDate, todayDateOnly } from "@/lib/dates";
import { isUuid, listParam } from "@/lib/list-params";
import type { ObservationReportFilters } from "./observations";

/** Filters of the observation report from the address, the same for the page and its Excel file. Default: open ones of the last year. */
export function observationFilters(sp: Record<string, string | string[] | undefined>, tz: string): ObservationReportFilters {
  const iso = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const today = todayDateOnly(tz);
  const a = iso(sp.from) ?? toIsoDate(addDays(today, -365));
  const b = iso(sp.to) ?? toIsoDate(today);
  return { from: a <= b ? a : b, to: a <= b ? b : a, state: sp.state === "closed" ? "closed" : sp.state === "all" ? "all" : "open", clients: listParam(sp.client, isUuid), people: listParam(sp.person, isUuid) };
}
