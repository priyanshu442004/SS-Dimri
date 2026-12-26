"use client";

import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { CalendarClock, Check, ChevronDown, TriangleAlert, Users, Wand2 } from "lucide-react";
import { comboWarnings } from "@/lib/domain/compliance-combos";
import { GST_TYPE_KEYS, GST_TYPE_NOTE, GST_TYPES, gstItemApplies, isGstType, type GstType } from "@/lib/domain/gst-type";
import {
  automaticWithoutDate, daysBetween, describeSchedule, FREQUENCY_OF_KIND, formatDay, fromIso, iso, planOccurrences, plusDays, startDateLabel, suggestedStartDate, type Schedule,
} from "@/lib/domain/compliance-schedule";

export type ComplianceOption = {
  id: string; department: string; name: string; form: string | null; frequency: string | null; dueDateRule: string | null;
  code?: string | null; schedule?: Schedule | null; leadDays?: number; internalDays?: number; optional?: boolean; autoTasks?: boolean; fallbackName?: string | null;
};
export type ScheduleValue = { start: string; maker: string; checker: string; reviewer: string };
type Person = { value: string; label: string };
/** What a client form passes the picker: the compliances with their rules, holidays, team members and today. */
export type PickerData = { items: ComplianceOption[]; departments: string[]; holidays?: string[]; people?: Person[]; today: string };

const EMPTY: ScheduleValue = { start: "", maker: "", checker: "", reviewer: "" };

/**
 * Departments the client is with (GST, Income Tax, TDS…). Picking one lists every compliance of that
 * department from the master data, ticked (except the optional / event-based ones), to untick what does not
 * apply. Each ticked compliance creates its tasks by its own rule; a first task date may be entered to start it
 * on another day (AGM, event and optional ones need their date), and its own maker / checker / final reviewer.
 * Posts departments[], complianceItemIds[] and complianceSchedule (JSON).
 */
export function CompliancePicker({ items: allItems, departments, defaultDepartments = [], defaultIds, defaultGstType = "", gstinTypes = [], holidays = [], people = [], defaultSchedule = {}, today, stateCode }: {
  items: ComplianceOption[];
  departments: string[];
  defaultDepartments?: string[];
  /** Omitted: every compliance of the chosen departments starts ticked (the optional ones not). */
  defaultIds?: string[];
  /** GST registration type (tracker S.No. 74): the GST compliances listed follow it. */
  defaultGstType?: string;
  /** Own types of the client's GSTINs (e.g. a separate ISD registration): their compliances are listed too. */
  gstinTypes?: string[];
  /** Office holidays ("YYYY-MM-DD"): task and internal due dates move off them. */
  holidays?: string[];
  /** Team members for the maker / checker / final reviewer of a compliance. */
  people?: Person[];
  defaultSchedule?: Record<string, Partial<ScheduleValue>>;
  /** Today in the firm's time zone ("YYYY-MM-DD"). */
  today: string;
  /** First two digits of the client's GSTIN (GSTR-3B QRMP 22nd / 24th). */
  stateCode?: string | null;
}) {
  const [gstType, setGstType] = useState<GstType | "">(isGstType(defaultGstType) ? defaultGstType : "");
  const extra = gstinTypes.filter(isGstType);
  const types = (t: GstType | "") => (t || extra.length ? [t || null, ...extra] : null);
  const items = allItems.filter((i) => gstItemApplies(types(gstType), i));
  const [chosen, setChosen] = useState(() => new Set(defaultDepartments));
  const [ids, setIds] = useState(() => new Set(defaultIds ?? allItems.filter((i) => !i.optional && defaultDepartments.includes(i.department) && gstItemApplies(types(isGstType(defaultGstType) ? defaultGstType : ""), i)).map((i) => i.id)));
  const [sched, setSched] = useState<Record<string, ScheduleValue>>(() => Object.fromEntries(Object.entries(defaultSchedule).map(([k, v]) => [k, { ...EMPTY, ...v }])));
  const holidaySet = useMemo(() => new Set(holidays), [holidays]);
  const todayDate = fromIso(today);

  function changeGstType(t: GstType | "") {
    setGstType(t);
    // GST compliances of the new type start ticked (if GST is chosen); the others are dropped.
    setIds((prev) => {
      const next = new Set([...prev].filter((id) => { const i = allItems.find((x) => x.id === id); return !i || gstItemApplies(types(t), i); }));
      if (chosen.has("GST")) for (const i of allItems) if (i.department === "GST" && !i.optional && gstItemApplies(types(t), i)) next.add(i.id);
      return next;
    });
  }

  function toggleDept(d: string, on: boolean) {
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(d); else next.delete(d);
      return next;
    });
    const deptIds = items.filter((i) => i.department === d && (!on || !i.optional)).map((i) => i.id);
    setIds((prev) => {
      const next = new Set(prev);
      for (const id of deptIds) if (on) next.add(id); else next.delete(id);
      return next;
    });
  }
  const toggleIds = (list: string[], on: boolean) =>
    setIds((prev) => {
      const next = new Set(prev);
      for (const id of list) if (on) next.add(id); else next.delete(id);
      return next;
    });
  const setValue = (id: string, patch: Partial<ScheduleValue>) => setSched((prev) => ({ ...prev, [id]: { ...EMPTY, ...prev[id], ...patch } }));
  const suggestion = (i: ComplianceOption) =>
    i.schedule ? suggestedStartDate({ schedule: i.schedule, leadDays: i.leadDays ?? 10, internalDays: i.internalDays ?? 2, holidays: holidaySet, stateCode }, todayDate) : null;
  /** Fill every ticked compliance without a date (of one department, or all) with its suggested date. */
  function fillSuggested(dept?: string) {
    setSched((prev) => {
      const next = { ...prev };
      for (const i of items) {
        if (!ids.has(i.id) || (dept && i.department !== dept) || next[i.id]?.start) continue;
        const s = suggestion(i);
        if (s) next[i.id] = { ...EMPTY, ...next[i.id], start: iso(s) };
      }
      return next;
    });
  }

  // CMP-08 with a monthly 3B, QRMP with monthly, two ITRs: said while ticking (client, 26 Dec 2026).
  const clashes = comboWarnings(items.filter((i) => ids.has(i.id) && chosen.has(i.department)).map((i) => i.code));

  // Only the ticked compliances of chosen departments are posted (the server checks the same).
  const posted = Object.fromEntries(
    items.filter((i) => ids.has(i.id) && chosen.has(i.department) && i.schedule).map((i) => [i.id, sched[i.id] ?? EMPTY]),
  );
  const automaticCount = items.filter((i) => posted[i.id] && i.autoTasks !== false && (posted[i.id].start || automaticWithoutDate(i.schedule!, !!i.optional))).length;
  const tickedWithRule = items.filter((i) => ids.has(i.id) && chosen.has(i.department) && i.schedule && i.schedule.kind !== "agm" && i.schedule.kind !== "event");

  return (
    <div className="space-y-4">
      <input type="hidden" name="complianceSchedule" value={JSON.stringify(posted)} />
      <label className="block max-w-md">
        <span className="mb-1 block text-sm font-medium">GST registration type</span>
        <select name="gstRegistrationType" value={gstType} onChange={(e) => changeGstType(e.target.value as GstType | "")} className="h-10 w-full rounded-md border border-line bg-surface px-2 text-sm">
          <option value="">Not set</option>
          {GST_TYPE_KEYS.map((k) => <option key={k} value={k}>{GST_TYPES[k]}</option>)}
        </select>
        <span className="mt-1 block text-xs text-muted">{gstType ? GST_TYPE_NOTE[gstType] : "Regular, Composition dealer, ISD or Surrendered (cancelled): the GST compliances below follow it."}{extra.length ? ` A GSTIN of this client is registered as ${extra.map((t) => GST_TYPES[t]).join(", ")}: its compliances are listed too.` : ""}</span>
      </label>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Departments the client is with</legend>
        <div className="flex flex-wrap gap-2" role="group">
          {departments.map((d) => {
            const on = chosen.has(d);
            const count = items.filter((i) => i.department === d).length;
            return (
              <label key={d} className={clsx("inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors", on ? "border-ink bg-ink text-paper" : "border-line bg-surface hover:border-ink/40")}>
                <input type="checkbox" name="departments[]" value={d} checked={on} onChange={(e) => toggleDept(d, e.target.checked)} className="sr-only" />
                {on && <Check className="size-3.5" aria-hidden />}
                {d}
                {count > 0 && <span className={clsx("text-xs", on ? "text-paper/70" : "text-muted")}>{count}</span>}
              </label>
            );
          })}
        </div>
      </fieldset>

      {chosen.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand-600/20 bg-brand-50/60 px-3 py-2.5 text-sm">
          <p className="flex items-start gap-2 text-ink">
            <CalendarClock className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden />
            <span>
              <strong>Automatic tasks:</strong> every ticked compliance creates its task each period by itself, some days before the due date, and it goes into the team&apos;s to-do list
              (internal due = due date − 2 days). Enter a <em>first task date</em> only to start on another day.
              <span className="block text-xs text-muted">{automaticCount} of {Object.keys(posted).length} start by themselves{automaticCount < Object.keys(posted).length ? "; the others wait for their date (AGM, event or optional)" : ""}.</span>
            </span>
          </p>
          {tickedWithRule.some((i) => !sched[i.id]?.start) && (
            <button type="button" onClick={() => fillSuggested()} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-brand-600/40 bg-surface px-3 text-xs font-medium text-brand-700 hover:bg-brand-50">
              <Wand2 className="size-3.5" aria-hidden /> Fill suggested dates
            </button>
          )}
        </div>
      )}

      {clashes.length > 0 && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn-bg px-3 py-2.5 text-sm text-warn">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div><strong>Please check the compliances ticked:</strong>{clashes.map((w) => <p key={w.key}>{w.text}</p>)}</div>
        </div>
      )}

      {[...chosen].filter((d) => departments.includes(d)).map((d) => {
        const list = items.filter((i) => i.department === d);
        if (!list.length) return <p key={d} className="text-xs text-muted">{d === "GST" && gstType === "SURRENDERED" ? "GST: the registration is surrendered (cancelled) — no regular GST returns." : `${d}: no statutory compliances in the master list.`}</p>;
        const listIds = list.map((i) => i.id);
        const ticked = listIds.filter((id) => ids.has(id)).length;
        return (
          <fieldset key={d} className="rounded-lg border border-line p-3">
            <legend className="flex w-full items-center justify-between gap-3 px-1">
              <span className="text-sm font-semibold">{d} compliances <span className="font-normal text-muted">({ticked} of {list.length})</span></span>
            </legend>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  ref={(el) => { if (el) el.indeterminate = ticked > 0 && ticked < list.length; }}
                  checked={ticked === list.length}
                  onChange={(e) => toggleIds(listIds, e.target.checked)}
                  className="size-4 accent-brand-700"
                />
                Select all in {d}
              </label>
              {list.some((i) => ids.has(i.id) && i.schedule && i.schedule.kind !== "agm" && i.schedule.kind !== "event" && !sched[i.id]?.start) && (
                <button type="button" onClick={() => fillSuggested(d)} className="text-xs font-medium text-brand-700 hover:underline">Fill suggested dates in {d}</button>
              )}
            </div>
            <div className="grid gap-2 lg:grid-cols-2">
              {list.map((i) => {
                const on = ids.has(i.id);
                return (
                  <div key={i.id} className={clsx("rounded-md border p-2 text-sm", on ? "border-brand-600 bg-brand-50/70" : "border-line hover:bg-subtle")}>
                    <label className="flex cursor-pointer items-start gap-2">
                      <input type="checkbox" name="complianceItemIds[]" value={i.id} checked={on} onChange={(e) => toggleIds([i.id], e.target.checked)} className="mt-0.5 size-4 accent-brand-700" />
                      <span className="min-w-0">
                        <span className="font-medium">{i.name}</span>
                        {i.optional && <span className="ml-1.5 rounded bg-subtle px-1 py-px text-[10px] font-medium uppercase tracking-wide text-muted">optional</span>}
                        <span className="block text-xs text-muted">{[i.form, i.schedule ? FREQUENCY_OF_KIND[i.schedule.kind] : i.frequency, i.schedule ? describeSchedule(i.schedule) : i.dueDateRule].filter(Boolean).join(" · ")}</span>
                      </span>
                    </label>
                    {on && (
                      i.schedule
                        ? <ScheduleRow item={i} value={sched[i.id] ?? EMPTY} onChange={(p) => setValue(i.id, p)} suggested={suggestion(i)} people={people} holidays={holidaySet} today={todayDate} stateCode={stateCode} />
                        : <p className="ml-6 mt-1 text-xs text-muted">No fixed due date: no automatic task (track it in the compliance tracker when it arises).</p>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

function ScheduleRow({ item, value, onChange, suggested, people, holidays, today, stateCode }: {
  item: ComplianceOption; value: ScheduleValue; onChange: (p: Partial<ScheduleValue>) => void; suggested: Date | null;
  people: Person[]; holidays: ReadonlySet<string>; today: Date; stateCode?: string | null;
}) {
  const s = item.schedule!;
  const [team, setTeam] = useState(!!(value.maker || value.checker || value.reviewer));
  const start = value.start ? fromIso(value.start) : null;
  const plan = start ? planOccurrences({ schedule: s, startDate: start, leadDays: item.leadDays ?? 10, internalDays: item.internalDays ?? 2, holidays, stateCode }, start < today ? start : today, plusDays(today, 900)) : [];
  const usual = start ? undefined : planOccurrences({ schedule: s, startDate: null, leadDays: item.leadDays ?? 10, internalDays: item.internalDays ?? 2, holidays, stateCode }, today, plusDays(today, 400))[0];
  // Periods already past their due date on the day the date is entered are not created.
  const live = plan.filter((o) => o.due >= today);
  const first = live[0];
  const next = live[1];
  const lead = first ? daysBetween(first.taskDate, first.due) : null;
  const label = startDateLabel(s);
  const id = `cc-${item.id}`;
  const pick = (name: keyof ScheduleValue, text: string) => (
    <label className="block text-xs">
      <span className="mb-0.5 block text-muted">{text}</span>
      <select value={value[name]} onChange={(e) => onChange({ [name]: e.target.value })} className="h-8 w-full rounded-md border border-line bg-surface px-1.5 text-xs" aria-label={`${text} for ${item.name}`}>
        <option value="">As per team allocation</option>
        {people.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
      </select>
    </label>
  );

  return (
    <div className="ml-6 mt-2 space-y-1.5">
      <div className="flex flex-wrap items-end gap-2">
        <label htmlFor={id} className="block text-xs">
          <span className="mb-0.5 block font-medium text-ink">{label}</span>
          <input id={id} type="date" value={value.start} onChange={(e) => onChange({ start: e.target.value })} className="h-8 rounded-md border border-line bg-surface px-2 text-xs" aria-label={`${label} for ${item.name}`} />
        </label>
        {!value.start && suggested && (
          <button type="button" onClick={() => onChange({ start: iso(suggested) })} className="h-8 rounded-md border border-dashed border-brand-600/50 px-2 text-xs text-brand-700 hover:bg-surface">
            Use {formatDay(suggested)}
          </button>
        )}
        {value.start && <button type="button" onClick={() => onChange({ start: "" })} className="h-8 px-1 text-xs text-muted hover:text-danger">Clear</button>}
        {people.length > 0 && (
          <button type="button" onClick={() => setTeam((v) => !v)} aria-expanded={team} className="ml-auto inline-flex h-8 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:text-ink">
            <Users className="size-3.5" aria-hidden /> Maker / checker <ChevronDown className={clsx("size-3 transition-transform", team && "rotate-180")} aria-hidden />
          </button>
        )}
      </div>
      {start && (first ? (
        <p className="text-xs leading-relaxed text-ink/80" data-testid={`preview-${item.code ?? item.id}`}>
          {s.kind === "event"
            ? <>Task on <strong>{formatDay(first.taskDate)}</strong> · internal due {formatDay(first.internalDue)} · due <strong>{formatDay(first.due)}</strong> (one time).</>
            : <>First task <strong>{formatDay(first.taskDate)}</strong> for <strong>{first.label}</strong> · internal due {formatDay(first.internalDue)} · due <strong>{formatDay(first.due)}</strong>.
              {next && <> Then {next.label}: task {formatDay(next.taskDate)}, due {formatDay(next.due)}{s.kind === "agm" ? " (AGM a year later assumed)" : lead !== null ? ` — ${lead} days before each due date` : ""}.</>}</>}
          {first.taskDate <= today && <span className="block font-medium text-warn">The date has come: the task for {first.label} is created when you save.</span>}
          {plan.length > live.length && <span className="block text-muted">Earlier periods (already past their due date) are not created.</span>}
          {first.internalDue.getTime() === first.taskDate.getTime() && first.due > first.taskDate && <span className="block text-warn">This is after the usual internal due date: the first task is due the same day.</span>}
        </p>
      ) : <p className="text-xs text-muted">No due date after this date.</p>)}
      {!start && <p className="text-xs text-muted">{s.kind === "agm" ? "Enter the AGM date: the form is due " + describeSchedule(s).replace("AGM date + ", "") + " after it." : s.kind === "event" ? `Enter the ${label.toLowerCase()} when it arises: one task is created.` : item.autoTasks === false ? "Automatic tasks are switched off for this compliance (Compliances → Rules)." : automaticWithoutDate(s, !!item.optional) ? <>No date needed: {usual ? <>next task <strong className="text-ink">{formatDay(usual.taskDate < today ? today : usual.taskDate)}</strong> for {usual.label}, due {formatDay(usual.due)}.</> : "its tasks follow the rule."}</> : "Optional: enter a date to start its automatic tasks."}</p>}
      {team && (
        <div className="grid gap-2 rounded-md border border-line bg-surface p-2 sm:grid-cols-3">
          {pick("maker", "Compliance maker")}
          {pick("checker", "Compliance checker")}
          {pick("reviewer", "Final reviewer (HOD)")}
          <p className="text-[11px] text-muted sm:col-span-3">Blank = from the client&apos;s team allocation (junior → maker, mid-level → checker, senior → final reviewer). No team: the task stays “Not allocated” until a team is given.</p>
        </div>
      )}
    </div>
  );
}
