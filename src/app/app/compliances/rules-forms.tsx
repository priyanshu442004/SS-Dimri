"use client";

import { useState } from "react";
import { ActionForm, SelectField, SubmitButton, TextField, type FormState } from "@/components/form";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type Option = { value: string; label: string };
const small = "h-8 rounded-md border border-line bg-surface px-1.5 text-xs";

/** A compliance's yellow cells: task created N days before due, internal due N days before, fallback person, on / off. */
export function RuleSettingsForm({ action, name, defaults, people, hint }: {
  action: Act; name: string; people: Option[]; hint: string | null;
  defaults: { leadDays: number; internalDays: number; fallbackEmployeeId: string; autoTasks: boolean };
}) {
  return (
    <ActionForm action={action} className="flex flex-wrap items-end gap-2 space-y-0">
      <label className="text-xs"><span className="mb-0.5 block text-muted">Task (days before due)</span>
        <input name="leadDays" type="number" min={0} max={120} defaultValue={defaults.leadDays} className={`${small} w-20`} aria-label={`Task created days before the due date, ${name}`} />
      </label>
      <label className="text-xs"><span className="mb-0.5 block text-muted">Internal due (days before)</span>
        <input name="internalDays" type="number" min={0} max={30} defaultValue={defaults.internalDays} className={`${small} w-20`} aria-label={`Internal due days before the due date, ${name}`} />
      </label>
      <label className="text-xs"><span className="mb-0.5 block text-muted">If not allocated → goes to{hint ? ` (sheet: ${hint})` : ""}</span>
        <select name="fallbackEmployeeId" defaultValue={defaults.fallbackEmployeeId} className={`${small} w-44`} aria-label={`If not allocated, ${name} goes to`}>
          <option value="">{hint ? `${hint} (by name)` : "Nobody (administrators are told)"}</option>
          {people.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
      </label>
      <label className="inline-flex h-8 items-center gap-1.5 text-xs">
        <input type="checkbox" name="autoTasks" defaultChecked={defaults.autoTasks} className="size-4 accent-brand-700" /> Automatic tasks
      </label>
      <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
    </ActionForm>
  );
}

/** First task date for every client that has the compliance and no date yet. */
export function BulkStartForm({ action, suggested, pending }: { action: Act; suggested: string; pending: number }) {
  return (
    <ActionForm action={action} className="flex flex-wrap items-end gap-2 space-y-0">
      <label className="text-xs"><span className="mb-0.5 block text-muted">First task date for the {pending} client{pending === 1 ? "" : "s"} without one</span>
        <input name="startDate" type="date" defaultValue={suggested} required className={small} aria-label="First task date for clients without one" />
      </label>
      <SubmitButton size="sm" variant="secondary">Set for all</SubmitButton>
    </ActionForm>
  );
}

/** A government extension of one period's due date. */
export function ExtensionForm({ action, periods }: { action: Act; periods: { key: string; label: string; due: string }[] }) {
  const [key, setKey] = useState(periods.find((p) => p.due >= new Date().toISOString().slice(0, 10))?.key ?? periods[0]?.key ?? "");
  const due = periods.find((p) => p.key === key)?.due ?? "";
  return (
    <ActionForm action={action} className="flex flex-wrap items-end gap-2 space-y-0">
      <label className="text-xs"><span className="mb-0.5 block text-muted">Period</span>
        <select name="periodKey" value={key} onChange={(e) => setKey(e.target.value)} className={`${small} w-44`} aria-label="Period to extend">
          {periods.map((p) => <option key={p.key} value={p.key}>{p.label} (due {p.due.split("-").reverse().join("-")})</option>)}
        </select>
      </label>
      <label className="text-xs"><span className="mb-0.5 block text-muted">Extended to</span>
        <input name="dueDate" type="date" min={due} required className={small} aria-label="Extended due date" />
      </label>
      <label className="text-xs"><span className="mb-0.5 block text-muted">Notification / remark</span>
        <input name="remark" maxLength={300} placeholder="e.g. Notification 12/2026" className={`${small} w-44`} aria-label="Extension remark" />
      </label>
      <SubmitButton size="sm" variant="secondary">Extend</SubmitButton>
    </ActionForm>
  );
}

const KINDS = [
  { value: "monthly", label: "Monthly (due on day N of next month)" },
  { value: "quarterly", label: "Quarterly (day N of month after quarter)" },
  { value: "half-yearly", label: "Half-yearly (Apr–Sep, Oct–Mar)" },
  { value: "annual", label: "Annual (fixed date)" },
  { value: "event", label: "One-time (from an event date)" },
];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The firm's own compliance with its due-date rule. */
export function CustomComplianceForm({ action, departments, workflows, people }: { action: Act; departments: string[]; workflows: Option[]; people: Option[] }) {
  const [kind, setKind] = useState("monthly");
  return (
    <ActionForm action={action} resetOnSuccess>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <TextField label="Department" name="department" required list="compliance-departments" placeholder="e.g. GST" />
        <datalist id="compliance-departments">{departments.map((d) => <option key={d} value={d} />)}</datalist>
        <TextField label="Compliance name" name="name" required className="lg:col-span-2" placeholder="e.g. Professional tax return" />
        <TextField label="Code (optional)" name="code" placeholder="e.g. PTAX" maxLength={20} />
        <TextField label="Form / return" name="form" placeholder="e.g. Form V" />
        <SelectField label="How often" name="kind" required placeholder={null} value={kind} onChange={(e) => setKind(e.target.value)} options={KINDS} className="lg:col-span-2" />
        {kind === "event" ? (
          <>
            <TextField label="Date asked for" name="dateLabel" placeholder="e.g. Order date" />
            <TextField label="Due after the date (days)" name="eventDays" type="number" min={0} max={366} defaultValue="0" />
          </>
        ) : (
          <>
            <TextField label="Due day of the month" name="day" type="number" min={1} max={31} required />
            {(kind === "quarterly" || kind === "half-yearly") && <SelectField label="Due in" name="monthsAfter" placeholder={null} options={[1, 2, 3].map((n) => ({ value: String(n), label: n === 1 ? "the month after it ends" : `the ${n === 2 ? "2nd" : "3rd"} month after it ends` }))} />}
            {kind === "annual" && (
              <>
                <SelectField label="Due month" name="month" required placeholder={null} options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))} />
                <SelectField label="Year" name="yearOffset" placeholder={null} options={[{ value: "1", label: "After the financial year" }, { value: "0", label: "Within the financial year" }]} />
              </>
            )}
          </>
        )}
        <TextField label="Task created (days before due)" name="leadDays" type="number" min={0} max={120} defaultValue="10" />
        <TextField label="Internal due (days before due)" name="internalDays" type="number" min={0} max={30} defaultValue="2" />
        <SelectField label="Work steps" name="workflowCode" options={workflows} placeholder="None" />
        <SelectField label="If not allocated → goes to" name="fallbackEmployeeId" options={people} placeholder="Nobody (administrators are told)" />
        <TextField label="Applies to" name="applicableTo" className="lg:col-span-2" placeholder="e.g. Clients with employees in Maharashtra" />
      </div>
      <SubmitButton>Add compliance</SubmitButton>
    </ActionForm>
  );
}
