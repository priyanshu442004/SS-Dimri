"use client";

import { useTransition, type ReactNode } from "react";
import { buttonClass } from "@/components/ui";
import { toast } from "@/components/toaster";
import { t } from "@/lib/i18n";
import { useViewOnly } from "@/components/view-only";

type Result = { ok?: boolean; message?: string } | void;

/** One-click server action (remove, status change…) with optional confirmation; the result is shown as a toast. */
export function ActionButton({
  action,
  children,
  confirm,
  variant = "secondary",
  size = "sm",
  own = false,
}: {
  action: () => Promise<Result>;
  children: ReactNode;
  confirm?: string;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md";
  /** About the person's own login only: also for a view-only login. */
  own?: boolean;
}) {
  const [pending, start] = useTransition();
  if (useViewOnly() && !own) return null;
  return (
    <button
      type="button"
      disabled={pending}
      aria-busy={pending}
      className={buttonClass(variant, size)}
      onClick={() => {
        if (confirm && !window.confirm(t(confirm))) return;
        start(async () => {
          const r = await action();
          if (r && r.ok === false) toast(r.message ?? "That didn't work. Please try again.", "error");
          else if (r && r.message) toast(r.message, "success");
        });
      }}
    >
      {pending && <span aria-hidden className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />}
      {pending ? "Working…" : children}
    </button>
  );
}
