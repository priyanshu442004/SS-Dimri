"use client";

import { useState } from "react";
import { clsx } from "clsx";
import { FileText, Paperclip } from "lucide-react";
import { ActionForm, Checkbox, FormError, SelectField, SubmitButton, TextArea, TextField, inputCls, type FormState } from "@/components/form";
import { salaryText, readRupees } from "@/lib/domain/job-openings";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;

export type PositionValues = {
  title: string;
  designation: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryPeriod: string;
  description: string;
  jd: { id: string; name: string } | null;
};

const EMPTY: PositionValues = { title: "", designation: "", salaryMin: null, salaryMax: null, salaryPeriod: "MONTH", description: "", jd: null };

/** Create or edit an open position (administrators). A new one can be published at once or kept as a draft. */
export function PositionForm({ action, designations, initial, isNew }: { action: Act; designations: string[]; initial?: PositionValues; isNew: boolean }) {
  const v = initial ?? EMPTY;
  const [mode, setMode] = useState<"RANGE" | "NONE">(v.salaryMin !== null || v.salaryMax !== null ? "RANGE" : "NONE");
  const [min, setMin] = useState(v.salaryMin?.toString() ?? "");
  const [max, setMax] = useState(v.salaryMax?.toString() ?? "");
  const [period, setPeriod] = useState(v.salaryPeriod);
  const [jdName, setJdName] = useState<string | null>(null);
  const [removeJd, setRemoveJd] = useState(false);
  const lo = readRupees(min);
  const hi = readRupees(max);
  const preview = mode === "NONE" ? "Not specified" : Number.isNaN(lo) || Number.isNaN(hi) ? null : salaryText(lo, hi, period);

  return (
    <ActionForm action={action}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Position / job title" name="title" required defaultValue={v.title} maxLength={200} placeholder="e.g. GST Executive – Naraina office" />
        <div>
          <TextField label="Designation" name="designation" required defaultValue={v.designation} maxLength={200} list="position-designations" placeholder="e.g. Executive" hint="Pick from the firm's designations or type one" />
          <datalist id="position-designations">{designations.map((d) => <option key={d} value={d} />)}</datalist>
        </div>
      </div>

      <fieldset className="rounded-xl border border-line p-3.5">
        <legend className="px-1 text-sm font-medium">Expected salary</legend>
        <div className="relative grid max-w-sm grid-cols-2 rounded-xl border border-line bg-subtle p-1" role="radiogroup" aria-label="Expected salary">
          <span aria-hidden className={clsx("absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-lg bg-surface shadow-[0_2px_8px_-3px_rgb(15_29_51/.3)] transition-transform duration-300", mode === "NONE" && "translate-x-full")} />
          {([["RANGE", "Salary range"], ["NONE", "Not specified"]] as const).map(([k, label]) => (
            <label key={k} className={clsx("relative z-10 flex cursor-pointer items-center justify-center rounded-lg py-1.5 text-sm font-medium transition-colors", mode === k ? "text-ink" : "text-muted hover:text-ink")}>
              <input type="radio" name="salaryMode" value={k} checked={mode === k} onChange={() => setMode(k)} className="sr-only" />{label}
            </label>
          ))}
        </div>
        {mode === "RANGE" ? (
          <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_10rem]">
            <TextField label="From (₹)" name="salaryMin" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} placeholder="e.g. 25000" />
            <TextField label="To (₹)" name="salaryMax" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} placeholder="e.g. 35000" />
            <SelectField label="Per" name="salaryPeriod" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder={null} options={[{ value: "MONTH", label: "Month" }, { value: "YEAR", label: "Year (CTC)" }]} />
          </div>
        ) : <input type="hidden" name="salaryPeriod" value={period} />}
        <p className="mt-2 text-xs text-muted">The team sees: <span className="font-medium text-ink">{preview ?? "—"}</span>{mode === "RANGE" ? " · Fill one box only for “From …” or “Up to …”. You can type 3.5 lakh or 35k." : ""}</p>
      </fieldset>

      <TextArea label="Job description (JD)" name="description" required rows={9} defaultValue={v.description}
        placeholder={"Role and responsibilities, qualification, experience, skills, office / location, timings…"} hint="Shown in full to the team on the position's page." />

      <div>
        <p className="mb-1.5 text-sm font-medium">JD document <span className="font-normal text-muted">(optional)</span></p>
        {v.jd && !jdName && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-paper/60 px-3 py-2 text-sm">
            <FileText className="size-4 text-muted" aria-hidden />
            <a href={`/api/files/${v.jd.id}`} target="_blank" rel="noreferrer" className={clsx("min-w-0 flex-1 truncate text-brand-700 hover:underline", removeJd && "line-through opacity-60")}>{v.jd.name}</a>
            <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={removeJd} onChange={(e) => setRemoveJd(e.target.checked)} className="accent-ink" /> Remove</label>
          </div>
        )}
        {removeJd && !jdName && <input type="hidden" name="removeJd" value="on" />}
        <label className={clsx(inputCls, "flex cursor-pointer items-center gap-2 text-sm")}>
          <Paperclip className="size-4 shrink-0 text-muted" aria-hidden />
          <span className={clsx("min-w-0 flex-1 truncate", !jdName && "text-muted")}>{jdName ?? (v.jd ? "Replace with another file…" : "Attach the JD (PDF, Word .docx or an image, up to 10 MB)")}</span>
          <input type="file" name="jd" accept=".pdf,.docx,.jpg,.jpeg,.png,.webp" className="sr-only" onChange={(e) => setJdName(e.target.files?.[0]?.name ?? null)} />
        </label>
        <FormError name="jd" />
      </div>

      {isNew && <Checkbox name="publish" defaultChecked label="Publish now — every team member sees it in Careers and is notified. Untick to keep it as a draft only administrators see." />}

      <div className="flex flex-wrap gap-2">
        <SubmitButton>{isNew ? "Create position" : "Save changes"}</SubmitButton>
      </div>
    </ActionForm>
  );
}
