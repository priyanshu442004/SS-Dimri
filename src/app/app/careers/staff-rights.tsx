"use client";

import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { Lock, Search } from "lucide-react";
import { ActionForm, SubmitButton, type FormState } from "@/components/form";
import { Avatar } from "@/components/ui";

// Careers → Staff permissions (client feedback 7 Dec 2026): per staff member, may they upload resumes
// and may they download the resume data (Excel)? Search, Select all / Unselect all per column, Save.

type Row = { membershipId: string; name: string; email: string; role: string; department: string | null; upload: boolean; download: boolean; locked: boolean };
type Act = (p: FormState, fd: FormData) => Promise<FormState>;
const ROLE: Record<string, string> = { OWNER: "Owner", ADMIN: "Administrator", MANAGER: "Team Leader / Manager", SENIOR: "Senior", STAFF: "Staff" };

export function StaffRightsForm({ action, rows }: { action: Act; rows: Row[] }) {
  const editable = rows.filter((r) => !r.locked);
  const [upload, setUpload] = useState(() => new Set(editable.filter((r) => r.upload).map((r) => r.membershipId)));
  const [download, setDownload] = useState(() => new Set(editable.filter((r) => r.download).map((r) => r.membershipId)));
  const [q, setQ] = useState("");
  const [dept, setDept] = useState("");
  const departments = useMemo(() => [...new Set(rows.map((r) => r.department).filter((d): d is string => !!d))].sort(), [rows]);
  const needle = q.trim().toLowerCase();
  const shown = rows.filter((r) => (!needle || r.name.toLowerCase().includes(needle) || r.email.toLowerCase().includes(needle)) && (!dept || r.department === dept));
  const shownEditable = shown.filter((r) => !r.locked);

  const setAll = (which: "upload" | "download", on: boolean) => {
    const [cur, set] = which === "upload" ? [upload, setUpload] : [download, setDownload];
    const next = new Set(cur);
    for (const r of shownEditable) if (on) next.add(r.membershipId); else next.delete(r.membershipId);
    set(next);
  };
  const toggle = (which: "upload" | "download", id: string, on: boolean) => {
    const [cur, set] = which === "upload" ? [upload, setUpload] : [download, setDownload];
    const next = new Set(cur);
    if (on) next.add(id); else next.delete(id);
    set(next);
  };

  const columnHead = (which: "upload" | "download", label: string, hint: string) => {
    const set = which === "upload" ? upload : download;
    const on = shownEditable.filter((r) => set.has(r.membershipId)).length;
    return (
      <th scope="col" className="w-56 border-b border-line bg-paper/80 px-3 py-2.5 text-left align-top text-xs font-medium text-muted">
        <span className="block text-ink">{label}</span>
        <span className="block font-normal">{hint}</span>
        <span className="mt-1.5 flex flex-wrap gap-1">
          <button type="button" disabled={!shownEditable.length || on === shownEditable.length} onClick={() => setAll(which, true)} className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] font-medium text-brand-700 hover:bg-subtle disabled:opacity-40">Select all</button>
          <button type="button" disabled={!on} onClick={() => setAll(which, false)} className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink hover:bg-subtle disabled:opacity-40">Unselect all</button>
          <span className="self-center text-[11px] tabular-nums">{on}/{shownEditable.length}</span>
        </span>
      </th>
    );
  };

  return (
    <ActionForm action={action} className="space-y-3">
      <div className="rounded-xl border border-line bg-surface">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search staff" aria-label="Search staff" className="h-9 w-60 rounded-md border border-line bg-surface pl-8 pr-2 text-sm" />
          </div>
          {departments.length > 0 && (
            <select value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Team" className="h-9 rounded-md border border-line bg-surface px-2 text-sm">
              <option value="">All teams</option>
              {departments.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
          <p className="ml-auto text-xs text-muted">Owners and administrators always have both.</p>
        </div>
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full min-w-[640px] border-separate border-spacing-0 text-sm">
            <thead className="sticky top-0 z-10">
              <tr>
                <th scope="col" className="border-b border-line bg-paper/80 px-3 py-2.5 text-left text-xs font-medium text-muted">Staff member</th>
                {columnHead("upload", "Upload resumes", "Can upload candidates' resumes")}
                {columnHead("download", "Download data", "Can export resumes to Excel")}
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={3} className="px-3 py-6 text-center text-sm text-muted">No staff member matches.</td></tr>}
              {shown.map((r) => (
                <tr key={r.membershipId} className="hover:bg-subtle/50">
                  <td className="border-b border-line/70 px-3 py-2">
                    <span className="flex items-center gap-2.5">
                      <Avatar name={r.name} size="sm" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">{r.name}</span>
                        <span className="block truncate text-[11px] text-muted">{ROLE[r.role] ?? r.role}{r.department ? ` · ${r.department}` : ""}</span>
                      </span>
                    </span>
                  </td>
                  {(["upload", "download"] as const).map((which) => {
                    const set = which === "upload" ? upload : download;
                    return (
                      <td key={which} className="border-b border-line/70 px-3 py-2">
                        {r.locked ? (
                          <span className="inline-flex items-center gap-1 text-xs text-muted"><Lock className="size-3" aria-hidden />Always</span>
                        ) : (
                          <label className="inline-flex cursor-pointer items-center gap-2">
                            <input type="checkbox" className="size-4 accent-ink" checked={set.has(r.membershipId)} onChange={(e) => toggle(which, r.membershipId, e.target.checked)}
                              aria-label={`${which === "upload" ? "Upload resumes" : "Download data"}: ${r.name}`} />
                            <span className={clsx("text-xs", set.has(r.membershipId) ? "text-ok" : "text-muted")}>{set.has(r.membershipId) ? "Allowed" : "Off"}</span>
                          </label>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {editable.map((r) => <input key={r.membershipId} type="hidden" name="listed" value={r.membershipId} />)}
      {[...upload].map((id) => <input key={`u${id}`} type="hidden" name="upload" value={id} />)}
      {[...download].map((id) => <input key={`d${id}`} type="hidden" name="download" value={id} />)}
      <div className="flex items-center justify-end gap-3">
        <span className="text-xs text-muted">{upload.size} of {editable.length} can upload · {download.size} can download</span>
        <SubmitButton>Save permissions</SubmitButton>
      </div>
    </ActionForm>
  );
}
