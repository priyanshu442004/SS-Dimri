"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { clsx } from "clsx";
import { CalendarPlus, CircleX, HandHelping, Undo2, UserRoundCheck } from "lucide-react";
import { ActionForm, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";
import { SearchSelect } from "@/components/pickers";
import { MIN_REASON, type Decision } from "@/lib/domain/task-escalation";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type Option = { value: string; label: string; level?: string | null };

/** "I can't do this task": the reason is always needed; who could do it instead is optional. */
export function EscalateForm({ action, people, to }: { action: Act; people: Option[]; to: string }) {
  return (
    <ActionForm action={action}>
      <TextArea voice label="Why can't you do this task?" name="reason" required rows={3} minLength={MIN_REASON} maxLength={2000} placeholder="e.g. I am at Tri International till Friday and this is due tomorrow" hint={`Needed: at least ${MIN_REASON} characters. ${to} sees it.`} />
      <SearchSelect label="Who could do it instead? (optional)" name="suggestedEmployeeId" options={people} emptyLabel="Nobody in particular" placeholder="Type a name…" />
      <SubmitButton variant="secondary">Send to {to}</SubmitButton>
      <p className="text-xs text-muted">The task stays with you until a decision is made. You are notified of it.</p>
    </ActionForm>
  );
}

/** What the giver of the task does about it: pick one, fill what it needs, save. */
export function EscalationDecisionForm({ action, people, raiser, suggested, now, mayCallOff, orderLink }: {
  action: Act; people: Option[]; raiser: string; suggested: { id: string; name: string } | null; now: string; mayCallOff: boolean; orderLink: string | null;
}) {
  const [choice, setChoice] = useState<Decision | "">("");
  const id = useId();
  const options: { key: Decision; label: string; hint: string; icon: React.ReactNode }[] = [
    { key: "REASSIGNED", label: "Give to someone else", hint: suggested ? `${suggested.name} is suggested` : `${raiser} is taken off the task`, icon: <UserRoundCheck /> },
    { key: "HELP_ADDED", label: "Add someone to help", hint: `${raiser} keeps it, with help`, icon: <HandHelping /> },
    { key: "MORE_TIME", label: "Give more time", hint: "Set a new due date", icon: <CalendarPlus /> },
    { key: "KEPT", label: `Keep it with ${raiser}`, hint: "Say why; the request is refused", icon: <Undo2 /> },
    ...(mayCallOff ? [{ key: "CALLED_OFF" as const, label: "Call off the task", hint: "Nobody needs to do it", icon: <CircleX /> }] : []),
  ];
  const save: Record<Decision, string> = { REASSIGNED: "Give the task", HELP_ADDED: "Add the helper", MORE_TIME: "Save the new date", KEPT: "Keep it with them", CALLED_OFF: "Call off the task" };
  return (
    <ActionForm action={action}>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">What should happen?</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {options.map((o) => (
            <label key={o.key} htmlFor={`${id}-${o.key}`} className={clsx("flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-sm transition-colors has-focus-visible:outline-2 has-focus-visible:outline-brand-700", choice === o.key ? "border-brand-700 bg-brand-50" : "border-line hover:bg-subtle")}>
              <input id={`${id}-${o.key}`} type="radio" name="decision" value={o.key} checked={choice === o.key} onChange={() => setChoice(o.key)} className="sr-only" />
              <span aria-hidden className="mt-0.5 text-muted [&>svg]:size-4">{o.icon}</span>
              <span><span className="block font-medium">{o.label}</span><span className="block text-xs text-muted">{o.hint}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      {(choice === "REASSIGNED" || choice === "HELP_ADDED") && (
        <SearchSelect key={choice} label={choice === "REASSIGNED" ? "Give it to" : "Who helps?"} name="employeeId" required options={people} defaultValue={suggested?.id ?? ""} placeholder="Type a name…" />
      )}
      {choice === "MORE_TIME" && <TextField label="New due date" name="dueAt" type="datetime-local" min={now} required />}
      {choice && (
        <>
          <TextArea key={choice === "KEPT" ? "why" : "note"} voice label={choice === "KEPT" ? `Why it stays with ${raiser}` : `Note for ${raiser} (optional)`} name="note" rows={2} required={choice === "KEPT"} placeholder={choice === "KEPT" ? "e.g. Please do this first, I moved your other task to tomorrow" : undefined} />
          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton size="sm" variant={choice === "CALLED_OFF" ? "danger" : "primary"} confirm={choice === "CALLED_OFF" ? "Call off this task? Everyone on it is told; it stays in the history." : undefined}>{save[choice]}</SubmitButton>
            {choice === "KEPT" && orderLink && <Link href={orderLink} className="text-xs font-medium text-brand-700 hover:underline">Change {raiser}&apos;s order of work first</Link>}
          </div>
        </>
      )}
    </ActionForm>
  );
}
