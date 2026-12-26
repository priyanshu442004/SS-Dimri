"use client";

import { useState } from "react";
import { FilingFields } from "../tasks/filing-fields";
import { ActionForm, SelectField, SubmitButton, TextField, type FormState } from "@/components/form";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;

/**
 * Morning plan → Trackers (client, 8 Dec 2026): the step a compliance task has reached, updated straight
 * from the to-do line. It is the same step as on the task page, so the Trackers follow it by themselves.
 */
export function PlanStepForm({ action, stages, current, needs, filedAt }: { action: Act; stages: { name: string }[]; current: number; needs: string | null; filedAt: number | null }) {
  const [step, setStep] = useState(String(Math.min(current + 1, stages.length)));
  return (
    <ActionForm action={action} resetOnSuccess>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
        <SelectField
          label="Step reached"
          name="stageNo"
          placeholder={null}
          value={step}
          onChange={(e) => setStep(e.target.value)}
          options={[{ value: "0", label: "Not started" }, ...stages.map((s, i) => ({ value: String(i + 1), label: `${i + 1}. ${s.name}` }))]}
        />
        <TextField label="Evidence / note" name="note" placeholder="e.g. challan CPIN …" />
        <SubmitButton size="sm">Update step</SubmitButton>
      </div>
      {needs && filedAt && Number(step) >= filedAt && <FilingFields label={needs} />}
    </ActionForm>
  );
}
