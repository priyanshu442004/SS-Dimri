"use client";

import { ActionForm, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;

export function ApplyResignationForm({ action, today }: { action: Act; today: string }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Date of resignation" name="resignedOn" type="date" required defaultValue={today} max={today} />
        <TextField label="Last working day (asked for)" name="lastWorkingDay" type="date" required min={today} hint="As per your notice period" />
      </div>
      <TextArea label="Reason" name="reason" required rows={3} placeholder="Why you are leaving" />
      <SubmitButton confirm="Send your resignation to the administrator?">Apply for resignation</SubmitButton>
    </ActionForm>
  );
}

export function DecideResignationForm({ action, lastWorkingDay }: { action: Act; lastWorkingDay: string }) {
  return (
    <ActionForm action={action}>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField label="Last working day" name="lastWorkingDay" type="date" required defaultValue={lastWorkingDay} hint="Change it if agreed otherwise" />
        <TextField label="Note (needed to not accept)" name="note" />
      </div>
      <div className="flex flex-wrap gap-2">
        <SubmitButton name="decision" value="approve" size="sm" confirm="Accept this resignation?">Accept</SubmitButton>
        <SubmitButton name="decision" value="reject" variant="danger" size="sm">Not accepted</SubmitButton>
      </div>
    </ActionForm>
  );
}
