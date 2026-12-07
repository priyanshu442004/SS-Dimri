"use client";

import { useRouter } from "next/navigation";
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from "react";
import { clsx } from "clsx";

/**
 * A table row that opens `href` when clicked anywhere on it (links, buttons and inputs inside keep their
 * own behaviour; Ctrl / ⌘ / middle click opens a new tab). Enter opens it from the keyboard.
 */
export function RowLink({ href, label, children, className, style }: { href: string; label: string; children: ReactNode; className?: string; style?: CSSProperties }) {
  const router = useRouter();
  const inner = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest("a,button,input,select,textarea,label,summary");
  const open = (e: MouseEvent<HTMLTableRowElement>) => {
    if (inner(e.target) || window.getSelection()?.toString()) return;
    if (e.ctrlKey || e.metaKey || e.button === 1) window.open(href, "_blank");
    else router.push(href);
  };
  const key = (e: KeyboardEvent<HTMLTableRowElement>) => { if (e.key === "Enter" && !inner(e.target)) router.push(href); };
  return (
    <tr tabIndex={0} aria-label={label} onClick={open} onAuxClick={open} onKeyDown={key} style={style}
      className={clsx("cursor-pointer transition-colors hover:bg-subtle/70 focus-visible:bg-subtle/70 focus-visible:outline-none", className)}>
      {children}
    </tr>
  );
}
