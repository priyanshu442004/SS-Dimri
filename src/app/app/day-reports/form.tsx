"use client";

import { ActionForm, SubmitButton, TextArea, type FormState } from "@/components/form";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;

export function DayReportReviewForm({ action }: { action: Act }) {
  return (
    <ActionForm action={action}>
      <TextArea label="Review remark (optional)" name="remark" rows={3} />
      <SubmitButton>Mark reviewed</SubmitButton>
    </ActionForm>
  );
}
