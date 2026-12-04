"use client";

import { ActionForm, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";

type Act = (prev: FormState, fd: FormData) => Promise<FormState>;

/** Title + one rule per line. With `sectionKey`, it changes that section; without, it adds a new one. */
export function RuleSectionForm({ action, sectionKey, title, text, submit }: { action: Act; sectionKey?: string; title?: string; text?: string; submit: string }) {
  return (
    <ActionForm action={action} resetOnSuccess={!sectionKey} className="space-y-3">
      {sectionKey && <input type="hidden" name="key" value={sectionKey} />}
      <TextField label="Section title" name="title" required defaultValue={title} maxLength={200} placeholder="e.g. Mobile phones at work" />
      <TextArea label="Rules (one rule per line)" name="points" required rows={Math.min(16, Math.max(5, (text?.split("\n").length ?? 0) + 2))} defaultValue={text}
        hint="Each line becomes one rule. Put **two stars** around words to make them bold." />
      <SubmitButton>{submit}</SubmitButton>
    </ActionForm>
  );
}
