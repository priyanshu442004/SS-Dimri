import Link from "next/link";
import { BookOpenCheck, Download, PencilLine } from "lucide-react";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { formatDateTime } from "@/lib/dates";
import { hasAcceptedRules } from "@/lib/services/office-rules";
import { rulesContent, sectionHeading, type Seg } from "@/lib/services/rules-content";
import { ActionButton } from "@/components/action-button";
import { buttonClass, Card, Notice, PageHeader } from "@/components/ui";
import { acceptRulesAction } from "./actions";

export const metadata = { title: "Office rules" };

/** One piece of a rule on the page: text, bold, or a link inside the ERP. */
function SegView({ s }: { s: Seg }) {
  if (typeof s === "string") return <>{s}</>;
  if ("b" in s) return <strong>{s.b}</strong>;
  return <Link href={s.link} className="text-brand-700 underline">{s.text}</Link>;
}

/**
 * The firm's Leave, Timing and Office Decorum Rules and Regulations, written out with the values
 * set in Settings (so the page and the system never disagree), and the declaration to accept.
 * The same content downloads as a PDF (2 Dec 2026).
 */
export default async function RulesPage() {
  const ctx = await requireCapability("app.use");
  const tz = ctx.organization.timezone;
  const [c, me] = await Promise.all([
    rulesContent(ctx.organization.id, ctx.organization.tradeName, tz),
    ctx.employee ? prisma.employee.findUnique({ where: { id: ctx.employee.id }, select: { rulesAcknowledgedAt: true } }) : Promise.resolve(null),
  ]);
  const accepted = hasAcceptedRules(me?.rulesAcknowledgedAt ?? null, c.updatedAt);

  return (
    <>
      <PageHeader icon={<BookOpenCheck />} title="Leave, timing and office decorum" description={`Rules and regulations of ${ctx.organization.tradeName}. The ERP applies them exactly as written here.`}
        actions={<div className="flex flex-wrap items-center gap-3">
          <a href="/app/rules/pdf" className={buttonClass("secondary", "sm")} data-testid="rules-pdf"><Download className="size-4" aria-hidden /> Download PDF</a>
          {can(ctx, "org.manage") && !ctx.viewOnly && <Link href="/app/rules/edit" className={buttonClass("primary", "sm")} data-testid="rules-edit"><PencilLine className="size-4" aria-hidden /> Edit / add rules</Link>}
          {can(ctx, "org.manage") && !ctx.viewOnly && <Link href="/app/settings?tab=policy" className="text-sm font-medium text-brand-700 hover:underline">Change the values</Link>}
        </div>} />
      <div className="max-w-3xl space-y-4">
        {ctx.employee && ctx.role !== "OWNER" && !accepted && (
          <Notice tone="warn">Please read the rules below and accept the declaration at the end.{me?.rulesAcknowledgedAt && " The rules changed since you last accepted them."}</Notice>
        )}
        {c.sections.map((s, i) => (
          <Card key={s.key} title={sectionHeading(i, s.title)}>
            <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed">
              {s.points.map((x, i) => <li key={i}>{x.map((seg, j) => <SegView key={j} s={seg} />)}</li>)}
            </ul>
          </Card>
        ))}
        <Card title={`Office holidays ${c.year}`} actions={can(ctx, "org.manage") && !ctx.viewOnly && <Link href="/app/settings?tab=holidays" className="text-xs font-medium text-brand-700 hover:underline">Update the list</Link>}>
          {c.holidays.length === 0 ? <p className="text-sm text-muted">No office holidays have been set for {c.year} yet. Sundays are always off.</p> : (
            <ul className="divide-y divide-line text-sm">
              {c.holidays.map((h) => (
                <li key={h.id} className={`flex justify-between gap-3 py-1.5 ${h.past ? "text-muted" : ""}`}>
                  <span>{h.name}</span>
                  <span className="whitespace-nowrap">{h.date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted">Holidays and Sundays are not working days: nobody is marked absent, and they count as leave only inside a continuous leave.</p>
        </Card>
        <Card title={`${c.sections.length + 1}. Declaration`}>
          <p className="text-sm leading-relaxed">{c.declaration}</p>
          {ctx.employee && ctx.role !== "OWNER" && (
            <div className="mt-4 border-t border-line pt-4">
              {accepted ? (
                <p className="text-sm text-ok">You accepted these rules on {formatDateTime(me!.rulesAcknowledgedAt, tz)}.</p>
              ) : (
                <ActionButton variant="primary" size="md" action={acceptRulesAction}>I have read and accept these rules</ActionButton>
              )}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
