"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { SelectField } from "@/components/form";
import { LAST } from "@/lib/domain/task-order";

export type WorkLoad = Record<string, { name: string; tasks: string[]; count: number }>;

const PLACES = [
  { value: "1", label: "P1 – do this first" },
  ...Array.from({ length: 9 }, (_, i) => ({ value: String(i + 2), label: `P${i + 2}` })),
  { value: String(LAST), label: "Last, after all other tasks" },
];

/** Where the new task goes in the order of work of the people it is given to (client, 21 Dec 2026). */
export function OrderField({ assignees, load }: { assignees: string[]; load: WorkLoad }) {
  const busy = assignees.map((id) => load[id]).filter((l) => l && l.count > 0);
  return (
    <div className="sm:col-span-2">
      <SelectField label="Order of work (P1, P2, P3 …)" name="order" placeholder={null} defaultValue="" className="max-w-md"
        hint="Automatic: urgent work goes to the front, other work after tasks of the same or higher priority."
        options={[{ value: "", label: "Automatic, by priority" }, ...PLACES]} />
      {busy.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-muted" aria-label="Open tasks of the people chosen">
          {busy.slice(0, 4).map((l) => (
            <li key={l.name}><strong className="text-ink">{l.name}</strong> now has: {l.tasks.map((t, i) => `P${i + 1} ${t}`).join(" · ")}{l.count > l.tasks.length && ` · and ${l.count - l.tasks.length} more`}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Row = { key: number; title: string; priority: string; dueAt: string };

/** Several tasks for the same people in one go: P1, P2, P3 … in the order they are written. */
export function MoreTasks({ min }: { min: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  const change = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const cls = "h-10 rounded-lg border border-line bg-surface px-2 text-sm focus:border-ink focus:outline-none";
  return (
    <div className="space-y-2">
      <input type="hidden" name="moreTasks" value={JSON.stringify(rows.map(({ title, priority, dueAt }) => ({ title, priority, dueAt })))} />
      {rows.length > 0 && (
        <fieldset className="space-y-2 rounded-lg border border-line p-3">
          <legend className="px-1 text-sm font-medium">Next tasks for the same people</legend>
          <p className="text-xs text-muted">Each becomes its own task, after the one above it. Client, maker and checker are the same.</p>
          {rows.map((r, i) => (
            <div key={r.key} className="flex flex-wrap items-center gap-2">
              <span className="w-6 text-xs font-semibold text-muted">{i + 2}.</span>
              <input value={r.title} maxLength={200} onChange={(e) => change(r.key, { title: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} placeholder="Task" aria-label={`Task ${i + 2}`} className={`${cls} min-w-0 flex-1 basis-56`} />
              <select value={r.priority} onChange={(e) => change(r.key, { priority: e.target.value })} aria-label={`Priority of task ${i + 2}`} className={cls}>
                <option value="URGENT">Urgent</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option>
              </select>
              <input type="datetime-local" value={r.dueAt} min={min} onChange={(e) => change(r.key, { dueAt: e.target.value })} aria-label={`Due date of task ${i + 2}`} className={cls} />
              <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label={`Remove task ${i + 2}`} className="grid size-10 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-danger"><Trash2 className="size-4" aria-hidden /></button>
            </div>
          ))}
        </fieldset>
      )}
      {rows.length < 20 && (
        <button type="button" onClick={() => setRows((rs) => [...rs, { key: Date.now() + rs.length, title: "", priority: "MEDIUM", dueAt: "" }])} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-brand-700 hover:bg-subtle">
          <Plus className="size-4" aria-hidden /> Add another task for the same people
        </button>
      )}
    </div>
  );
}
