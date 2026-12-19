"use client";

import { useId, useState } from "react";
import { ActionForm, inputCls, SubmitButton, type FormState } from "@/components/form";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;

/** Approve, or send back with a remark, straight from the list (client, 18 Dec 2026, S.No. 201). */
export function ReviewRow({ action, title }: { action: Act; title: string }) {
  const [back, setBack] = useState(false);
  const id = useId();
  if (!back) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <ActionForm action={action} className="contents">
          <input type="hidden" name="action" value="approve" />
          <SubmitButton size="sm">Approve<span className="sr-only">: {title}</span></SubmitButton>
        </ActionForm>
        <button type="button" onClick={() => setBack(true)} className="whitespace-nowrap text-sm font-medium text-danger hover:underline" aria-label={`Send back: ${title}`}>Send back</button>
      </div>
    );
  }
  return (
    <ActionForm action={action} className="min-w-52 space-y-2">
      <input type="hidden" name="action" value="request_changes" />
      <label htmlFor={id} className="block text-xs font-medium">What needs to change?</label>
      <textarea id={id} name="comment" rows={2} required autoFocus className={inputCls} />
      <div className="flex items-center gap-2">
        <SubmitButton>Send back</SubmitButton>
        <button type="button" onClick={() => setBack(false)} className="text-sm text-muted hover:text-ink">Cancel</button>
      </div>
    </ActionForm>
  );
}
