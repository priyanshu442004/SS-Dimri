"use client";

import { Building2 } from "lucide-react";
import { useState } from "react";
import { ActionForm, SelectField, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";
import { FileInput } from "@/components/file-input";
import { buttonClass } from "@/components/ui";
import { useViewOnly } from "@/components/view-only";
import type { RouteForm } from "@/lib/services/request-routing";
import { RouteFields } from "./route-fields";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;

/** Check-in card: the client's office is closed, so there is nowhere to check in (tracker S.No. 229). */
export function ClientHolidayButton({ action, route, today, min }: { action: Act; route: RouteForm; today: string; min: string }) {
  const [open, setOpen] = useState(false);
  const [client, setClient] = useState(route.defaultClientId || (route.clients.length === 1 ? route.clients[0].value : ""));
  const [from, setFrom] = useState(today);
  if (useViewOnly()) return null;
  if (!open) return <button type="button" onClick={() => setOpen(true)} className={buttonClass("secondary", "md", "mt-3 w-full")}><Building2 aria-hidden className="size-4" /> Client office closed today – mark client holiday</button>;
  return (
    <div className="mt-3 rounded-lg border border-line bg-paper p-3">
      <h3 className="mb-1 text-sm font-semibold">Client office closed</h3>
      <p className="mb-3 text-xs text-muted">Once approved the day is a paid client holiday: not leave, not late, not absent. You may be given work at the office or another client instead.</p>
      <ActionForm action={action}>
        <SelectField label="Client" name="clientId" required value={client} onChange={(e) => setClient(e.target.value)} options={route.clients.map((c) => ({ value: c.value, label: c.label }))} />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="From" name="fromDate" type="date" required min={min} value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField label="To" name="toDate" type="date" required min={from} defaultValue={from} key={from} />
        </div>
        <TextArea label="Reason" name="reason" rows={2} required placeholder="e.g. Closed for the founder's day" />
        <FileInput label="Proof (optional)" name="proof" accept="image/*,application/pdf" />
        <RouteFields route={route} client={false} clientId={client} idPrefix="ch-" />
        <div className="flex flex-wrap gap-2"><SubmitButton>Send for approval</SubmitButton><button type="button" onClick={() => setOpen(false)} className={buttonClass("secondary")}>Close</button></div>
      </ActionForm>
    </div>
  );
}

/** The senior approves the client holiday, or gives work at the office / another client for the day. */
export function ClientHolidayDecision({ action }: { action: Act }) {
  const [other, setOther] = useState(false);
  return (
    <ActionForm action={action}>
      {other && <TextField label="Where should they work instead?" name="otherWork" required maxLength={200} placeholder="e.g. Office, or another client's name" />}
      <TextField label="Note (optional)" name="note" />
      <div className="flex flex-wrap gap-2">
        {other ? <>
          <SubmitButton name="decision" value="other_work" size="sm">Give this work</SubmitButton>
          <button type="button" onClick={() => setOther(false)} className={buttonClass("secondary", "sm")}>Back</button>
        </> : <>
          <SubmitButton name="decision" value="approve" size="sm">Approve client holiday</SubmitButton>
          <button type="button" onClick={() => setOther(true)} className={buttonClass("secondary", "sm")}>Give other work</button>
          <SubmitButton name="decision" value="reject" variant="danger" size="sm">Reject</SubmitButton>
        </>}
      </div>
    </ActionForm>
  );
}
