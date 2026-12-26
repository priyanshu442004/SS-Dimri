"use client";

import { useState, useTransition } from "react";
import { SearchSelect } from "@/components/pickers";
import { buttonClass } from "@/components/ui";
import { toast } from "@/components/toaster";
import { useViewOnly } from "@/components/view-only";
import { giveWaitingTasksAction } from "./actions";

const FORM = "give-waiting";
export function GiveTick({ id, name }: { id: string; name: string }) {
  return useViewOnly() ? null : <input type="checkbox" form={FORM} name="client" value={id} aria-label={`Tick ${name}`} className="size-4 accent-brand-700" />;
}

/** Gives the waiting tasks of the ticked clients to one person. */
export function GiveBar({ people }: { people: { value: string; label: string }[] }) {
  const [pending, start] = useTransition();
  const [key, setKey] = useState(0);
  if (useViewOnly()) return null;
  return (
    <form id={FORM} className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-3" onSubmit={(e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget), clientIds = fd.getAll("client").map(String), employeeId = String(fd.get("employeeId") ?? "");
      if (!clientIds.length) { toast("Tick the clients first.", "error"); return; }
      if (!employeeId) { toast("Choose who gets the tasks.", "error"); return; }
      start(async () => {
        const r = await giveWaitingTasksAction({ clientIds, employeeId });
        toast(r.message ?? (r.ok === false ? "That didn't work." : "Given."), r.ok === false ? "error" : "success");
        if (r.ok !== false) setKey((k) => k + 1);
      });
    }}>
      <div className="w-72 max-w-full"><SearchSelect key={key} label="Give the ticked clients' tasks to" name="employeeId" options={people} placeholder="Search a team member…" /></div>
      <button type="submit" disabled={pending} className={buttonClass("primary", "md")}>{pending ? "Giving…" : "Give tasks"}</button>
    </form>
  );
}
