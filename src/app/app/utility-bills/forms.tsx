"use client";

import { useState } from "react";
import { ActionForm, SelectField, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type Option = { value: string; label: string };

const FREQUENCIES: Option[] = [
  { value: "MONTHLY", label: "Monthly" },
  { value: "MONTH_END", label: "Month end (last day of the month)" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "HALF_YEARLY", label: "Half-yearly" },
  { value: "YEARLY", label: "Yearly" },
  { value: "EVERY_N_DAYS", label: "Every N days (e.g. IGL every 45 days)" },
  { value: "ONE_TIME", label: "One-time" },
];

const minus = (iso: string, days: number) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  return new Date(Date.parse(`${iso}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
};

/**
 * Add / edit a utility bill (client, 3 Dec 2026): name, provider, account / consumer no., location,
 * frequency, internal due date, last due date, Maker, Checker, Owner.
 */
export function BillForm({ action, people, d = {}, edit = false }: { action: Act; people: Option[]; d?: Record<string, string>; edit?: boolean }) {
  const [frequency, setFrequency] = useState(d.frequency ?? "MONTHLY");
  const [last, setLast] = useState(d.lastDueDate ?? "");
  const [internal, setInternal] = useState(d.internalDueDate ?? "");
  const [internalTouched, setInternalTouched] = useState(!!d.internalDueDate);
  return (
    <ActionForm action={action} resetOnSuccess={!edit}>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Utility / bill name" name="name" required defaultValue={d.name} placeholder="e.g. TPDDL Office electricity" className="sm:col-span-2" />
        <TextField label="Provider" name="provider" defaultValue={d.provider} placeholder="e.g. Tata Power-DDL" />
        <TextField label="Account / consumer no." name="accountNumber" defaultValue={d.accountNumber} placeholder="e.g. 60006021772" />
        <TextField label="Location" name="location" defaultValue={d.location} placeholder="e.g. Naraina office, 1st floor" />
        <SelectField label="Frequency" name="frequency" required placeholder={null} value={frequency} onChange={(e) => setFrequency(e.target.value)} options={FREQUENCIES} />
        {frequency === "EVERY_N_DAYS" && <TextField label="Every how many days" name="everyNDays" type="number" min={1} max={400} required defaultValue={d.everyNDays ?? "45"} />}
        <TextField label="Last due date (final date to pay)" name="lastDueDate" type="date" required value={last}
          onChange={(e) => { setLast(e.target.value); if (!internalTouched) setInternal(minus(e.target.value, 2)); }}
          hint="This cycle's date. Later cycles follow the frequency." />
        <TextField label="Internal due date" name="internalDueDate" type="date" value={internal}
          onChange={(e) => { setInternal(e.target.value); setInternalTouched(true); }}
          hint="Reminders and Morning Plan start on this day (blank = 2 days before)." />
        <TextField label="Usual amount (₹)" name="usualAmount" type="number" min={0} step="0.01" defaultValue={d.usualAmount} />
        <SelectField label="Maker (pays the bill)" name="makerId" required defaultValue={d.makerId} options={people} />
        <SelectField label="Checker (verifies the payment)" name="checkerId" required defaultValue={d.checkerId} options={people} />
        <SelectField label="Owner (reminded from the last due date)" name="ownerId" defaultValue={d.ownerId} options={people} placeholder="— Firm owner by default —" />
        <TextArea label="Remark" name="remark" rows={1} defaultValue={d.remark} className="sm:col-span-2" />
      </div>
      <SubmitButton>{edit ? "Save bill" : "Add bill"}</SubmitButton>
    </ActionForm>
  );
}

/** Mark this cycle paid: payment date, amount and reference stop every reminder. */
export function PayForm({ action, billId, today, amount, compact = false }: { action: Act; billId: string; today: string; amount?: string; compact?: boolean }) {
  return (
    <ActionForm action={action} resetOnSuccess={compact}>
      <input type="hidden" name="billId" value={billId} />
      <div className={compact ? "grid gap-3 sm:grid-cols-2" : "grid gap-3 sm:grid-cols-3"}>
        <TextField label="Payment date" name="paidOn" type="date" required defaultValue={today} max={today} />
        <TextField label="Amount paid (₹)" name="amount" type="number" min={0} step="0.01" required defaultValue={amount} hint="0 for a nil bill" />
        <TextField label="Payment ref / UTR" name="reference" placeholder="e.g. UTR 4321…" hint="Not needed for a ₹0 bill" />
        <TextArea label="Note" name="note" rows={1} className={compact ? "sm:col-span-2" : "sm:col-span-3"} />
      </div>
      <SubmitButton>Mark paid</SubmitButton>
    </ActionForm>
  );
}

/** Checker: verify the payment, or send a query back to the Maker. */
export function VerifyForm({ verify, query }: { verify: Act; query: Act }) {
  const [asking, setAsking] = useState(false);
  return asking ? (
    <ActionForm action={query}>
      <TextArea label="What is wrong?" name="remark" rows={2} required />
      <div className="flex gap-2">
        <SubmitButton>Send query</SubmitButton>
        <button type="button" onClick={() => setAsking(false)} className="text-sm text-muted hover:text-ink">Cancel</button>
      </div>
    </ActionForm>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <ActionForm action={verify} className="contents"><SubmitButton>Verify</SubmitButton></ActionForm>
      <button type="button" onClick={() => setAsking(true)} className="text-sm font-medium text-danger hover:underline">Query</button>
    </div>
  );
}
