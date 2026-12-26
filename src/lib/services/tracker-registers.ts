import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { addDays, dateOnly, formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { resolveComplianceTeam } from "@/lib/domain/compliance-team";
import { automaticWithoutDate, fyLabel } from "@/lib/domain/compliance-schedule";
import { workflowFor } from "@/lib/domain/compliance-workflows";
import { gstState } from "@/lib/domain/gst-state";
import { GST_TYPES, isGstType } from "@/lib/domain/gst-type";
import {
  advanceTax, cleanValues, currentQuarter, dayOf, daysLeft, dueRange, einvoiceCheck, ENTRY_STATUSES, entryFields, entryStatus, eVerifyAlert, fyOf, GST_RETURNS, has, iecStatus, inr, isEntryStatus, isFiled, isFiledAny, ITR_CODES, referenceLabel, referenceProblem,
  itOutstanding, lateDays, monthText, needsReason, num, PERIODICITY, refundAhead, refundAlerts, refundStatus, registerOf, registerOfCode, stageOfStatus, statusOf, TDS_FORM, tdsOutstanding, valuesOf, TRUSTREG_FIELDS, yearText, YEARLY_GST,
  type Alert, type EntryStatus, type RegisterDef, type Tone, type Values,
} from "@/lib/domain/tracker-registers";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { setApplicable } from "./client-compliances";
import { clientScope } from "./clients";
import { createTasksFor, teamsOf, type MissingPick } from "./compliance-autotasks";
import { loadRules, type EffectiveRule } from "./compliance-rules";
import { loginInfo, mayRevealFor, type LoginInfo } from "./portal-logins";
import { markPlanLines, taskScope } from "./tasks";
import { clientNameWhere } from "./text-search";
import { missingRows } from "./trackers";

// Tracker registers (S.No. 212–228): the rows of one register for a period, with coordinator from the Team
// Allocation, the masked login, days left and the one status list; and saving a row. The columns, statuses and
// calculations are in domain/tracker-registers.ts.

type Person = { id: string; name: string };
/** What a row is saved to: a return, a line, the line of a client (made on first save), or a return whose task is not made yet. */
export type RowTarget = { e: string } | { r: string } | { c: string; reg: string; p: string; l: string } | { pick: MissingPick };
export type RegCell = { text: string; tone?: Tone; sub?: string };
export type RegStage = { n: number; name: string; done: boolean; on: string | null; by: string | null };
export type RegRow = {
  key: string; clientId: string; client: string; idNo: string | null; state: string | null; regType: string | null;
  coordinator: Person | null; lead: Person | null; checker: Person | null; login: LoginInfo | null; reveal: boolean;
  returnName: string; code: string | null; period: string; periodicity: string | null; internalDue: Date | null; due: Date | null; daysLeft: number | null; late: number;
  status: string; reason: string | null; filedOn: Date | null; reference: string | null; remark: string | null; stage: string | null;
  cells: RegCell[]; alerts: { text: string; tone: Tone }[]; stages: RegStage[]; taskId: string | null; taskOpen: boolean; stageNo: number; target: RowTarget; values: Values; nextAction: string | null; nextActionOn: Date | null;
};
export type RegFilters = { reg: string; ret?: string; period?: string; lead?: string; coord?: string; status?: string; state?: string; overdue?: boolean; q?: string };

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
const d = (v: unknown) => { const x = dayOf(v); return x ? formatDate(x) : "—"; };
const money = (v: unknown) => (has(v) ? inr(num(v)) : "—");
const isMonth = (s: string | undefined) => !!s && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

export function hrefOfTarget(t: RowTarget): string {
  const q = "e" in t ? { e: t.e } : "r" in t ? { r: t.r } : "c" in t ? { c: t.c, reg: t.reg, p: t.p, l: t.l } : { pc: t.pick.clientId, pi: t.pick.itemId, pk: t.pick.key };
  return `/app/trackers/row?${new URLSearchParams(q as unknown as Record<string, string>).toString()}`;
}

/** The period shown when none is chosen, and the choices of the drop-down. */
export function periodOf(reg: RegisterDef, value: string | undefined, today: Date, ret?: string): { kind: "month" | "quarter" | "year" | "none"; value: string; options: { value: string; label: string }[] } {
  const y = fyOf(today);
  const kind = reg.key === "gst" && ret && YEARLY_GST.has(ret) ? "year" : reg.period;
  if (kind === "month") {
    // The e-invoice check is made for the month before; the returns are chosen by the month they fall due in.
    const now = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - (reg.key === "einvoice" ? 1 : 0), 1));
    return { kind, value: isMonth(value) ? value! : toIsoDate(now).slice(0, 7), options: [] };
  }
  if (kind === "quarter") {
    const options = [y + 1, y, y - 1, y - 2].flatMap((yr) => [4, 3, 2, 1].map((q) => ({ value: `${yr}-Q${q}`, label: `Q${q} ${yearText(yr)} (${["Apr–Jun", "Jul–Sep", "Oct–Dec", "Jan–Mar"][q - 1]})` }))).filter((o) => o.value <= `${y}-Q4`);
    return { kind, value: options.some((o) => o.value === value) ? value! : currentQuarter(today), options };
  }
  if (kind === "year") {
    const options = [y + 1, y, y - 1, y - 2, y - 3].map((yr) => ({ value: String(yr), label: `${reg.key === "itr" || reg.key === "audit" ? "AY" : "FY"} ${yearText(yr)}` }));
    // From January the LUT to renew is the next year's.
    const dflt = reg.key === "lut" && today.getUTCMonth() < 3 ? y + 1 : y;
    return { kind, value: options.some((o) => o.value === value) ? value! : String(dflt), options };
  }
  return { kind: "none", value: "", options: [] };
}

/** Client particulars every register shows; the coordinator is worked out for the register's department. */
async function clientFacts(ctx: AppContext, ids: string[], department: string, portal: RegisterDef["portal"]) {
  const unique = [...new Set(ids)];
  const today = todayDateOnly(ctx.organization.timezone);
  const [clients, teams, logins, reveal] = await Promise.all([
    prisma.client.findMany({ where: { id: { in: unique } }, select: { id: true, tradeName: true, pan: true, tan: true, state: true, gstRegistrationType: true, gstRegistrations: { orderBy: { createdAt: "asc" }, select: { gstin: true, state: true } } } }),
    teamsOf(ctx.organization.id, unique, today), loginInfo(unique, [portal]), mayRevealFor(ctx, unique),
  ]);
  const people = new Map<string, string>();
  const teamOf = new Map(unique.map((id) => {
    const alloc = teams.get(id) ?? [];
    const t = alloc.length ? resolveComplianceTeam(alloc, department, {}) : null;
    const lead = t?.makerId ? alloc.find((a) => a.employeeId === t.makerId)?.teamLeaderEmployeeId ?? t.reviewerId : null;
    return [id, { maker: t?.makerId ?? null, lead, checker: t?.checkerId ?? null }];
  }));
  const wanted = [...new Set([...teamOf.values()].flatMap((t) => [t.maker, t.lead, t.checker]).filter((x): x is string => !!x))];
  for (const e of wanted.length ? await prisma.employee.findMany({ where: { id: { in: wanted } }, select: { id: true, firstName: true, lastName: true } }) : []) people.set(e.id, nameOf(e));
  const person = (id: string | null) => (id && people.has(id) ? { id, name: people.get(id)! } : null);
  return new Map(clients.map((c) => {
    const t = teamOf.get(c.id)!, gstin = c.gstRegistrations[0]?.gstin ?? null;
    return [c.id, {
      clientId: c.id, client: c.tradeName, pan: c.pan, tan: c.tan, gstin, state: c.gstRegistrations[0]?.state ?? (gstin ? gstState(gstin) : null) ?? c.state,
      regType: c.gstRegistrationType && isGstType(c.gstRegistrationType) ? GST_TYPES[c.gstRegistrationType] : null,
      coordinator: person(t.maker), lead: person(t.lead), checker: person(t.checker), login: logins.get(c.id)?.[portal] ?? null, reveal: reveal.has(c.id),
    }];
  }));
}
type Facts = NonNullable<ReturnType<Awaited<ReturnType<typeof clientFacts>>["get"]>>;

const base = (reg: RegisterDef, c: Facts) => ({
  clientId: c.clientId, client: c.client, idNo: reg.idLabel === "GSTIN" ? c.gstin : reg.idLabel === "TAN" ? c.tan : c.pan, state: c.state, regType: c.regType,
  coordinator: c.coordinator, lead: c.lead, checker: c.checker, login: c.login, reveal: c.reveal,
  code: null as string | null, periodicity: null as string | null, internalDue: null as Date | null, due: null as Date | null, daysLeft: null as number | null, late: 0, reason: null as string | null, filedOn: null as Date | null, reference: null as string | null, remark: null as string | null, stage: null as string | null,
  alerts: [] as RegRow["alerts"], stages: [] as RegStage[], taskId: null as string | null, taskOpen: false, stageNo: 0, nextAction: null as string | null, nextActionOn: null as Date | null,
});
const alertsOf = (a: (Alert | null)[]) => a.filter((x): x is Alert => !!x).map((x) => ({ text: x.text, tone: x.tone }));

const ENTRY_SELECT = {
  id: true, clientId: true, complianceItemId: true, periodKey: true, periodLabel: true, dueDate: true, internalDueDate: true, filingReference: true, filedOn: true, actionTaken: true, actionTakenOn: true, remarks: true, trackStatus: true, holdReason: true, trackerValues: true,
  item: { select: { code: true, name: true, workflowCode: true } },
  task: { select: { id: true, status: true, stageNo: true, workflowCode: true } },
} satisfies Prisma.ComplianceEntrySelect;
type EntryRow = Prisma.ComplianceEntryGetPayload<{ select: typeof ENTRY_SELECT }>;

const statusOfEntry = (e: EntryRow) => entryStatus({ trackStatus: e.trackStatus, workflowCode: e.task?.workflowCode ?? e.item?.workflowCode ?? null, stageNo: e.task?.stageNo ?? 0, taskStatus: e.task?.status ?? (e.actionTaken ? "COMPLETED" : null), filedOn: e.filedOn, reference: e.filingReference, code: e.item?.code });
export const entryVisible = (ctx: AppContext): Prisma.ComplianceEntryWhereInput => ({ OR: [{ client: clientScope(ctx) }, { task: taskScope(ctx) }] });

/** Entries of these compliances due in the range, as the person may see them, plus the periods with no task yet. */
async function entryRows(ctx: AppContext, reg: RegisterDef, codes: string[], range: { from: Date; to: Date }, clientQ: Prisma.ClientWhereInput | null, rules: Map<string, EffectiveRule>, today: Date): Promise<RegRow[]> {
  const ruleOf = [...rules.values()].filter((r) => r.code && codes.includes(r.code) && !r.isFirmOnly);
  const itemIds = ruleOf.map((r) => r.itemId);
  if (!itemIds.length) return [];
  const [entries, missing] = await Promise.all([
    prisma.complianceEntry.findMany({
      where: { AND: [{ organizationId: ctx.organization.id, clientId: { not: null }, complianceItemId: { in: itemIds }, dueDate: { gte: range.from, lte: range.to } }, entryVisible(ctx), clientQ ? { client: clientQ } : {}] },
      orderBy: { dueDate: "asc" }, take: 3000, select: ENTRY_SELECT,
    }),
    missingRows(ctx, { rules: ruleOf.map((r) => ({ itemId: r.itemId, workflowCode: r.workflowCode })), codes: [...new Set(ruleOf.map((r) => r.workflowCode).filter((x): x is string => !!x))], range, clientQ, tasks: [] }),
  ]);
  const facts = await clientFacts(ctx, [...entries.map((e) => e.clientId!), ...missing.map((m) => m.clientId!)], reg.department, reg.portal);
  const rows: RegRow[] = [];
  for (const e of entries) {
    const c = facts.get(e.clientId!);
    if (!c) continue;
    const status = statusOfEntry(e), v = valuesOf(e.trackerValues), code = e.item?.code ?? null;
    const wf = workflowFor(e.task?.workflowCode ?? e.item?.workflowCode);
    const filedOn = e.filedOn ?? (isFiledAny(status) ? e.actionTakenOn : null);
    const n = e.task?.stageNo ?? 0;
    rows.push({
      ...base(reg, c), key: e.id, returnName: e.item?.name ?? "", code, period: e.periodLabel ?? formatDate(e.dueDate), periodicity: code ? PERIODICITY[code] ?? (reg.key === "gst" ? "Monthly" : null) : null,
      internalDue: e.internalDueDate, due: e.dueDate, daysLeft: daysLeft(e.dueDate, today, status), late: lateDays(e.dueDate, filedOn), status, reason: e.holdReason, filedOn, reference: e.filingReference, remark: e.remarks,
      stage: e.task ? (n && wf ? `Step ${n} of ${wf.stages.length}: ${wf.stages[Math.min(n, wf.stages.length) - 1].name}` : e.task.status === "COMPLETED" ? "Closed" : "No step done yet") : null,
      taskId: e.task?.id ?? null, taskOpen: !!e.task && !["COMPLETED", "CANCELLED"].includes(e.task.status), stageNo: n, target: { e: e.id }, values: v, cells: [], nextAction: (v.nextAction as string) || null, nextActionOn: dayOf(v.nextActionOn),
      alerts: status === "FILED_PENDING" ? [{ text: `Enter the ${referenceLabel(code) ?? reg.refLabel}`, tone: "warn" }] : [],
    });
  }
  for (const m of missing) {
    const c = facts.get(m.clientId!);
    if (!c || !m.pick) continue;
    const rule = rules.get(m.pick.itemId), code = rule?.code ?? null;
    rows.push({
      ...base(reg, c), key: m.key, returnName: m.returnName ?? "", code, period: m.period ?? "", periodicity: code ? PERIODICITY[code] ?? (reg.key === "gst" ? "Monthly" : null) : null, internalDue: m.due ? addDays(m.due, -(rule?.internalDays ?? 2)) : null, due: m.due,
      daysLeft: daysLeft(m.due, today, "NOT_STARTED"), status: "NOT_STARTED", stage: m.taskDate && m.taskDate > today ? `Task on ${formatDate(m.taskDate)}` : "No task yet", target: { pick: m.pick }, values: {}, cells: [],
    });
  }
  return rows;
}

/** The dates and people of each step reached, from the task's history (tax audit, S.No. 219). */
export async function stageHistory(taskIds: string[]) {
  const acts = taskIds.length ? await prisma.taskActivity.findMany({ where: { taskId: { in: taskIds }, note: { startsWith: "Step" } }, orderBy: { createdAt: "asc" }, select: { taskId: true, fromValue: true, toValue: true, createdAt: true, actor: { select: { name: true } } } }) : [];
  const out = new Map<string, Map<number, { on: Date; by: string | null }>>();
  for (const a of acts) {
    const to = Number(a.toValue), from = Number(a.fromValue) || 0;
    if (!Number.isInteger(to)) continue;
    const m = out.get(a.taskId) ?? new Map();
    for (const k of [...m.keys()]) if (k > to) m.delete(k); // un-ticked again
    for (let i = from + 1; i <= to; i++) m.set(i, { on: a.createdAt, by: a.actor?.name ?? null });
    out.set(a.taskId, m);
  }
  return out;
}
export const stagesOf = (workflowCode: string | null | undefined, stageNo: number, h: Map<number, { on: Date; by: string | null }> | undefined): RegStage[] =>
  (workflowFor(workflowCode)?.stages ?? []).map((s, i) => ({ n: i + 1, name: s.name, done: i < stageNo, on: i < stageNo && h?.get(i + 1) ? formatDate(h.get(i + 1)!.on) : null, by: i < stageNo ? h?.get(i + 1)?.by ?? null : null }));

/** Active clients ticked for one of these compliances, as the person may see them (S.No. 226). */
async function tickedClients(ctx: AppContext, codes: string[], clientQ: Prisma.ClientWhereInput | null) {
  return prisma.client.findMany({ where: { AND: [clientScope(ctx), { status: "ACTIVE", compliances: { some: { item: { code: { in: codes } } } } }, clientQ ?? {}] }, orderBy: { tradeName: "asc" }, take: 2000, select: { id: true, compliances: { where: { item: { code: { in: codes } } }, select: { item: { select: { code: true } } } }, einvoiceApplicable: true, einvoiceFrom: true } });
}

const recordRow = (reg: RegisterDef, c: Facts, r: { id: string; status: string | null; values: unknown; nextAction: string | null; nextActionOn: Date | null } | null, client: { p: string; l: string }): RegRow => ({
  ...base(reg, c), key: r?.id ?? `${c.clientId}-${client.p}-${client.l}`, returnName: reg.label, period: "", status: r?.status ?? "", values: valuesOf(r?.values), cells: [], nextAction: r?.nextAction ?? null, nextActionOn: r?.nextActionOn ?? null,
  target: r ? { r: r.id } : { c: c.clientId, reg: reg.key, p: client.p, l: client.l }, remark: (valuesOf(r?.values).remark as string) || null,
});
const nextCell = (r: RegRow): RegCell => ({ text: r.nextAction ?? "—", sub: r.nextActionOn ? formatDate(r.nextActionOn) : undefined });

/** Fills in what a line's own values say: status, dates and the form-specific columns. */
export function shapeRecord(reg: RegisterDef, r: RegRow, today: Date, period: string): RegRow {
  const v = r.values;
  switch (reg.key) {
    case "refund": {
      r.status ||= "PREPARING"; r.period = (v.period as string) || "—"; r.reference = (v.arn as string) || null; r.filedOn = dayOf(v.rfd01On);
      const a = refundAlerts(v, r.status, today); r.alerts = alertsOf(a); r.due = a[0]?.due ?? null; r.daysLeft = r.due ? daysLeft(r.due, today, "") : null;
      r.cells = [{ text: (v.refundType as string) || "—" }, { text: money(v.claimed), sub: has(v.provisional) ? `${inr(num(v.provisional))} provisional` : undefined }, { text: money(v.sanctioned), sub: num(v.rejected) ? `${inr(num(v.rejected))} rejected` : undefined, tone: num(v.rejected) ? "danger" : undefined }, { text: money(v.received) }, { text: d(v.rfd01On), sub: has(v.refiledOn) ? `again ${d(v.refiledOn)}` : undefined }, { text: has(v.rfd02On) ? d(v.rfd02On) : has(v.rfd03On) ? `Memo ${d(v.rfd03On)}` : "—" }, { text: has(v.rfd08On) ? `Notice ${d(v.rfd08On)}` : "—", sub: has(v.rfd09On) ? `Reply ${d(v.rfd09On)}` : undefined }, { text: d(v.rfd06On) }, nextCell(r)];
      return r;
    }
    case "itdemand": {
      r.status ||= "OPEN"; r.period = has(v.ay) ? `AY ${v.ay}` : "—"; r.reference = (v.challan as string) || null; r.filedOn = dayOf(v.paidOn);
      const order = dayOf(v.orderOn), closed = ["PAID", "CLOSED", "ADJUSTED"].includes(r.status);
      r.cells = [{ text: (v.ay as string) || "—" }, { text: (v.section as string) || "—" }, { text: (v.din as string) || "—" }, { text: money(v.demand) }, { text: money(v.interest) }, { text: inr(itOutstanding(v, r.status)), tone: itOutstanding(v, r.status) ? "danger" : "ok" }, { text: (v.response as string) || "—", sub: has(v.responseOn) ? d(v.responseOn) : undefined }, { text: order && !closed ? `${Math.max(0, Math.round((today.getTime() - order.getTime()) / 86_400_000))} days` : "—" }, nextCell(r)];
      if (order && !closed && !has(v.response) && today.getTime() - order.getTime() > 30 * 86_400_000) r.alerts = [{ text: "No response on the portal for 30 days", tone: "danger" }];
      return r;
    }
    case "tdsdemand":
      r.status ||= "OPEN"; r.period = [has(v.quarter) ? v.quarter : null, has(v.fy) ? `FY ${v.fy}` : null].filter(Boolean).join(" ") || "—"; r.reference = (v.challan as string) || null; r.filedOn = dayOf(v.paidOn);
      r.cells = [{ text: r.period }, { text: (v.form as string) || "—" }, { text: (v.defaultType as string) || "—" }, { text: money(v.amount), sub: has(v.revised) ? `revised ${inr(num(v.revised))}` : undefined }, { text: inr(tdsOutstanding(v, r.status)), tone: tdsOutstanding(v, r.status) ? "danger" : "ok" }, nextCell(r)];
      return r;
    case "einvoice": {
      const x = einvoiceCheck(v); r.status = x.status; r.period = monthText(period); r.remark = (v.explanation as string) || null;
      // Before GSTR-1 is filed: the 11th of the next month.
      const [y, m] = period.split("-").map(Number); r.due = new Date(Date.UTC(y, m, 11)); r.internalDue = addDays(r.due, -2); r.daysLeft = ["MATCHED", "CORRECTED"].includes(r.status) ? null : daysLeft(r.due, today, "");
      r.cells = [{ text: has(v.invCount) ? String(v.invCount) : "—", sub: has(v.invValue) ? inr(num(v.invValue)) : undefined }, { text: has(v.b2bCount) ? String(v.b2bCount) : "—", sub: has(v.b2bValue) ? inr(num(v.b2bValue)) : undefined }, { text: r.status === "NOT_CHECKED" ? "—" : x.diffValue || x.diffCount ? inr(x.diffValue) : "Nil", sub: x.diffCount ? `${x.diffCount} invoices` : undefined, tone: r.status === "DIFFERENCE" ? "danger" : r.status === "MATCHED" ? "ok" : undefined }, { text: has(v.cancelled) ? String(v.cancelled) : "—" }, { text: [v.ewbGenerated, v.ewbCancelled, v.ewbExpiring].some(has) ? `${num(v.ewbGenerated)} / ${num(v.ewbCancelled)} / ${num(v.ewbExpiring)}` : "—", tone: num(v.ewbExpiring) ? "warn" : undefined }];
      return r;
    }
    case "iec": {
      const x = iecStatus(v, today); r.status = x.status; r.period = `Update ${x.nextDue.getUTCFullYear()}`; r.due = x.nextDue; r.daysLeft = x.status === "ACTIVE" ? null : daysLeft(x.nextDue, today, ""); r.filedOn = dayOf(v.lastUpdateOn); r.reference = (v.updateAck as string) || null;
      r.cells = [{ text: (v.iecNo as string) || "—" }, { text: d(v.issueOn) }, { text: (v.regEmail as string) || "—", sub: [v.regMobile, v.contactOf].filter(Boolean).join(" · ") || undefined }, { text: d(v.lastUpdateOn) }, { text: `1 Apr – 30 Jun ${x.nextDue.getUTCFullYear()}` }];
      return r;
    }
    case "advtax": {
      const fy = Number(period), x = advanceTax(v, fy, today); r.status = x.status; r.period = `FY ${yearText(fy)}`; r.due = x.next?.due ?? null; r.daysLeft = r.due ? daysLeft(r.due, today, "") : null;
      r.cells = [{ text: x.estimate ? inr(x.estimate) : "—" }, ...x.list.map((i): RegCell => ({ text: x.estimate ? inr(i.required) : "—", sub: i.paid ? `paid ${inr(i.paid)}${i.paidOn ? ` on ${d(i.paidOn)}` : ""}` : undefined })), { text: x.total ? inr(x.total) : "—" }, { text: x.estimate ? inr(x.shortfall) : "—", tone: x.shortfall ? "danger" : undefined }, x.next ? { text: formatDate(x.next.due), sub: x.estimate ? inr(x.next.amount) : undefined } : { text: "—" }];
      return r;
    }
    default: return r;
  }
}

const stageLabel = (reg: RegisterDef, r: RegRow): RegCell[] => {
  const v = r.values;
  switch (reg.key) {
    case "lut": return [{ text: isFiled(r.status) && r.due ? `31 Mar ${r.due.getUTCFullYear() + 1}` : "—" }];
    case "tdsret": return [{ text: TDS_FORM[r.code ?? ""] ?? "—" }, { text: { PENDING: "Not processed", NO_DEFAULT: "No default", DEFAULT: "Default" }[String(v.processing)] ?? "—", tone: v.processing === "DEFAULT" ? "danger" : v.processing === "NO_DEFAULT" ? "ok" : undefined }, { text: v.processing === "DEFAULT" ? money(v.defaultAmount) : "—", sub: v.processing === "DEFAULT" ? (v.defaultType as string) || undefined : undefined }, { text: has(v.certIssuedOn) ? `Issued ${d(v.certIssuedOn)}` : has(v.certDownloadedOn) ? `Downloaded ${d(v.certDownloadedOn)}` : "—" }];
    case "roc": return [{ text: r.returnName.replace(/\s*[(–].*$/, "") }, { text: money(v.fee) }, { text: (v.filedBy as string) || "—" }];
    case "trust": return [{ text: r.returnName.replace(/\s*\(.*$/, "") }];
    default: return [];
  }
};

export async function registerView(ctx: AppContext, f: RegFilters) {
  const reg = registerOf(f.reg);
  if (!reg) throw new BusinessRuleError("Tracker not found.");
  const organizationId = ctx.organization.id, today = todayDateOnly(ctx.organization.timezone);
  const ret = reg.key === "gst" ? GST_RETURNS.find((r) => r.key === f.ret) ?? GST_RETURNS[0] : null;
  const codes: string[] = ret ? [...ret.codes] : reg.codes;
  const period = periodOf(reg, f.period, today, ret?.key);
  const rules = await loadRules(organizationId);
  const items = [...rules.values()].filter((r) => r.code && codes.includes(r.code) && !r.isFirmOnly);
  const clientQ: Prisma.ClientWhereInput | null = f.q ? { OR: [{ tradeName: { contains: f.q, mode: "insensitive" } }, await clientNameWhere(organizationId, f.q), { pan: { contains: f.q.toUpperCase() } }, { tan: { contains: f.q.toUpperCase() } }, { gstRegistrations: { some: { gstin: { contains: f.q.toUpperCase() } } } }] } : null;

  let all: RegRow[] = [];
  if (reg.source === "entries") {
    const range = dueRange(period.kind, reg.key === "lut" ? String(Number(period.value) - 1) : period.value)!;
    all = await entryRows(ctx, reg, codes, range, clientQ, rules, today);
    const ids = [...new Set(all.map((r) => r.clientId))];
    if (reg.key === "gst" && ret!.key === "GSTR-3B" && all.length) {
      // GSTR-1 of the same period next to the 3B: it is filed first.
      const r1 = await prisma.complianceEntry.findMany({ where: { organizationId, clientId: { in: ids }, item: { code: { in: ["GSTR1", "GSTR1Q"] } }, dueDate: { gte: addDays(range.from, -40), lte: range.to } }, select: ENTRY_SELECT });
      const by = new Map(r1.map((e) => [`${e.clientId}|${e.periodKey}`, statusOfEntry(e)]));
      const keys = new Map((await prisma.complianceEntry.findMany({ where: { id: { in: all.flatMap((r) => ("e" in r.target ? [r.target.e] : [])) } }, select: { id: true, periodKey: true } })).map((e) => [e.id, e.periodKey]));
      for (const r of all) {
        const s = by.get(`${r.clientId}|${"e" in r.target ? keys.get(r.target.e) : "pick" in r.target ? r.target.pick.key : ""}`);
        r.cells = [s ? { text: ENTRY_STATUSES[s].label, tone: ENTRY_STATUSES[s].tone } : { text: "No GSTR-1" }];
      }
    } else if (reg.key === "gst" && ret!.key === "GSTR-1" && all.length) await flagEinvoice(all);
    else if (reg.key === "itr") all = await shapeItr(organizationId, all, today);
    else if (reg.key === "audit") {
      const h = await stageHistory(all.flatMap((r) => (r.taskId ? [r.taskId] : [])));
      for (const r of all) r.stages = stagesOf("WF_TAXAUDIT", r.stage === "Closed" ? 8 : r.stageNo, r.taskId ? h.get(r.taskId) : undefined);
    } else for (const r of all) r.cells = stageLabel(reg, r);
    if (reg.key === "lut") for (const r of all) if (r.values.exportInvoice === "Yes" && !isFiledAny(r.status)) r.alerts.push({ text: "Export / SEZ invoice raised without a valid LUT", tone: "danger" });
  } else if (reg.source === "records") {
    const recs = await prisma.trackerRecord.findMany({ where: { organizationId, register: reg.key, client: { AND: [clientScope(ctx), clientQ ?? {}] } }, orderBy: { createdAt: "desc" }, take: 2000 });
    const facts = await clientFacts(ctx, recs.map((r) => r.clientId), reg.department, reg.portal);
    all = recs.flatMap((r) => { const c = facts.get(r.clientId); return c ? [shapeRecord(reg, recordRow(reg, c, r, { p: r.periodKey, l: r.lineKey }), today, period.value)] : []; });
  } else {
    const monthEnd = reg.key === "einvoice" ? new Date(Date.UTC(+period.value.slice(0, 4), +period.value.slice(5, 7), 0)) : null;
    const clients = (await tickedClients(ctx, codes, clientQ)).filter((c) => !monthEnd || c.compliances.some((x) => x.item.code === "EWB") || (c.einvoiceApplicable !== false && (!c.einvoiceFrom || c.einvoiceFrom <= monthEnd)));
    const [facts, recs] = await Promise.all([clientFacts(ctx, clients.map((c) => c.id), reg.department, reg.portal), prisma.trackerRecord.findMany({ where: { organizationId, register: reg.key, periodKey: period.value, clientId: { in: clients.map((c) => c.id) } } })]);
    const by = new Map(recs.map((r) => [r.clientId, r]));
    all = clients.flatMap((c) => { const x = facts.get(c.id); return x ? [shapeRecord(reg, recordRow(reg, x, by.get(c.id) ?? null, { p: period.value, l: "" }), today, period.value)] : []; });
  }

  const closed = (r: RegRow) => (reg.statuses ? !!reg.statuses[r.status]?.closed : isFiled(r.status) || r.status === "NA");
  // Marked filed, number not entered: its own tile, neither filed nor pending (client, 26 Dec 2026).
  const noNumber = (r: RegRow) => r.status === "FILED_PENDING";
  const overdue = (r: RegRow) => !closed(r) && r.daysLeft !== null && r.daysLeft < 0;
  const hold = (r: RegRow) => r.status === "HOLD" || r.status === "PENDING_PREV";
  const summary = (rows: RegRow[]) => ({ total: rows.length, done: rows.filter(closed).length, overdue: rows.filter(overdue).length, hold: rows.filter(hold).length, noNumber: rows.filter(noNumber).length, pending: rows.filter((r) => !closed(r) && !noNumber(r) && !overdue(r) && !hold(r)).length });
  const leads = new Map<string, { id: string; name: string; rows: RegRow[] }>();
  for (const r of all) { const k = r.lead?.id ?? "none"; const x = leads.get(k) ?? { id: k, name: r.lead?.name ?? "Not allocated", rows: [] }; x.rows.push(r); leads.set(k, x); }
  const pick = <T extends { id: string; name: string }>(xs: (T | null)[]) => [...new Map(xs.filter((x): x is T => !!x).map((x) => [x.id, x])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const group = f.status;
  const rows = all.filter((r) =>
    (!group || (group === "done" ? closed(r) : group === "overdue" ? overdue(r) : group === "hold" ? hold(r) : group === "pending" ? !closed(r) && !noNumber(r) && !overdue(r) && !hold(r) : r.status === group)) &&
    (!f.lead || (r.lead?.id ?? "none") === f.lead) && (!f.coord || (r.coordinator?.id ?? "none") === f.coord) && (!f.state || r.state === f.state) && (!f.overdue || overdue(r)))
    .sort((a, b) => Number(closed(a)) - Number(closed(b)) || Number(noNumber(a)) - Number(noNumber(b)) || (a.due?.getTime() ?? Infinity) - (b.due?.getTime() ?? Infinity) || a.client.localeCompare(b.client));
  // Ticked, but the rule needs a date (AGM, 3-yearly KYC): those clients cannot show until it is entered.
  const undated = reg.source === "entries" ? (await prisma.clientCompliance.groupBy({ by: ["complianceItemId"], where: { startDate: null, client: { AND: [clientScope(ctx), { status: "ACTIVE" }] }, complianceItemId: { in: items.filter((i) => i.schedule && !automaticWithoutDate(i.schedule, i.isOptional)).map((i) => i.itemId) } }, _count: { _all: true } })).map((g) => ({ itemId: g.complianceItemId, name: rules.get(g.complianceItemId)?.name ?? "", n: g._count._all })) : [];
  return {
    reg, ret: ret?.key ?? null, period, rows, summary: summary(all), leads: [...leads.values()].map((l) => ({ id: l.id, name: l.name, ...summary(l.rows) })).sort((a, b) => b.total - a.total), undated, today,
    people: { leads: pick(all.map((r) => r.lead)), coordinators: pick(all.map((r) => r.coordinator)), states: [...new Set(all.map((r) => r.state).filter((x): x is string => !!x))].sort(), noLead: all.some((r) => !r.lead), noCoordinator: all.some((r) => !r.coordinator) },
    items: items.map((i) => ({ id: i.itemId, name: i.name })),
  };
}

/** GSTR-1 rows: the e-invoice check of the month says there is a difference (S.No. 215). */
async function flagEinvoice(rows: RegRow[]) {
  const recs = await prisma.trackerRecord.findMany({ where: { register: "einvoice", clientId: { in: rows.map((r) => r.clientId) } }, select: { clientId: true, periodKey: true, values: true } });
  const by = new Map(recs.map((r) => [`${r.clientId}|${monthText(r.periodKey)}`, einvoiceCheck(valuesOf(r.values)).status]));
  for (const r of rows) if (by.get(`${r.clientId}|${r.period}`) === "DIFFERENCE" && !isFiledAny(r.status)) r.alerts.push({ text: "E-invoices differ from B2B: correct before filing", tone: "danger" });
}

/** ITR: one line per assessee. Of the ITR forms ticked for a client, the one being worked on (else the audit / business form) counts. */
async function shapeItr(organizationId: string, all: RegRow[], today: Date): Promise<RegRow[]> {
  const ids = [...new Set(all.map((r) => r.clientId))];
  const [ticks, demands, dues] = await Promise.all([
    prisma.clientCompliance.findMany({ where: { clientId: { in: ids }, item: { code: { in: ["TAR", "ADVTAX"] } } }, select: { clientId: true, item: { select: { code: true } } } }),
    prisma.trackerRecord.findMany({ where: { organizationId, register: "itdemand", clientId: { in: ids } }, select: { clientId: true, values: true, status: true } }),
    prisma.clientDue.findMany({ where: { organizationId, clientId: { in: ids }, status: "OPEN" }, select: { clientId: true, amount: true, receivedAmount: true, tdsAmount: true } }),
  ]);
  const ticked = new Set(ticks.map((t) => `${t.clientId}|${t.item.code}`));
  const owed = new Map<string, number>(), fees = new Map<string, number>();
  for (const x of demands) owed.set(x.clientId, (owed.get(x.clientId) ?? 0) + itOutstanding(valuesOf(x.values), x.status ?? "OPEN"));
  for (const x of dues) fees.set(x.clientId, (fees.get(x.clientId) ?? 0) + Number(x.amount) - Number(x.receivedAmount) - Number(x.tdsAmount));
  const rank = (r: RegRow) => (r.status !== "NOT_STARTED" && r.status !== "NA" ? 100 : 0) + (r.status === "NA" ? -50 : 0) + (r.code === "ITRAUD" && ticked.has(`${r.clientId}|TAR`) ? 20 : 0) + (5 - ITR_CODES.indexOf(r.code ?? ""));
  const best = new Map<string, RegRow>();
  for (const r of all) { const b = best.get(r.clientId); if (!b || rank(r) > rank(b)) best.set(r.clientId, r); }
  return [...best.values()].filter((r) => r.code !== "ITRBEL" || r.status !== "NOT_STARTED").map((r) => {
    const v = r.values, ls = r.login?.status, debt = owed.get(r.clientId) ?? 0, fee = fees.get(r.clientId) ?? 0;
    if (isFiled(r.status)) r.alerts.push(...alertsOf([eVerifyAlert(r.filedOn, v.eVerifiedOn, today)]).filter(() => !!r.reference));
    r.cells = [{ text: ticked.has(`${r.clientId}|TAR`) ? "Yes" : "No" }, { text: ticked.has(`${r.clientId}|ADVTAX`) ? "Yes" : "No" }, { text: ls === "OK" ? "OK" : ls === "INCORRECT" ? "Password incorrect" : ls === "NOT_AVAILABLE" ? "Not available" : "Not checked", tone: ls === "OK" ? "ok" : ls ? "danger" : undefined, sub: r.login?.checkedOn ? formatDate(r.login.checkedOn) : undefined }, { text: d(v.eVerifiedOn) }, { text: debt ? inr(debt) : "—", tone: debt ? "danger" : undefined }, fee > 0 ? { text: `${inr(fee)} due`, tone: "warn" } : { text: "No dues" }];
    return r;
  });
}

// ------------------------------------------------------------------ one row

/** Loads one row (detail page), or null when it is not the person's to see. */
export async function loadRow(ctx: AppContext, t: RowTarget): Promise<{ reg: RegisterDef; row: RegRow; period: string } | null> {
  const today = todayDateOnly(ctx.organization.timezone), organizationId = ctx.organization.id;
  if ("e" in t) {
    const e = await prisma.complianceEntry.findFirst({ where: { AND: [{ id: t.e, organizationId, clientId: { not: null } }, entryVisible(ctx)] }, select: ENTRY_SELECT });
    const reg = registerOfCode(e?.item?.code ?? null);
    if (!e || !reg) return null;
    const c = (await clientFacts(ctx, [e.clientId!], reg.department, reg.portal)).get(e.clientId!)!;
    const status = statusOfEntry(e), v = valuesOf(e.trackerValues), wf = e.task?.workflowCode ?? e.item?.workflowCode;
    const h = e.task ? await stageHistory([e.task.id]) : new Map();
    const filedOn = e.filedOn ?? (isFiledAny(status) ? e.actionTakenOn : null);
    return { reg, period: e.periodKey ?? "", row: {
      ...base(reg, c), key: e.id, returnName: e.item?.name ?? "", code: e.item?.code ?? null, period: e.periodLabel ?? "", periodicity: PERIODICITY[e.item?.code ?? ""] ?? null, internalDue: e.internalDueDate, due: e.dueDate, daysLeft: daysLeft(e.dueDate, today, status), late: lateDays(e.dueDate, filedOn),
      status, reason: e.holdReason, filedOn, reference: e.filingReference, remark: e.remarks, taskId: e.task?.id ?? null, taskOpen: !!e.task && !["COMPLETED", "CANCELLED"].includes(e.task.status), stageNo: e.task?.stageNo ?? 0, target: { e: e.id }, values: v, cells: [], nextAction: (v.nextAction as string) || null, nextActionOn: dayOf(v.nextActionOn),
      stages: stagesOf(wf, e.task?.status === "COMPLETED" ? 99 : e.task?.stageNo ?? 0, e.task ? h.get(e.task.id) : undefined),
    } };
  }
  if ("pick" in t) {
    const rule = (await loadRules(organizationId)).get(t.pick.itemId), reg = registerOfCode(rule?.code ?? null);
    const ok = rule && reg && (await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: t.pick.clientId }] }, select: { id: true } }));
    if (!ok) return null;
    const c = (await clientFacts(ctx, [t.pick.clientId], reg.department, reg.portal)).get(t.pick.clientId)!;
    const m = (await missingRows(ctx, { rules: [{ itemId: rule.itemId, workflowCode: rule.workflowCode }], codes: [rule.workflowCode ?? ""], range: { from: addDays(today, -800), to: addDays(today, 500) }, clientQ: { id: t.pick.clientId }, tasks: [] })).find((x) => x.pick?.key === t.pick.key);
    if (!m) return null;
    return { reg, period: t.pick.key, row: { ...base(reg, c), key: m.key, returnName: rule.name, code: rule.code, period: m.period ?? "", internalDue: m.due ? addDays(m.due, -rule.internalDays) : null, due: m.due, daysLeft: daysLeft(m.due, today, "NOT_STARTED"), status: "NOT_STARTED", target: t, values: {}, cells: [], stages: stagesOf(rule.workflowCode, 0, undefined) } };
  }
  const rec = "r" in t ? await prisma.trackerRecord.findFirst({ where: { id: t.r, organizationId, client: clientScope(ctx) } }) : await prisma.trackerRecord.findFirst({ where: { organizationId, clientId: t.c, register: t.reg, periodKey: t.p, lineKey: t.l, client: clientScope(ctx) } });
  const reg = registerOf(rec?.register ?? ("reg" in t ? t.reg : "")), clientId = rec?.clientId ?? ("c" in t ? t.c : "");
  if (!reg || reg.source === "entries" || !(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] }, select: { id: true } }))) return null;
  const p = rec?.periodKey ?? ("p" in t ? t.p : ""), l = rec?.lineKey ?? ("l" in t ? t.l : "");
  if (!rec && !validPeriod(reg, p)) return null;
  const c = (await clientFacts(ctx, [clientId], reg.department, reg.portal)).get(clientId)!;
  return { reg, period: p, row: shapeRecord(reg, recordRow(reg, c, rec, { p, l }), today, p) };
}
const validPeriod = (reg: RegisterDef, p: string) => (reg.period === "month" ? isMonth(p) : reg.period === "year" ? /^20\d{2}$/.test(p) : p === "");

export type RowPatch = { status?: string; reason?: string | null; reference?: string | null; filedOn?: string | null; remark?: string | null; values?: Record<string, unknown>; nextAction?: string | null; nextActionOn?: string | null };
const day = (s: string | null | undefined, what: string, max?: Date) => {
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(dateOnly(s).getTime())) throw new BusinessRuleError(`${what}: enter a valid date.`);
  if (max && dateOnly(s) > max) throw new BusinessRuleError(`${what} cannot be in the future.`);
  return dateOnly(s);
};

/** Saves a row. Returns what to say and where the row is now (a return with no task yet gets its task first). */
export async function saveRow(ctx: AppContext, target: RowTarget, patch: RowPatch): Promise<{ message: string; target: RowTarget }> {
  const organizationId = ctx.organization.id, today = todayDateOnly(ctx.organization.timezone);
  let t = target;
  if ("pick" in t) {
    const p = t.pick;
    if (!(await loadRow(ctx, t))) throw new BusinessRuleError("This return was not found, or its task was made in the meantime. Refresh the page.");
    await createTasksFor(organizationId, [p]);
    const made = await prisma.complianceEntry.findFirst({ where: { organizationId, clientId: p.clientId, complianceItemId: p.itemId, periodKey: p.key }, select: { id: true } });
    if (!made) throw new BusinessRuleError("The return could not be started. Refresh the page and try again.");
    t = { e: made.id };
  }
  if ("e" in t) return { target: t, message: await saveEntry(ctx, t.e, patch, today) };

  const found = await loadRow(ctx, t);
  if (!found?.reg.fields) throw new BusinessRuleError("This line was not found, or is not yours to change.");
  const { reg, row, period } = found;
  const c = patch.values ? cleanValues([...reg.fields!, { key: "remark", label: "Remark", type: "longtext", group: "" }], patch.values) : { values: {} };
  if ("error" in c) throw new BusinessRuleError(c.error);
  const values: Values = { ...row.values, ...c.values, ...(patch.remark !== undefined ? { remark: patch.remark } : {}) };
  let status = patch.status ?? row.status;
  if (reg.statuses?.[status]?.auto) status = shapeRecord(reg, { ...row, values }, today, period).status;
  else if (!reg.statuses?.[status]) throw new BusinessRuleError("Choose a status from the list.");
  // The dates of a claim move its status forward by themselves; a status chosen by hand stays.
  if (reg.key === "refund" && (patch.status === undefined || patch.status === row.status)) { const s = refundStatus(values); if (refundAhead(s, status)) status = s; }
  if (reg.key === "refund" && status !== "PREPARING" && status !== "CLOSED" && !has(values.arn)) throw new BusinessRuleError("Enter the ARN of the claim: it is mandatory once RFD-01 is filed.");
  const nextActionOn = patch.nextActionOn !== undefined ? day(patch.nextActionOn, "Next action date") : row.nextActionOn;
  const data = { values: values as Prisma.InputJsonValue, status, nextAction: patch.nextAction !== undefined ? patch.nextAction?.slice(0, 500) || null : row.nextAction, nextActionOn, updatedById: ctx.user.id, closedAt: reg.statuses?.[status]?.closed ? new Date() : null };
  const lineKey = "l" in t ? t.l : "";
  const saved = await prisma.$transaction(async (tx) => {
    const r = "r" in t ? await tx.trackerRecord.update({ where: { id: t.r }, data })
      : await tx.trackerRecord.upsert({ where: { clientId_register_periodKey_lineKey: { clientId: row.clientId, register: reg.key, periodKey: period, lineKey } }, create: { organizationId, clientId: row.clientId, register: reg.key, periodKey: period, lineKey, createdById: ctx.user.id, ...data }, update: data });
    await audit(tx, ctx, "tracker.saved", "tracker_record", r.id, { register: reg.key, status, fields: Object.keys(c.values) });
    if (reg.key === "iec") await syncIecReturn(tx, row.clientId, values, today);
    return r;
  });
  return { target: { r: saved.id }, message: `Saved. Status: ${statusOf(reg, status).label}.` };
}

/** The yearly IEC update entered on the client's line files that year's return as well. */
async function syncIecReturn(tx: Prisma.TransactionClient, clientId: string, v: Values, today: Date) {
  const on = dayOf(v.lastUpdateOn);
  if (!on || !has(v.updateAck) || on > today) return;
  await tx.complianceEntry.updateMany({ where: { clientId, item: { code: "IEC" }, filedOn: null, dueDate: { gte: new Date(Date.UTC(on.getUTCFullYear(), 3, 1)), lte: new Date(Date.UTC(on.getUTCFullYear() + 1, 2, 31)) } }, data: { filedOn: on, filingReference: String(v.updateAck).slice(0, 100), trackStatus: "FILED" } });
}

async function saveEntry(ctx: AppContext, id: string, patch: RowPatch, today: Date): Promise<string> {
  const e = await prisma.complianceEntry.findFirst({ where: { AND: [{ id, organizationId: ctx.organization.id, clientId: { not: null } }, entryVisible(ctx)] }, select: ENTRY_SELECT });
  const reg = registerOfCode(e?.item?.code ?? null);
  if (!e || !reg) throw new BusinessRuleError("This return was not found, or is not yours to change.");
  const code = e.item!.code!, before = statusOfEntry(e);
  const status = patch.status ?? before;
  if (!isEntryStatus(status) || patch.status === "FILED_PENDING") throw new BusinessRuleError("Choose a status from the list.");
  const reason = patch.reason !== undefined ? patch.reason?.trim().slice(0, 1000) || null : e.holdReason;
  // Taken back from Filed: the acknowledgement no longer holds (the old one stays in the history).
  const undone = isFiledAny(before) && !isFiled(status) && patch.status !== undefined;
  const reference = undone ? null : patch.reference !== undefined ? patch.reference?.trim().slice(0, 100) || null : e.filingReference;
  const filedOn = undone ? null : patch.filedOn !== undefined ? day(patch.filedOn, "Filed on", today) : e.filedOn;
  const changed = status !== before;
  if (needsReason(status) && !reason) throw new BusinessRuleError(`Give the reason for “${ENTRY_STATUSES[status].label}”.`);
  // Mandatory whenever the row is marked Filed here; a return closed earlier without it can still be edited.
  const label = referenceLabel(code);
  if (isFiled(status) && (changed || e.filingReference || e.filedOn) && ((label && !reference) || !filedOn)) throw new BusinessRuleError(label ? `Enter the ${label} and the filing date: they are mandatory to mark a return Filed.` : "Enter the date it was filed.");
  if (label && patch.reference && !undone) { const wrong = referenceProblem(label, reference); if (wrong) throw new BusinessRuleError(wrong); }
  if (changed && isFiled(status) && (code === "GSTR3B" || code === "GSTR3BQ")) {
    const r1 = await prisma.complianceEntry.findFirst({ where: { clientId: e.clientId, periodKey: e.periodKey, item: { code: code === "GSTR3B" ? "GSTR1" : "GSTR1Q" } }, select: ENTRY_SELECT });
    if (r1 && !isFiledAny(statusOfEntry(r1)) && statusOfEntry(r1) !== "NA") throw new BusinessRuleError(`GSTR-1 of ${e.periodLabel} is not marked Filed yet. It is filed before GSTR-3B: mark it first.`);
  }
  const c = patch.values ? cleanValues(entryFields(code), patch.values) : { values: {} };
  if ("error" in c) throw new BusinessRuleError(c.error);
  const values: Values = { ...valuesOf(e.trackerValues), ...c.values };
  if (patch.nextAction !== undefined) values.nextAction = patch.nextAction || null;
  if (patch.nextActionOn !== undefined) values.nextActionOn = patch.nextActionOn || null;
  if (reg.key === "tdsret" && values.processing === "DEFAULT" && (!num(values.defaultAmount) || !has(values.defaultType))) throw new BusinessRuleError("Processed with default: enter the default amount and its type.");
  if ((status === "NOT_STARTED" || (undone && status !== "NA")) && patch.status && e.task?.status === "COMPLETED") throw new BusinessRuleError("The task of this return is closed. Reopen the task first.");

  const task = e.task, open = !!task && !["COMPLETED", "CANCELLED"].includes(task.status);
  const stage = changed && open ? stageOfStatus(task!.workflowCode, status, task!.stageNo) : null;
  const wf = workflowFor(task?.workflowCode);
  await prisma.$transaction(async (tx) => {
    await tx.complianceEntry.update({ where: { id }, data: { ...(changed && status !== "FILED_PENDING" ? { trackStatus: status } : {}), holdReason: needsReason(status) ? reason : null, filingReference: reference, filedOn, ...(patch.remark !== undefined ? { remarks: patch.remark?.trim().slice(0, 2000) || null } : {}), trackerValues: values as Prisma.InputJsonValue } });
    if (task && changed) {
      // The task follows the tracker: its step, on hold / waiting for the client, or called off when not applicable.
      const next = status === "NA" && open ? "CANCELLED" : before === "NA" && task.status === "CANCELLED" ? "ASSIGNED" : status === "HOLD" && open ? "ON_HOLD" : status === "DATA_AWAITED" && open ? "AWAITING_CLIENT" : ["ON_HOLD", "AWAITING_CLIENT"].includes(task.status) ? "IN_PROGRESS" : null;
      await tx.task.update({ where: { id: task.id }, data: { ...(stage !== null && stage !== task.stageNo ? { stageNo: stage, stageUpdatedAt: new Date() } : {}), ...(next ? { status: next } : {}) } });
      if (isFiled(status) || status === "NA") await markPlanLines(tx, task.id, today, true);
      const moved = stage !== null && stage !== task.stageNo && wf;
      await tx.taskActivity.create({ data: { taskId: task.id, actorUserId: ctx.user.id, type: "UPDATED", ...(moved ? { fromValue: String(task.stageNo), toValue: String(stage) } : {}), note: `${moved ? (stage ? `Step ${stage} of ${wf.stages.length}: ${wf.stages[stage - 1].name} — ` : "Steps reset to not started — ") : ""}tracker status: ${ENTRY_STATUSES[status].label}${needsReason(status) ? ` (${reason})` : ""}${isFiled(status) ? ` · ${label ? `${label} ${reference} · ` : ""}filed on ${formatDate(filedOn)}` : ""}${undone && (e.filingReference || e.filedOn) ? ` · was Filed: ${e.filingReference ?? "no reference"}${e.filedOn ? `, ${formatDate(e.filedOn)}` : ""}` : ""}` } });
    }
    await audit(tx, ctx, "tracker.saved", "compliance_entry", id, { register: reg.key, status, from: before, fields: Object.keys(c.values), ...(undone ? { undoneReference: e.filingReference } : {}) });
    if (reg.key === "tdsret" && values.processing === "DEFAULT") await openTdsDemand(tx, ctx, e, values);
    // The LUT flag of a GSTR-1 reaches that year's LUT line too.
    if (["GSTR1", "GSTR1Q", "IFF"].includes(code) && values.exportInvoice === "Yes" && e.periodKey) await flagLut(tx, e.clientId!, e.dueDate);
  });
  return changed ? `${ENTRY_STATUSES[status as EntryStatus].label}: saved.` : "Saved.";
}

/** A default in a processed TDS return opens its line in the TDS demand tracker, once (S.No. 222). */
async function openTdsDemand(tx: Prisma.TransactionClient, ctx: AppContext, e: EntryRow, v: Values) {
  const form = TDS_FORM[e.item!.code!] ?? "", m = /^(?:FY)?(\d{4}).*Q([1-4])$/.exec(e.periodKey ?? "");
  const key = { clientId: e.clientId!, register: "tdsdemand", periodKey: e.periodKey ?? "", lineKey: form };
  const has0 = await tx.trackerRecord.findUnique({ where: { clientId_register_periodKey_lineKey: key } });
  const mine = { form, amount: v.defaultAmount ?? null, defaultType: v.defaultType ?? null, correctionOn: v.correctionOn ?? null, correctionToken: v.correctionToken ?? null, ...(m ? { fy: yearText(Number(m[1])), quarter: `Q${m[2]}` } : {}) };
  if (has0) { if (!has0.closedAt) await tx.trackerRecord.update({ where: { id: has0.id }, data: { values: { ...valuesOf(has0.values), ...mine } as Prisma.InputJsonValue } }); return; }
  await tx.trackerRecord.create({ data: { organizationId: ctx.organization.id, ...key, status: "OPEN", values: mine as Prisma.InputJsonValue, createdById: ctx.user.id } });
}

async function flagLut(tx: Prisma.TransactionClient, clientId: string, due: Date) {
  // An invoice of the financial year is covered by the LUT whose last date was the 31 March before it.
  const invoiced = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth() - 1, 1)), last = new Date(Date.UTC(fyOf(invoiced), 2, 31));
  const lut = await tx.complianceEntry.findFirst({ where: { clientId, item: { code: "LUT" }, dueDate: last }, select: { id: true, trackerValues: true } });
  if (lut) await tx.complianceEntry.update({ where: { id: lut.id }, data: { trackerValues: { ...valuesOf(lut.trackerValues), exportInvoice: "Yes" } as Prisma.InputJsonValue } });
}

/** A new claim or demand of a client; a refund claim ticks “GST refund” in the client's profile (S.No. 226). */
export async function addRecord(ctx: AppContext, regKey: string, clientId: string, raw: Record<string, unknown>): Promise<string> {
  const reg = registerOf(regKey);
  if (!reg || reg.source !== "records") throw new BusinessRuleError("Tracker not found.");
  const client = await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] }, select: { id: true } });
  if (!client) throw new BusinessRuleError("Choose the client.");
  const c = cleanValues(reg.fields!, raw);
  if ("error" in c) throw new BusinessRuleError(c.error);
  const need = { refund: ["refundType", "claimed"], itdemand: ["ay", "demand"], tdsdemand: ["fy", "quarter", "form", "amount"] }[reg.key as "refund"] ?? [];
  const lack = need.find((k) => !has(c.values[k]));
  if (lack) throw new BusinessRuleError(`Enter: ${reg.fields!.find((x) => x.key === lack)!.label}.`);
  if (reg.key === "refund" && has(c.values.rfd01On) && !has(c.values.arn)) throw new BusinessRuleError("Enter the ARN of the claim: it is mandatory once RFD-01 is filed.");
  const { randomUUID } = await import("node:crypto");
  const rec = await prisma.$transaction(async (tx) => {
    const r = await tx.trackerRecord.create({ data: { organizationId: ctx.organization.id, clientId, register: reg.key, lineKey: randomUUID(), status: reg.key === "refund" ? refundStatus(c.values) : "OPEN", values: c.values as Prisma.InputJsonValue, createdById: ctx.user.id } });
    await audit(tx, ctx, "tracker.added", "tracker_record", r.id, { register: reg.key });
    return r;
  });
  if (reg.key === "refund") {
    const item = [...(await loadRules(ctx.organization.id)).values()].find((x) => x.code === "GSTREF");
    if (item) await setApplicable(ctx.organization.id, [clientId], item.itemId, true, null, ctx.user.id);
  }
  return rec.id;
}

/** Values already used in a field (auditor names …), to pick from. */
export async function usedValues(organizationId: string, key: string): Promise<string[]> {
  if (!/^[a-zA-Z0-9]{1,30}$/.test(key)) return [];
  const rows = await prisma.$queryRaw<{ v: string | null }[]>`SELECT DISTINCT tracker_values->>${key} AS v FROM compliance_entries WHERE organization_id = ${organizationId}::uuid AND tracker_values ? ${key} LIMIT 200`;
  return rows.map((r) => r.v).filter((v): v is string => !!v).sort();
}

/** GST returns of one client for a financial year, a line per return with its months (client page, S.No. 212). */
export async function gstYear(ctx: AppContext, clientId: string, fy: number) {
  const entries = await prisma.complianceEntry.findMany({
    where: { organizationId: ctx.organization.id, clientId, item: { code: { in: GST_RETURNS.flatMap((r) => [...r.codes]) } }, dueDate: { gte: new Date(Date.UTC(fy, 4, 1)), lte: new Date(Date.UTC(fy + 1, 11, 31)) } }, orderBy: { dueDate: "asc" }, select: ENTRY_SELECT,
  });
  const out = GST_RETURNS.map((ret) => ({ name: ret.key as string, cells: Array.from({ length: 12 }, () => null as { id: string; status: EntryStatus; label: string } | null) }));
  for (const e of entries) {
    const k = e.periodKey ?? "", m = /^(\d{4})-(\d{2})$/.exec(k), q = /Q([1-4])$/.exec(k), h = /H([12])$/.exec(k);
    const y = m ? (Number(m[2]) >= 4 ? Number(m[1]) : Number(m[1]) - 1) : Number(/(\d{4})/.exec(k)?.[1]);
    if (y !== fy) continue;
    const col = m ? (Number(m[2]) + 8) % 12 : q ? Number(q[1]) * 3 - 1 : h ? Number(h[1]) * 6 - 1 : 11;
    const line = out[GST_RETURNS.findIndex((r) => (r.codes as readonly string[]).includes(e.item!.code!))];
    if (line) line.cells[col] = { id: e.id, status: statusOfEntry(e), label: e.periodLabel ?? k };
  }
  return { fy: fyLabel(fy), rows: out.filter((r) => r.cells.some(Boolean)) };
}

/** Clients with a compliance ticked but nobody allocated: the coordinator cannot be worked out (S.No. 227). */
export async function unallocatedClients(ctx: AppContext) {
  const today = todayDateOnly(ctx.organization.timezone);
  const rows = await prisma.client.findMany({
    where: { AND: [clientScope(ctx), { status: "ACTIVE", compliances: { some: {} }, teamAllocations: { none: { status: "ACTIVE", startDate: { lte: today }, OR: [{ endDate: null }, { endDate: { gte: today } }], employee: { approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } } } } }] },
    orderBy: { tradeName: "asc" }, take: 2000, select: { id: true, clientCode: true, tradeName: true, departments: true, _count: { select: { compliances: true, complianceEntries: { where: { task: { status: { notIn: ["COMPLETED", "CANCELLED"] } } } } } } },
  });
  return rows.map((c) => ({ id: c.id, code: c.clientCode, name: c.tradeName, departments: c.departments, compliances: c._count.compliances, open: c._count.complianceEntries }));
}

export async function saveTrustRegistration(ctx: AppContext, clientId: string, kind: string, raw: Record<string, unknown>) {
  if (!(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] }, select: { id: true } }))) throw new BusinessRuleError("Client not found.");
  const c = cleanValues(TRUSTREG_FIELDS, raw);
  if ("error" in c) throw new BusinessRuleError(c.error);
  if (dayOf(c.values.approvedOn) && dayOf(c.values.expiryOn) && dayOf(c.values.expiryOn)! <= dayOf(c.values.approvedOn)!) throw new BusinessRuleError("The expiry date must be after the approval date.");
  const values = c.values as Prisma.InputJsonValue;
  await prisma.$transaction(async (tx) => {
    // A new expiry date starts its alerts again.
    const r = await tx.trackerRecord.upsert({ where: { clientId_register_periodKey_lineKey: { clientId, register: "trustreg", periodKey: "", lineKey: kind } }, create: { organizationId: ctx.organization.id, clientId, register: "trustreg", lineKey: kind, values, createdById: ctx.user.id }, update: { values, alerts: {}, updatedById: ctx.user.id } });
    await audit(tx, ctx, "tracker.saved", "tracker_record", r.id, { register: "trustreg", kind });
  });
}
