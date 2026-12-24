"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActionForm, Checkbox, SelectField, SubmitButton, TextArea, TextField } from "@/components/form";
import { PeoplePicker, SearchSelect } from "@/components/pickers";
import { toast } from "@/components/toaster";
import { VoiceRecorder } from "@/components/voice-note";
import { dictationBusy, finishDictation } from "@/components/voice-typing";
import { dateTimeLocalInTz } from "@/lib/dates";
import { t } from "@/lib/i18n";
import { createTaskAction } from "../actions";
import { ReminderRows } from "../reminder-rows";
import { MoreTasks, OrderField, type WorkLoad } from "./order-fields";

type Option = { value: string; label: string; level?: string | null };

/**
 * Start defaults to the current date and time and may not be earlier than now.
 * While the start is left at its default it keeps moving with the clock.
 */
function useStart(initialNow: string, timezone: string) {
  const [now, setNow] = useState(initialNow);
  const [start, setStart] = useState(initialNow);
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    const tick = () => {
      const n = dateTimeLocalInTz(new Date(), timezone);
      setNow(n);
      if (!edited) setStart(n);
    };
    const id = setInterval(tick, 15_000);
    return () => clearInterval(id);
  }, [edited, timezone]);
  // datetime-local values compare correctly as strings (same fixed format).
  const tooEarly = !!start && start < now;
  return { now, start, tooEarly, change: (v: string) => { setStart(v); setEdited(true); } };
}

export function TaskForm({ employees, clients, defaultClient, now: initialNow, timezone = "Asia/Kolkata", canShare = true, standardTasks = [], defaultPerson = "", load = {}, defaultTitle = "", defaultDetails = "", observation = "" }: {
  /** Filled in when the task is made from an observation or a pending item. */
  defaultTitle?: string;
  defaultDetails?: string;
  /** The client observation this task answers: it is linked to it. */
  observation?: string;
  /** Given to this person from the start (from their order of work or the post-lunch review). */
  defaultPerson?: string;
  /** Open tasks of each person, in order (leads only). */
  load?: WorkLoad;
  /** Standard tasks to pick instead of typing (tracker S.No. 95): grouped, e.g. GST → GSTR-1 (monthly). */
  standardTasks?: { group: string; items: string[] }[];
  employees: Option[];
  clients: Option[];
  defaultClient: string;
  now: string;
  timezone?: string;
  canShare?: boolean;
}) {
  const start = useStart(initialNow, timezone);
  const defaultClients = useMemo(() => (defaultClient ? [defaultClient] : []), [defaultClient]);
  // The maker follows the assignee when one person is deputed on the job, until it is set by hand.
  const defaultPeople = useMemo(() => (defaultPerson ? [defaultPerson] : []), [defaultPerson]);
  const [assignees, setAssignees] = useState<string[]>(defaultPeople);
  const [maker, setMaker] = useState("");
  const [makerEdited, setMakerEdited] = useState(false);
  const onAssignees = useCallback((v: string[]) => setAssignees(v), []);
  const shownMaker = makerEdited ? maker : assignees.length === 1 ? assignees[0] : "";
  const [title, setTitle] = useState(defaultTitle);

  return (
    // Capture phase: a start in the past stops the submission before it reaches the server.
    <div
      onSubmitCapture={(e) => {
        // Still listening or typing the last words: finish that first, then send the form as clicked.
        if (dictationBusy()) {
          e.preventDefault();
          e.stopPropagation();
          const form = e.target as HTMLFormElement;
          const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
          toast("Adding your last spoken words, then creating the task…", "info");
          void finishDictation().then(() => form.isConnected && form.requestSubmit(submitter ?? undefined));
          return;
        }
        if (!start.tooEarly) return;
        e.preventDefault();
        e.stopPropagation();
        toast(t("The start date and time cannot be earlier than now."), "error");
      }}
    >
      <ActionForm action={createTaskAction}>
        {observation && <input type="hidden" name="observationId" value={observation} />}
        <div className="grid gap-4 sm:grid-cols-2">
          {standardTasks.length > 0 && (
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-sm font-medium text-ink">Standard task</span>
              <select value="" onChange={(e) => e.target.value && setTitle(e.target.value)} className="h-10 w-full rounded-md border border-line bg-surface px-2 text-sm" aria-label="Pick a standard task">
                <option value="">Pick a standard task (fills the task name) — or type your own below</option>
                {standardTasks.map((g) => <optgroup key={g.group} label={g.group}>{g.items.map((i) => <option key={i} value={i}>{i}</option>)}</optgroup>)}
              </select>
            </label>
          )}
          <TextField voice label="Task" name="title" className="sm:col-span-2" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. GSTR-3B for September" hint="Pick a standard task above or type it; add the month / period. Can be left blank if you record a voice note." />
          <div className="sm:col-span-2">
            <span className="mb-1 block text-sm font-medium text-ink">Voice note</span>
            <VoiceRecorder />
          </div>
          <PeoplePicker label="Client(s)" name="clientIds[]" options={clients} defaultValue={defaultClients} placeholder="Type a client name…"
            hint="Leave empty for internal work. Several clients = the same task is created for each client" />
          <div className="grid grid-cols-2 gap-3">
            <SelectField label="Priority" name="priority" placeholder={null} defaultValue="MEDIUM" options={[
              { value: "HIGH", label: "High" }, { value: "MEDIUM", label: "Medium" }, { value: "LOW", label: "Low" },
            ]} />
            <div className="pt-7"><Checkbox name="isAsap" label="Urgent (ASAP)" /></div>
          </div>
          <div>
            <TextField
              label="Start"
              name="startAt"
              type="datetime-local"
              value={start.start}
              min={start.now}
              onChange={(e) => start.change(e.target.value)}
              aria-invalid={start.tooEarly || undefined}
              hint={start.tooEarly ? undefined : "Defaults to now; cannot be earlier than now"}
            />
            {start.tooEarly && <p role="alert" className="app-rise mt-1 text-xs text-danger">The start cannot be earlier than now ({start.now.replace("T", " ")}).</p>}
          </div>
          <TextField label="Due by" name="dueAt" type="datetime-local" />
          <TextArea voice label="Details / written work" name="description" rows={4} defaultValue={defaultDetails} className="sm:col-span-2" />
        </div>

        <PeoplePicker label="Assign to (one or more)" name="assigneeIds[]" options={employees} defaultValue={defaultPeople} onChange={onAssignees} hint="Type part of a name, then press Enter or click" />
        {canShare && assignees.length > 0 && <OrderField assignees={assignees} load={load} />}
        <MoreTasks min={start.now} />

        <div className="grid gap-4 sm:grid-cols-2">
          <SearchSelect
            label="Maker"
            name="makerEmployeeId"
            options={employees}
            value={shownMaker}
            onChange={(v) => { setMaker(v); setMakerEdited(true); }}
            emptyLabel="No maker"
            hint="Follows the assignee when only one person is deputed"
          />
          <SearchSelect label="Checker" name="checkerEmployeeId" options={employees} emptyLabel="No checker" hint="Reviews and approves the work. The same person can be maker and checker" />
          <TextArea voice label="Writing for (client side) — remark" name="writingForRemark" rows={2} />
          <TextArea voice label="Writing from (team side) — remark" name="writingFromRemark" rows={2} />
          <ReminderRows now={start.now} />
          <div>
            <label htmlFor="attachments" className="mb-1 block text-sm font-medium">Attach images or documents</label>
            <input id="attachments" name="attachments" type="file" multiple accept="application/pdf,image/*,.docx,.xlsx" className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm" />
          </div>
        </div>
        {canShare && <Checkbox name="clientVisible" label="Share with the client in their portal (title, status, due date and client-visible remarks only)" />}
        <SubmitButton>Create task</SubmitButton>
      </ActionForm>
    </div>
  );
}
