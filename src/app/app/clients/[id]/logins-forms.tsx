"use client";

import clsx from "clsx";
import { Pencil } from "lucide-react";
import { useState } from "react";
import type { ActionState } from "@/lib/actions";
import { WEEK, type WeekDay } from "@/lib/domain/client-week";
import { ActionForm, SelectField, SubmitButton, TextArea, TextField } from "@/components/form";
import { buttonClass } from "@/components/ui";
import { useViewOnly } from "@/components/view-only";

type Act = (p: ActionState, fd: FormData) => Promise<ActionState>;

/** Opens the form of one portal: ID and password for those who edit clients, the check for the allocated team too. */
export function PortalLoginForm({ action, label, loginId, hasPassword, status, checkedOn, today, edit }: { action: Act; label: string; loginId: string | null; hasPassword: boolean; status: string | null; checkedOn: string | null; today: string; edit: boolean }) {
  const [open, setOpen] = useState(false);
  if (useViewOnly()) return null;
  if (!open) return <button type="button" onClick={() => setOpen(true)} className={buttonClass("secondary", "sm")} aria-label={`Update ${label} login`}><Pencil aria-hidden className="size-3.5" /> Update</button>;
  return (
    <div className="w-full basis-full rounded-lg border border-line bg-paper p-3">
      <ActionForm action={action}>
        <div className="grid gap-3 sm:grid-cols-2">
          {edit && <TextField label="Login ID" name="loginId" defaultValue={loginId ?? ""} maxLength={120} autoComplete="off" />}
          {edit && <TextField label={hasPassword ? "New password" : "Password"} name="password" type="password" maxLength={200} autoComplete="new-password" hint={hasPassword ? "Leave empty to keep the saved one" : "Stored encrypted"} />}
          <SelectField label="Login status" name="status" defaultValue={status ?? ""} placeholder="Not checked" options={[{ value: "OK", label: "OK" }, { value: "INCORRECT", label: "Password incorrect" }, { value: "NOT_AVAILABLE", label: "Not available" }]} />
          <TextField label="Last checked on" name="checkedOn" type="date" max={today} defaultValue={checkedOn ?? today} />
        </div>
        <span className="flex gap-2"><SubmitButton>Save {label} login</SubmitButton><button type="button" onClick={() => setOpen(false)} className={buttonClass("secondary")}>Close</button></span>
      </ActionForm>
    </div>
  );
}

const cell = "h-9 w-full rounded-md border border-line bg-surface px-2 text-sm text-ink disabled:bg-subtle disabled:text-muted";

/** The seven-day table of a fixed client (S.No. 234). */
export function WeeklyTimingForm({ action, days, today, min }: { action: Act; days: WeekDay[] | null; today: string; min: string }) {
  const [week, setWeek] = useState<WeekDay[]>(days ?? WEEK.map((_, i) => ({ opens: "09:30", closes: "18:30", off: i === 6 })));
  if (useViewOnly()) return null;
  const set = (i: number, x: Partial<WeekDay>) => setWeek((w) => w.map((d, k) => (k === i ? { ...d, ...x } : d)));
  return (
    <ActionForm action={action}>
      <div className="overflow-hidden rounded-lg border border-line">
        <table className="w-full text-sm">
          <thead className="bg-subtle text-left text-xs text-muted"><tr><th className="px-3 py-2 font-medium">Day</th><th className="px-2 py-2 font-medium">Opens</th><th className="px-2 py-2 font-medium">Closes</th><th className="px-2 py-2 text-center font-medium">Weekly off</th></tr></thead>
          <tbody>
            {week.map((d, i) => (
              <tr key={WEEK[i]} className={clsx("border-t border-line", d.off && "bg-subtle/60")}>
                <th scope="row" className="px-3 py-1.5 text-left font-medium"><span className="sm:hidden">{WEEK[i].slice(0, 3)}</span><span className="hidden sm:inline">{WEEK[i]}</span></th>
                <td className="px-2 py-1.5"><input type="time" name={`opens${i}`} aria-label={`${WEEK[i]} opens`} disabled={d.off} required={!d.off} value={d.off ? "" : d.opens} onChange={(e) => set(i, { opens: e.target.value })} className={cell} /></td>
                <td className="px-2 py-1.5"><input type="time" name={`closes${i}`} aria-label={`${WEEK[i]} closes`} disabled={d.off} required={!d.off} value={d.off ? "" : d.closes} onChange={(e) => set(i, { closes: e.target.value })} className={cell} /></td>
                <td className="px-2 py-1.5 text-center"><input type="checkbox" name={`off${i}`} aria-label={`${WEEK[i]} weekly off`} checked={d.off} onChange={(e) => set(i, { off: e.target.checked, ...(e.target.checked ? {} : { opens: d.opens === "00:00" ? "09:30" : d.opens, closes: d.closes === "00:00" ? "18:30" : d.closes }) })} className="size-4 accent-ink" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Effective from" name="effectiveFrom" type="date" required min={min} defaultValue={today} hint="Earlier days keep the earlier timing" />
      </div>
      <SubmitButton>Save weekly timing</SubmitButton>
    </ActionForm>
  );
}

export function ClientHolidayListForm({ action, min }: { action: Act; min: string }) {
  if (useViewOnly()) return null;
  return (
    <ActionForm action={action} resetOnSuccess>
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField label="Holiday" name="name" required maxLength={120} placeholder="e.g. Factory shutdown" />
        <TextField label="From" name="from" type="date" required min={min} />
        <TextField label="To" name="to" type="date" min={min} hint="Leave empty for one day" />
      </div>
      <SubmitButton>Add to the list</SubmitButton>
    </ActionForm>
  );
}

export function TaxProfileForm({ action, einvoice, einvoiceFrom, witnesses }: { action: Act; einvoice: boolean | null; einvoiceFrom: string | null; witnesses: { name?: string; address?: string }[] }) {
  const [on, setOn] = useState(einvoice === null ? "" : einvoice ? "yes" : "no");
  if (useViewOnly()) return null;
  return (
    <ActionForm action={action}>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="E-invoice applicable" name="einvoice" value={on} onChange={(e) => setOn(e.target.value)} placeholder="Not set" options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]} />
        {on === "yes" && <TextField label="Applicable from" name="einvoiceFrom" type="date" required defaultValue={einvoiceFrom ?? ""} />}
      </div>
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">Witnesses for the LUT (RFD-11)</legend>
        {[0, 1].map((i) => (
          <div key={i} className="space-y-3">
            <TextField label={`Witness ${i + 1}: name and occupation`} name={`witness${i + 1}`} maxLength={120} defaultValue={witnesses[i]?.name ?? ""} />
            <TextArea label={`Witness ${i + 1}: address`} name={`address${i + 1}`} rows={2} maxLength={300} defaultValue={witnesses[i]?.address ?? ""} />
          </div>
        ))}
      </fieldset>
      <SubmitButton>Save</SubmitButton>
    </ActionForm>
  );
}
