"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";
import { CircleAlert, CircleCheck, Download, Upload } from "lucide-react";
import { Badge, buttonClass, Notice, Table, Td, Th } from "@/components/ui";
import { toast } from "@/components/toaster";
import { TABLE_FILE_ACCEPT } from "@/lib/table-file-accept";

/** One row of an uploaded sheet as checked by the server, before anything is saved. */
export type SheetRowCheck = { row: number; who: string; detail: string; outcome: "ready" | "skip" | "error"; message?: string };
export type SheetPreview = { rows: SheetRowCheck[]; ready: number; errors: number; skipped: number; note?: string };
export type SheetPreviewResult = { ok: true; preview: SheetPreview } | { ok: false; message: string };
export type SheetRunResult = { ok: boolean; message: string; failures?: { row: number; message: string }[] };

/**
 * Download the template → fill it → upload → see every row checked → import. Nothing is saved before
 * the last step; rows with errors are listed with the reason and skipped.
 */
export function SheetImport({ templateHref, templateLabel = "Download the Excel template", preview, run, what, options, help }: {
  templateHref: string;
  templateLabel?: string;
  preview: (fd: FormData) => Promise<SheetPreviewResult>;
  run: (fd: FormData) => Promise<SheetRunResult>;
  /** e.g. "salary changes", "conveyance claims" */
  what: string;
  /** Extra form fields sent with both steps (e.g. "approve on import"). */
  options?: ReactNode;
  help?: ReactNode;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [checked, setChecked] = useState<SheetPreview | null>(null);
  const [result, setResult] = useState<SheetRunResult | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const opts = useRef<HTMLDivElement>(null);

  const formData = (f: File) => {
    const fd = new FormData();
    fd.set("file", f);
    opts.current?.querySelectorAll<HTMLInputElement>("input[name]").forEach((el) => {
      if ((el.type === "checkbox" || el.type === "radio") && !el.checked) return;
      fd.set(el.name, el.value);
    });
    return fd;
  };
  const check = (f: File) =>
    start(async () => {
      setResult(null);
      const r = await preview(formData(f));
      if (!r.ok) { toast(r.message, "error"); setChecked(null); return; }
      setChecked(r.preview);
    });
  const go = () => {
    if (!file) return;
    start(async () => {
      const r = await run(formData(file));
      toast(r.message, r.ok ? "success" : "error");
      setResult(r);
      if (r.ok) {
        setChecked(null);
        setFile(null);
        if (input.current) input.current.value = "";
      }
    });
  };

  return (
    <div className="space-y-4">
      <ol className="space-y-3 text-sm">
        <li className="flex flex-wrap items-center gap-2">
          <span className="grid size-6 place-items-center rounded-full bg-ink text-xs font-semibold text-paper">1</span>
          <a href={templateHref} className={buttonClass("secondary", "sm")}><Download className="size-4" aria-hidden /> {templateLabel}</a>
        </li>
        <li className="flex flex-wrap items-center gap-2">
          <span className="grid size-6 place-items-center rounded-full bg-ink text-xs font-semibold text-paper">2</span>
          <span>Fill it in Excel and save it.</span>
        </li>
        <li className="flex flex-wrap items-center gap-2">
          <span className="grid size-6 place-items-center rounded-full bg-ink text-xs font-semibold text-paper">3</span>
          <label className={buttonClass("secondary", "sm", "cursor-pointer")}>
            <Upload className="size-4" aria-hidden /> {file ? "Choose another file" : "Upload the filled file"}
            <input ref={input} type="file" accept={TABLE_FILE_ACCEPT} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); check(f); } }} />
          </label>
          {file && <span className="text-xs text-muted">{file.name}</span>}
        </li>
      </ol>
      {options && <div ref={opts} className="space-y-1.5">{options}</div>}
      {help && <div className="text-xs text-muted">{help}</div>}
      {pending && <p className="text-sm text-muted" role="status">Working…</p>}
      {checked && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge tone="ok">{checked.ready} ready</Badge>
            {checked.errors > 0 && <Badge tone="danger">{checked.errors} with errors (skipped)</Badge>}
            {checked.skipped > 0 && <Badge tone="neutral">{checked.skipped} skipped</Badge>}
            {checked.errors > 0 && (
              <button type="button" onClick={() => downloadErrorReport(checked, what, file?.name)} className={buttonClass("secondary", "sm")}>
                <Download className="size-4" aria-hidden /> Download error report
              </button>
            )}
          </div>
          {checked.note && <Notice tone="info">{checked.note}</Notice>}
          <div className="max-h-96 overflow-auto rounded-lg border border-line">
            <Table minWidth={560}>
              <thead><tr><Th>Row</Th><Th>Who</Th><Th>What</Th><Th>Check</Th></tr></thead>
              <tbody>
                {checked.rows.map((r) => (
                  <tr key={r.row}>
                    <Td className="text-xs text-muted">{r.row}</Td>
                    <Td className="font-medium">{r.who || "—"}</Td>
                    <Td className="text-xs">{r.detail}</Td>
                    <Td className="text-xs">
                      {r.outcome === "ready" ? <span className="inline-flex items-center gap-1 text-ok"><CircleCheck className="size-3.5" aria-hidden />{r.message ?? "Ready"}</span>
                        : r.outcome === "error" ? <span className="inline-flex items-start gap-1 text-danger"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />{r.message}</span>
                        : <span className="text-muted">{r.message ?? "Skipped"}</span>}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
          <button type="button" onClick={go} disabled={pending || checked.ready === 0} className={buttonClass("primary", "md")}>
            Import {checked.ready} {what}
          </button>
        </div>
      )}
      {result?.failures && result.failures.length > 0 && (
        <Notice tone="warn">Not saved: {result.failures.map((f) => `row ${f.row} — ${f.message}`).join("; ")}</Notice>
      )}
    </div>
  );
}

/** The rejected rows and why, as a CSV that opens in Excel (row number as in the uploaded sheet). */
function downloadErrorReport(p: SheetPreview, what: string, fileName?: string) {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [["Row in your sheet", "Item", "Details", "Problem — fix and upload again"].map(esc).join(",")];
  for (const r of p.rows.filter((x) => x.outcome === "error")) lines.push([r.row, r.who, r.detail, r.message ?? ""].map(esc).join(","));
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${(fileName ?? what).replace(/\.[^.]+$/, "")} - error report.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
