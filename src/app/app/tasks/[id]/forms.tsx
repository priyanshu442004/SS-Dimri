"use client";

import { ActionForm, Checkbox, SelectField, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";
import { PeoplePicker, SearchSelect } from "@/components/pickers";
import { VoiceRecorder } from "@/components/voice-note";
import { ReminderRows } from "../reminder-rows";
import { useState } from "react";
import { CANCEL_CHOICES } from "@/lib/domain/task-workflow";
import { FilingFields } from "../filing-fields";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type Option = { value: string; label: string; level?: string | null };

/** `needs`: the number (ARN / Ack. / Token / SRN) a return must have before it can be approved. */
export function TransitionForm({ action, actions, needs }: { action: Act; actions: { action: string; label: string }[]; needs: string | null }) {
  const may = (a: string) => actions.some((x) => x.action === a);
  const cancel = may("cancel");
  return (
    <div className="space-y-4">
    <ActionForm action={action}>
      {needs && may("approve") && (
        <div className="space-y-1.5"><FilingFields label={needs} /><p className="text-xs text-muted">Needed to approve: a return counts as filed only with its number.</p></div>
      )}
      <TextArea label="Comment" name="comment" rows={2} hint="Required when requesting changes" />
      <div className="flex flex-wrap gap-2">
        {actions.filter((a) => a.action !== "cancel").map((a) => (
          <SubmitButton
            key={a.action}
            name="action"
            value={a.action}
            size="sm"
            variant={a.action === "approve" || a.action === "submit" || a.action === "start" ? "primary" : "secondary"}
          >
            {a.label}
          </SubmitButton>
        ))}
      </div>
    </ActionForm>
    {cancel && (
      <details className="border-t border-line pt-3">
        <summary className="cursor-pointer text-sm font-medium text-danger">Cancel this task</summary>
        <div className="mt-3">
          <ActionForm action={action}>
            <SelectField label="Why is it cancelled?" name="cancelReason" required placeholder="Choose the reason" options={CANCEL_CHOICES} />
            <TextArea label="Remark" name="comment" rows={2} hint="Needed for “Other reason”" />
            <p className="text-xs text-muted">It stays in the history with the reason, and the same task is not created again by itself.</p>
            <SubmitButton name="action" value="cancel" size="sm" variant="danger">Cancel task</SubmitButton>
          </ActionForm>
        </div>
      </details>
    )}
    </div>
  );
}

/** Correct a task's details until the work is started. */
export function EditTaskForm({ action, clients, d }: { action: Act; clients: Option[]; d: Record<string, string> }) {
  return (
    <ActionForm action={action}>
      <TextField label="Task" name="title" required defaultValue={d.title} />
      <SearchSelect label="Client" name="clientId" defaultValue={d.clientId} options={clients} placeholder="Search clients…" emptyLabel="No client (internal)" />
      <div className="grid grid-cols-2 gap-3">
        <SelectField label="Priority" name="priority" placeholder={null} defaultValue={d.priority} options={[{ value: "HIGH", label: "High" }, { value: "MEDIUM", label: "Medium" }, { value: "LOW", label: "Low" }]} />
        <div className="pt-7"><Checkbox name="isAsap" label="Urgent (ASAP)" defaultChecked={d.isAsap === "on"} /></div>
        <TextField label="Start" name="startAt" type="datetime-local" defaultValue={d.startAt} />
        <TextField label="Due by" name="dueAt" type="datetime-local" defaultValue={d.dueAt} />
      </div>
      <TextArea label="Details / written work" name="description" rows={3} defaultValue={d.description} />
      <TextArea label="Writing for (client side) — remark" name="writingForRemark" rows={1} defaultValue={d.writingForRemark} />
      <TextArea label="Writing from (team side) — remark" name="writingFromRemark" rows={1} defaultValue={d.writingFromRemark} />
      <SubmitButton variant="secondary">Save changes</SubmitButton>
    </ActionForm>
  );
}

export function RemarkForm({ action, canShare }: { action: Act; canShare: boolean }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <TextArea label="Add a remark" name="note" rows={2} hint={canShare ? "Internal by default — tick below to show it to the client" : "Internal remark"} />
      {canShare && <Checkbox name="clientVisible" label="Visible to the client" />}
      <VoiceRecorder compact />
      <div className="flex flex-wrap items-center gap-3">
        <input name="attachment" type="file" aria-label="Attach a file" accept="application/pdf,image/*,.docx,.xlsx" className="text-sm file:mr-2 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1 file:text-sm" />
        <SubmitButton variant="secondary" size="sm">Post</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function AssignForm({ action, employees, assigned, maker, checker }: { action: Act; employees: Option[]; assigned: string[]; maker: string; checker: string }) {
  return (
    <ActionForm action={action}>
      <PeoplePicker label="Assigned to" name="assigneeIds[]" options={employees} defaultValue={assigned} />
      <SearchSelect label="Maker" name="makerEmployeeId" defaultValue={maker} options={employees} emptyLabel="No maker" />
      <SearchSelect label="Checker" name="checkerEmployeeId" defaultValue={checker} options={employees} emptyLabel="No checker" hint="The same person can be maker and checker" />
      <SubmitButton variant="secondary" size="sm">Save assignment</SubmitButton>
    </ActionForm>
  );
}

export function ReminderForm({ action, now }: { action: Act; now: string }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <ReminderRows now={now} initialRows={1} />
      <SelectField label="Who to remind" name="audience" placeholder={null} defaultValue="team" options={[
        { value: "team", label: "Everyone on this task" }, { value: "me", label: "Only me" },
      ]} />
      <TextField label="Note" name="note" />
      <SubmitButton variant="secondary" size="sm">Set reminder</SubmitButton>
    </ActionForm>
  );
}

export function SharingForm({ action, shared }: { action: Act; shared: boolean }) {
  return (
    <ActionForm action={action}>
      <Checkbox name="clientVisible" label="Show this task in the client portal" defaultChecked={shared} />
      <Checkbox name="requestReview" label="Ask the client to review / confirm the delivered work" />
      <SubmitButton variant="secondary" size="sm">Save</SubmitButton>
    </ActionForm>
  );
}

/**
 * Department work steps of a compliance / notice task: every step in order (done, current, to come) and,
 * for the people on the task, a form to move to the step reached with the evidence noted.
 */
export function StageForm({ action, stages, current, canEdit, needs, filedAt }: { action: Act; stages: { name: string; doneBy: string; evidence: string; status: string }[]; current: number; canEdit: boolean; needs: string | null; filedAt: number | null }) {
  const first = String(Math.min(current + 1, stages.length));
  const [step, setStep] = useState(first);
  // After a step is saved the next one is offered.
  const [seen, setSeen] = useState(current);
  if (seen !== current) { setSeen(current); setStep(first); }
  return (
    <div className="space-y-3">
      <ol className="space-y-1" aria-label="Work steps">
        {stages.map((s, i) => {
          const n = i + 1;
          const state = n <= current ? "done" : n === current + 1 ? "next" : "later";
          return (
            <li key={s.name} className={`flex items-start gap-2 rounded-md px-2 py-1 text-sm ${state === "next" ? "bg-brand-50" : ""}`} aria-current={n === current ? "step" : undefined}>
              <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${state === "done" ? "bg-ok text-white" : state === "next" ? "border-2 border-brand-700 text-brand-700" : "border border-line text-muted"}`} aria-hidden>{state === "done" ? "✓" : n}</span>
              <span className="min-w-0">
                <span className={state === "later" ? "text-muted" : "text-ink"}>{s.name}</span>
                <span className="block text-xs text-muted">{s.doneBy} · {s.evidence}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {canEdit && (
        <ActionForm action={action} resetOnSuccess>
          <SelectField
            label="Step reached"
            name="stageNo"
            placeholder={null}
            value={step}
            onChange={(e) => setStep(e.target.value)}
            options={[{ value: "0", label: "Not started" }, ...stages.map((s, i) => ({ value: String(i + 1), label: `${i + 1}. ${s.name}` }))]}
          />
          {needs && filedAt && Number(step) >= filedAt && <FilingFields label={needs} idPrefix="step" />}
          <TextField label="Evidence / note" name="note" placeholder="e.g. challan CPIN, working file" />
          <SubmitButton size="sm">Update step</SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}
