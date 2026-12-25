"use client";

import { useId } from "react";
import { checkFileInput } from "./upload-guard";

export function FileInput({ label, name, hint, accept = "application/pdf,image/*" }: { label: string; name: string; hint?: string; accept?: string }) {
  const id = `${name}-${useId()}`;
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
      <input id={id} name={name} type="file" accept={accept} onChange={(e) => checkFileInput(e.currentTarget, false)} className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm" />
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}
