"use client";

import type { ReactNode } from "react";

/**
 * A count without a page of its own (client, 18 Dec 2026, S.No. 200): clicking it goes to the list it counts, which is
 * the first table or list after the tiles on the same page, and marks it for a moment.
 */
export function StatJump({ className, children }: { className: string; children: ReactNode }) {
  return (
    <button
      type="button"
      className={className}
      title="Show the list"
      onClick={(e) => {
        const tile = e.currentTarget;
        const row = tile.parentElement;
        const lists = document.querySelectorAll<HTMLElement>("#main table, #main ul, #main ol");
        const target = [...lists].find((l) => row && !row.contains(l) && row.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING && l.offsetParent !== null);
        if (!target) return;
        const box = target.closest<HTMLElement>("section") ?? target.parentElement ?? target;
        const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        window.scrollTo({ top: box.getBoundingClientRect().top + window.scrollY - 84, behavior: still ? "auto" : "smooth" });
        box.animate([{ boxShadow: "0 0 0 3px rgb(42 120 214 / .45)" }, { boxShadow: "0 0 0 3px rgb(42 120 214 / 0)" }], { duration: 1600 });
      }}
    >
      {children}
    </button>
  );
}
