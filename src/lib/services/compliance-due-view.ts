import "server-only";
import { addDays, dateOnly, todayDateOnly, toIsoDate } from "@/lib/dates";
import type { AppContext } from "@/lib/session";
import { agendaBetween, agendaOverdue, type AgendaFilters, type AgendaItem, type AgendaStatus } from "./compliance-agenda";

// Filters of the Compliance due dates page (and its Excel export).

export const DUE_WINDOWS = [7, 15, 30, 60, 90] as const;
const STATUSES: AgendaStatus[] = ["overdue", "open", "upcoming", "no_date", "done"];
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const uuid = (v: string) => (/^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
const isoOk = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");

export type DueView = { view: "overdue" | "upcoming" | "calendar"; days: number; from: string; to: string; dept: string; item: string; client: string; q: string; status: AgendaStatus | ""; cal: string };

export function parseDueView(sp: Record<string, unknown>): DueView {
  const days = Number(str(sp.days));
  const view = str(sp.view);
  const status = str(sp.status) as AgendaStatus;
  return {
    view: view === "overdue" || view === "calendar" ? view : "upcoming",
    days: (DUE_WINDOWS as readonly number[]).includes(days) ? days : 30,
    from: isoOk(str(sp.from)), to: isoOk(str(sp.to)),
    dept: str(sp.dept).slice(0, 60), item: uuid(str(sp.item)) ?? "", client: uuid(str(sp.client)) ?? "", q: str(sp.q).slice(0, 80),
    status: STATUSES.includes(status) ? status : "", cal: /^\d{4}-\d{2}$/.test(str(sp.cal)) ? str(sp.cal) : "",
  };
}

export function dueQuery(v: DueView, extra: Partial<Record<keyof DueView, string>> = {}) {
  const m = { ...v, days: String(v.days), ...extra } as Record<string, string>;
  const p = new URLSearchParams();
  for (const [k, val] of Object.entries(m)) if (val && !(k === "days" && val === "30") && !(k === "view" && val === "upcoming")) p.set(k, val);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** Rows for the Overdue / Upcoming views. */
export async function dueRows(ctx: AppContext, v: DueView): Promise<{ rows: AgendaItem[]; from: string; to: string }> {
  const f: AgendaFilters = { department: v.dept || undefined, itemId: v.item || undefined, clientId: v.client || undefined, q: v.q || undefined };
  const today = todayDateOnly(ctx.organization.timezone);
  if (v.view === "overdue") {
    const rows = await agendaOverdue(ctx, f);
    return { rows: v.status ? rows.filter((r) => r.status === v.status) : rows, from: "", to: toIsoDate(today) };
  }
  const from = v.from ? dateOnly(v.from) : today;
  const to = v.to ? dateOnly(v.to) : addDays(today, v.days);
  const rows = await agendaBetween(ctx, from, to < from ? from : to, f);
  return { rows: v.status ? rows.filter((r) => r.status === v.status) : rows, from: toIsoDate(from), to: toIsoDate(to < from ? from : to) };
}
