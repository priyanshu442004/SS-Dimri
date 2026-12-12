import Link from "next/link";
import { CalendarX2, ClipboardCheck, MapPinOff } from "lucide-react";
import { Stat } from "@/components/ui";
import type { AppContext } from "@/lib/session";
import { defaultPeriod, eodExceptions, exceptionScope, locationExceptions, pendingPlanApprovals } from "@/lib/services/exception-reports";

/**
 * Notifications → Exception reports: notices about missed or late morning plans and EOD reports, plans not
 * approved and marks outside the range. A Team Lead or administrator also sees the last 7 days in figures,
 * each opening the Exception reports page; everyone else sees only their own notices.
 */
export async function ExceptionSummary({ ctx }: { ctx: AppContext }) {
  const scope = await exceptionScope(ctx).catch(() => null);
  const intro = <p className="mb-3 text-sm text-muted">{scope ? "Deviations of your team as they happen, and a summary of the previous working day every noon." : "Notices about your own morning plan, EOD report and attendance location."}</p>;
  if (!scope) return intro;
  const f = { ...defaultPeriod(ctx.organization.timezone), departments: [], employees: [], approvers: [] };
  const [eods, plans, places] = await Promise.all([eodExceptions(ctx, scope, f), pendingPlanApprovals(ctx, scope, f), locationExceptions(ctx, scope, f)]);
  const fined = eods.filter((r) => r.kind === "MISSED" || r.kind === "FILED_LATE").length;
  const q = `from=${f.from}&to=${f.to}`;
  return (
    <>
      {intro}
      <div className="mb-4 grid gap-3 sm:grid-cols-3" aria-label="Exceptions, last 7 days">
        <Stat label="EOD reports · last 7 days" value={eods.length} hint={eods.length ? `${fined} not filed or late · open the report` : "Nothing to report"} href={`/app/exceptions?tab=eod&${q}`} icon={<CalendarX2 />} tone={fined ? "danger" : eods.length ? "warn" : "ok"} />
        <Stat label="Plans not approved" value={plans.length} hint={plans.length ? "Waiting for the Team Lead" : "All approved"} href={`/app/exceptions?tab=plans&${q}`} icon={<ClipboardCheck />} tone={plans.length ? "warn" : "ok"} />
        <Stat label="Marks outside the range" value={places.length} hint={places.length ? "Attendance and client check-ins" : "None"} href={`/app/exceptions?tab=location&${q}`} icon={<MapPinOff />} tone={places.length ? "warn" : "ok"} />
      </div>
      <p className="mb-3 text-xs text-muted"><Link href="/app/exceptions" className="font-medium text-brand-700 hover:underline">Open Exception reports</Link> for the full list, filters and Excel export.</p>
    </>
  );
}
