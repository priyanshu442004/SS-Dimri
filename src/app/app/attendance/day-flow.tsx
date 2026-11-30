import type { ReactNode } from "react";
import { clsx } from "clsx";
import { Check, Lock } from "lucide-react";

// The day as three steps — Mark in → Lunch → Mark out (client feedback 1 Dec 2026). Every step is on
// the page from the morning: the one to do now is open, the ones done are greyed out with what was
// recorded, and the ones not reached yet are greyed out and locked.

export type StepState = "active" | "done" | "locked";

export function DayFlow({ children }: { children: ReactNode }) {
  return <ol className="relative space-y-3" aria-label="Your day">{children}</ol>;
}

export function DayStep({ n, title, state, summary, hint, last, children }: {
  n: number;
  title: string;
  state: StepState;
  /** What was recorded (a done step) or why it is not open yet (a locked step). */
  summary?: ReactNode;
  /** Short line beside the title (e.g. "13:00–13:30"). */
  hint?: ReactNode;
  last?: boolean;
  /** The step's form, shown only while it is the active step. */
  children?: ReactNode;
}) {
  return (
    <li className="relative pl-11" aria-current={state === "active" ? "step" : undefined}>
      {!last && <span aria-hidden className={clsx("absolute bottom-[-0.75rem] left-[15px] top-9 w-0.5 rounded-full", state === "done" ? "bg-ok/40" : "bg-line")} />}
      <span aria-hidden className={clsx("absolute left-0 top-1 grid size-8 place-items-center rounded-full border-2 text-sm font-semibold transition-colors",
        state === "done" ? "border-ok bg-ok text-white" : state === "active" ? "border-brand-600 bg-surface text-brand-700 shadow-[0_0_0_4px_rgb(37_99_235/.12)]" : "border-line bg-subtle text-muted")}>
        {state === "done" ? <Check className="size-4" strokeWidth={3} /> : state === "locked" ? <Lock className="size-3.5" /> : n}
      </span>
      <div className={clsx("rounded-xl border transition-colors",
        state === "active" ? "border-brand-200 bg-surface p-3.5 shadow-[0_12px_28px_-24px_rgb(15_29_51/.6)]" : "border-line bg-subtle/60 px-3.5 py-2.5")}>
        <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className={clsx("text-sm font-semibold", state === "active" ? "text-ink" : "text-muted")}>
            {title}{state === "done" && <span className="sr-only"> (done)</span>}{state === "locked" && <span className="sr-only"> (not yet)</span>}
          </span>
          {hint && <span className="text-xs text-muted">{hint}</span>}
        </p>
        {summary && <div className={clsx("mt-1 text-sm", state === "done" ? "text-ink/70" : "text-muted")}>{summary}</div>}
        {state === "active" && children && <div className="mt-3">{children}</div>}
      </div>
    </li>
  );
}

/** A greyed-out, unclickable copy of a step's button, so the whole day reads the same before and after. */
export function LockedButton({ children, tone = "neutral" }: { children: ReactNode; tone?: "in" | "out" | "neutral" }) {
  return (
    <span aria-disabled="true" className={clsx("mt-2 inline-flex h-10 cursor-not-allowed select-none items-center gap-2 rounded-lg border px-4 text-sm font-medium opacity-60",
      tone === "out" ? "border-danger/20 bg-danger/5 text-danger/70" : tone === "in" ? "border-ok/20 bg-ok/5 text-ok/80" : "border-line bg-surface text-muted")}>
      {children}
    </span>
  );
}
