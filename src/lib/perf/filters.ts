// Dimension filters of the second Daily Performance Report (/new/dashboard2): Staff, Client, Service,
// Department and Work Type. Plain code, used by the page, the filter bar, the print page and the API.
//   Staff / Department → every figure (hours, tasks, attendance, approvals, penalties) of those people
//   Client / Service / Work Type → hours booked, tasks, engagements and pending work of that client /
//   service / type of work (attendance, approvals and penalties are about people, so they do not change)

import type { PeriodKey } from "./period";

export type Filters = { staff?: string; client?: string; service?: string; dept?: string; work?: string };
export const FILTER_KEYS = ["staff", "client", "service", "dept", "work"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

/** The service groups every timesheet entry, task and engagement is placed in (see serviceGroup in compute.ts). */
export const SERVICE_GROUPS = ["GST", "TDS / TCS", "Income Tax", "Audit", "ROC / MCA", "Payroll (ESI/EPF)", "MSME", "DSC / PAN / TAN", "Accounts", "Others"] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads and checks the filters of a query string (anything malformed is ignored). */
export function parseFilters(get: (k: FilterKey) => string | null | undefined): Filters {
  const f: Filters = {};
  const staff = get("staff");
  const client = get("client");
  const dept = get("dept");
  const service = get("service");
  const work = get("work");
  if (staff && UUID.test(staff)) f.staff = staff;
  if (client && UUID.test(client)) f.client = client;
  if (dept && UUID.test(dept)) f.dept = dept;
  if (service && (SERVICE_GROUPS as readonly string[]).includes(service)) f.service = service;
  if (work && work.trim() && work.length <= 120) f.work = work.trim();
  return f;
}

export const hasFilters = (f: Filters | undefined) => !!f && FILTER_KEYS.some((k) => !!f[k]);

/** Adds the filters to a query string. */
export function setFilters(q: URLSearchParams, f: Filters | undefined) {
  for (const k of FILTER_KEYS) if (f?.[k]) q.set(k, f[k]!);
  return q;
}

/** A stable text of the filters (cache keys, signed print links). */
export const filtersKey = (f: Filters | undefined) => FILTER_KEYS.map((k) => `${k}=${f?.[k] ?? ""}`).join("&");

/** Where the dashboard is: period, filters, page and view (1 = /new/dashboard by dimension, 2 = /new/dashboard2; default 2). */
export type Dash2State = { period: PeriodKey; from?: string; to?: string; f: Filters; page: 1 | 2 | 3; view?: 1 | 2 };
/** The two dashboard views (client, 17 Dec 2026): View 1 (default) by dimension, View 2 the two-page report with the AI report. */
export const VIEW_PATHS = { 1: "/new/dashboard", 2: "/new/dashboard2" } as const;
/** Pages of each view. */
export const VIEW_PAGES = { 1: 2, 2: 3 } as const;
/** The query string of /new/dashboard2 (links, Ask AI, PDF). */
export function dash2Query(p: Dash2State, withPage = true) {
  const q = new URLSearchParams();
  if (p.period !== "today") q.set("period", p.period);
  if (p.period === "custom" && p.from && p.to) { q.set("from", p.from); q.set("to", p.to); }
  for (const k of FILTER_KEYS) if (p.f[k]) q.set(k, p.f[k]!);
  if (withPage && p.page > 1) q.set("page", String(p.page));
  return q.toString();
}
