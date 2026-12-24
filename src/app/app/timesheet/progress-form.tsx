"use client";

import { ActionForm, SubmitButton, TextArea, type FormState } from "@/components/form";

/** The member's update after lunch: the counts come from the to-do list, the words from the person. */
export function ProgressForm({ action, note, sent }: { action: (p: FormState, fd: FormData) => Promise<FormState>; note: string; sent: boolean }) {
  return (
    <ActionForm action={action}>
      <TextArea label="What is pending, and why" name="note" rows={2} defaultValue={note} voice maxLength={1000} placeholder="e.g. GST data of two clients awaited, will finish by 5 pm" />
      <SubmitButton>{sent ? "Change the update" : "Send progress update"}</SubmitButton>
    </ActionForm>
  );
}
