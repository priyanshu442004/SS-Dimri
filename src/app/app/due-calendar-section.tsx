import { Suspense } from "react";
import type { AppContext } from "@/lib/session";
import { can } from "@/lib/permissions";
import { dashboardAgenda, trimGroups } from "@/lib/services/compliance-agenda";
import { DueCalendar } from "@/components/due-calendar";

/** Due-date calendar with its next 7 days / overdue / upcoming tabs, for every dashboard (scoped to the person). */
export async function DueCalendarSection({ ctx, month }: { ctx: AppContext; month?: string | string[] }) {
  if (!can(ctx, "compliance.use")) return null;
  const a = await dashboardAgenda(ctx, typeof month === "string" ? month : undefined);
  const data = {
    ...a,
    days: Object.fromEntries(Object.entries(a.days).map(([d, g]) => [d, trimGroups(g)])),
    next7: trimGroups(a.next7),
    overdue: trimGroups(a.overdue),
    upcoming: trimGroups(a.upcoming),
  };
  return (
    <div className="mb-8">
      <Suspense>
        <DueCalendar data={data} />
      </Suspense>
    </div>
  );
}
