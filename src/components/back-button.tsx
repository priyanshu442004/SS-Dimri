"use client";

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { backTarget, visit } from "@/lib/domain/back-stack";

const KEY = "ssda.back";
function read(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.startsWith("/app")) : [];
  } catch { return []; }
}
function write(stack: string[]) {
  try { sessionStorage.setItem(KEY, JSON.stringify(stack)); } catch { /* storage unavailable: Back goes to the page above */ }
}

/** One step back, on every page: to the page (and tab, with its filters) the person came from. */
export function BackButton({ parent }: { parent: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const url = query ? `${pathname}?${query}` : pathname;
  useEffect(() => { write(visit(read(), url)); }, [url]);
  // A dashboard is where one starts: nothing to go back to.
  if (parent === pathname) return null;
  return (
    <button type="button" onClick={() => router.push(backTarget(read(), url, parent))} title="Back to the previous page, with its filters"
      className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 text-sm font-medium text-ink transition-colors hover:bg-subtle">
      <ArrowLeft className="size-4" aria-hidden /> Back
    </button>
  );
}
