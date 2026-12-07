"use client";

import { ActionForm, SelectField, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;

export function StatusForm({ action, statuses, status, note }: { action: Act; statuses: { value: string; label: string }[]; status: string; note: string }) {
  return (
    <ActionForm action={action}>
      <div className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <SelectField label="Status" name="status" defaultValue={status} options={statuses} placeholder={null} />
        <TextArea label="Note (only administrators see it)" name="adminNote" rows={2} defaultValue={note} placeholder="e.g. Call on Monday; strong in GST" />
      </div>
      <SubmitButton size="sm">Save</SubmitButton>
    </ActionForm>
  );
}

export function FollowUpForm({ action, subject }: { action: Act; subject: string }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <TextField label="Subject" name="subject" defaultValue={subject} />
      <TextArea label="Message to the candidate" name="message" rows={4} required placeholder={"e.g. Thank you. Could you come for an interview on Tuesday at 11 am at our Naraina office?"} />
      <p className="-mt-2 text-xs text-muted">Sent as a reply in the same email conversation, signed by the recruitment team. Their answer comes back here.</p>
      <SubmitButton size="sm">Send to the candidate</SubmitButton>
    </ActionForm>
  );
}

export function ResendForm({ action, email }: { action: Act; email: string }) {
  return (
    <ActionForm action={action}>
      <TextField label="Send to" name="email" type="email" defaultValue={email} hint="Correct the address here if it was wrong; the resume's record is updated too." />
      <SubmitButton size="sm" variant="secondary">Send the email again</SubmitButton>
    </ActionForm>
  );
}

/** Put the resume under another position (or give an older resume one). The candidate is not emailed again. */
export function MoveForm({ action, current, options }: { action: Act; current: string; options: { value: string; label: string }[] }) {
  return (
    <ActionForm action={action}>
      <SelectField label={current ? "This resume is for" : "Which position is this resume for?"} name="positionId" defaultValue={current} options={options} placeholder={current ? null : "Choose the position…"}
        hint={current ? "Uploaded against the wrong position? Choose the right one. The candidate is not emailed again." : "Older resumes were uploaded without a position. Choose one; the candidate is not emailed again."} />
      <SubmitButton size="sm" variant="secondary">{current ? "Move" : "Save"}</SubmitButton>
    </ActionForm>
  );
}
