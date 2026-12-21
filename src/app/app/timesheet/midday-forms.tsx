"use client";

import { useState } from "react";
import { ActionForm, SubmitButton, TextArea, type FormState } from "@/components/form";
import { MIN_REMARK } from "@/lib/domain/midday-review";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;

/** On track in one press; "needs attention" asks what is wrong, and the person is told. */
export function MiddayForm({ action, name, again }: { action: Act; name: string; again: boolean }) {
  const [attention, setAttention] = useState(false);
  return (
    <ActionForm action={action}>
      {attention && <TextArea voice label={`What needs ${name}'s attention?`} name="remark" rows={2} required autoFocus placeholder="e.g. Finish the GSTR-3B of Tri International first" hint={`At least ${MIN_REMARK} characters. ${name} is told now, so there is time to put it right today.`} />}
      <div className="flex flex-wrap items-center gap-2">
        {attention ? (
          <>
            <SubmitButton size="sm" name="outcome" value="ATTENTION">Send to {name}</SubmitButton>
            <button type="button" onClick={() => setAttention(false)} className="min-h-9 rounded-md px-2 text-sm text-muted hover:text-ink">Back</button>
          </>
        ) : (
          <>
            <SubmitButton size="sm" name="outcome" value="ON_TRACK" variant={again ? "secondary" : "primary"}>On track</SubmitButton>
            <button type="button" onClick={() => setAttention(true)} className="inline-flex min-h-9 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-subtle">Needs attention…</button>
          </>
        )}
      </div>
    </ActionForm>
  );
}
