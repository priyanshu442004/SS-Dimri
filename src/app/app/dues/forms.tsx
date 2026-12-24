"use client";

import { useState } from "react";
import { ActionForm, Checkbox, SelectField, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";
import { SearchSelect } from "@/components/pickers";
import { FOLLOW_UP_MODES, PAYMENT_MODES, REMINDER_FIELDS } from "@/lib/domain/debtors";
import { addInvoiceAction, attachInvoiceAction, debtorCardAction, debtorSettingsAction, followUpAction, receiptAction } from "./actions";

type Option = { value: string; label: string };
const list = (o: Record<string, string>): Option[] => Object.entries(o).map(([value, label]) => ({ value, label }));
const ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp";
const fileCls = "block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-brand-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-brand-700";
type Act = (p: FormState, fd: FormData) => Promise<FormState>;

export function InvoiceForm({ clients, clientId, services = [], today }: { clients?: Option[]; clientId?: string; services?: Option[]; today: string }) {
  return (
    <ActionForm action={addInvoiceAction} resetOnSuccess>
      {clientId ? <input type="hidden" name="clientId" value={clientId} /> : <SearchSelect label="Client" name="clientId" required options={clients ?? []} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Invoice no." name="referenceNumber" maxLength={80} />
        <TextField label="Invoice date" name="invoiceDate" type="date" required defaultValue={today} max={today} />
        <TextField label="Invoice amount (₹)" name="amount" type="number" min={0} step="0.01" inputMode="decimal" required hint="With GST, as on the invoice" />
        <TextField label="Due date" name="dueDate" type="date" hint="Blank: first follow-up 30 days after the invoice" />
        <TextField label="Description" name="description" className="sm:col-span-2" placeholder="e.g. Retainer fee, November" />
        {services.length > 0 && <SelectField label="Service" name="clientServiceId" options={services} className="sm:col-span-2" />}
      </div>
      <label className="block text-sm"><span className="mb-1 block font-medium text-ink">Invoice copy (PDF or photo)</span><input type="file" name="file" accept={ACCEPT} className={fileCls} /></label>
      <SubmitButton>Record invoice</SubmitButton>
    </ActionForm>
  );
}

export function AttachForm({ clientId, dueId, replace }: { clientId: string; dueId: string; replace: boolean }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-brand-700">{replace ? "Replace copy" : "Attach copy"}</summary>
      <ActionForm action={attachInvoiceAction.bind(null, clientId, dueId)} resetOnSuccess className="!space-y-2 pt-2">
        <input type="file" name="file" aria-label="Invoice copy" accept={ACCEPT} className="w-52 text-xs" />
        <SubmitButton size="sm" variant="secondary">Attach</SubmitButton>
      </ActionForm>
    </details>
  );
}

export function ReceiptForm({ clientId, invoices, accounts, today, chosen }: { clientId: string; invoices: Option[]; accounts: string[]; today: string; chosen?: string }) {
  const [mode, setMode] = useState("NEFT");
  return (
    <ActionForm action={receiptAction.bind(null, clientId)} resetOnSuccess>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="For which invoice" name="clientDueId" options={invoices} defaultValue={chosen} placeholder="Oldest unpaid invoices first" className="sm:col-span-2" />
        <TextField label="Amount received (₹)" name="amount" type="number" min={0} step="0.01" inputMode="decimal" required hint="Part payment is fine" />
        <TextField label="TDS deducted (₹)" name="tds" type="number" min={0} step="0.01" inputMode="decimal" hint="If the client deducted any" />
        <TextField label="Received on" name="paidOn" type="date" required defaultValue={today} max={today} />
        <SelectField label="Mode" name="mode" required placeholder={null} value={mode} onChange={(e) => setMode(e.target.value)} options={list(PAYMENT_MODES)} />
        <TextField label="UTR / cheque no." name="reference" required={!["CASH", "OTHER"].includes(mode)} maxLength={120} />
        <SelectField label="Received in account" name="receivedIn" required options={accounts.map((a) => ({ value: a, label: a }))} />
        <TextField label="Rest promised by" name="promisedOn" type="date" min={today} hint="Only for a part payment" />
        <TextField label="Note" name="note" />
      </div>
      <SubmitButton>Record payment</SubmitButton>
    </ActionForm>
  );
}

export function FollowUpForm({ clientId, today, tomorrow }: { clientId: string; today: string; tomorrow: string }) {
  return (
    <ActionForm action={followUpAction.bind(null, clientId)} resetOnSuccess>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Followed up on" name="followedOn" type="date" required defaultValue={today} max={today} />
        <SelectField label="How" name="mode" required options={list(FOLLOW_UP_MODES)} />
        <TextArea label="What the client said" name="response" required rows={2} className="sm:col-span-2" voice />
        <TextField label="Promised to pay on" name="promisedOn" type="date" min={today} hint="If missed, the administrators are told" />
        <TextField label="Next follow-up date" name="nextFollowUpOn" type="date" min={tomorrow} hint="Blank: the promised date" />
        <TextField label="Remark" name="remark" className="sm:col-span-2" />
      </div>
      <SubmitButton>Save follow-up</SubmitButton>
    </ActionForm>
  );
}

export function DebtorCardForm({ clientId, people, owner, next, autoRemind, today }: { clientId: string; people: Option[]; owner: string; next: string; autoRemind: boolean; today: string }) {
  return (
    <ActionForm action={debtorCardAction.bind(null, clientId)}>
      <SelectField label="Follow-up owner" name="ownerEmployeeId" defaultValue={owner} options={people} placeholder="Administrators" />
      <TextField label="Next follow-up date" name="nextFollowUpOn" type="date" defaultValue={next} min={next && next < today ? next : today} />
      <Checkbox label="The ERP may remind this client automatically (when switched on for the firm)" name="autoRemind" defaultChecked={autoRemind} />
      <SubmitButton variant="secondary">Save</SubmitButton>
    </ActionForm>
  );
}

export function ReminderSettingsForm({ d }: { d: { autoRemind: boolean; remindEveryDays: number; emailSubject: string; emailBody: string; whatsappTemplate: string | null; whatsappLanguage: string; accounts: string[] } }) {
  return (
    <ActionForm action={debtorSettingsAction}>
      <TextField label="Email subject" name="emailSubject" required defaultValue={d.emailSubject} />
      <TextArea label="Message" name="emailBody" required rows={12} defaultValue={d.emailBody} hint={`Filled in for each client: ${Object.entries(REMINDER_FIELDS).map(([k, v]) => `{${k}} = ${v}`).join(", ")}. Invoice copies are attached.`} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="WhatsApp template name" name="whatsappTemplate" defaultValue={d.whatsappTemplate ?? ""} hint="As approved by Meta. Its four blanks: client, amount, number of invoices, firm" />
        <TextField label="WhatsApp template language" name="whatsappLanguage" defaultValue={d.whatsappLanguage} />
        <TextField label="Repeat every (days)" name="remindEveryDays" type="number" min={1} max={90} required defaultValue={d.remindEveryDays} />
      </div>
      <TextArea label="Accounts a payment can be received in" name="accounts" required rows={4} defaultValue={d.accounts.join("\n")} hint="One per line" />
      <Checkbox label="Remind clients automatically once an invoice is past its due date" name="autoRemind" defaultChecked={d.autoRemind} />
      <SubmitButton>Approve and save</SubmitButton>
    </ActionForm>
  );
}

export function StatusForm({ action, writtenOff }: { action: Act; writtenOff: boolean }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted">{writtenOff ? "Open again" : "Write off"}</summary>
      <ActionForm action={action} className="!space-y-2 pt-2">
        <input type="hidden" name="status" value={writtenOff ? "OPEN" : "WRITTEN_OFF"} />
        <input name="note" required aria-label="Reason" placeholder="Reason" className="h-8 w-44 rounded border border-line px-2 text-xs" />
        <SubmitButton size="sm" variant="secondary">{writtenOff ? "Open again" : "Write off balance"}</SubmitButton>
      </ActionForm>
    </details>
  );
}
