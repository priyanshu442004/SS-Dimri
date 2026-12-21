/** Place in the person's order of work: P1 = do first (client, 21 Dec 2026). */
export function PBadge({ n, who }: { n: number | undefined; who?: string }) {
  if (!n) return null;
  return (
    <span title={`${who ? `${who}: ` : ""}${n === 1 ? "do this first" : `number ${n} in the order of work`}`}
      className={`inline-flex h-5 min-w-7 items-center justify-center rounded px-1 text-xs font-semibold tabular-nums ${n === 1 ? "bg-brand-700 text-white" : "border border-brand-200 bg-brand-50 text-brand-700"}`}>
      P{n}
    </span>
  );
}
