import { myAnalytics } from "@/lib/services/analytics";
import { MyCharts } from "../chart-sections";
import { requireCapability } from "@/lib/session";
import { myOverview } from "@/lib/services/dashboard";
import { Greeting, MyDay, TeamToday } from "../dashboard-sections";
import { teamToday } from "@/lib/services/team-today";
import { DueCalendarSection } from "../due-calendar-section";
import { OfficeFooter, WorkSteps } from "../work-steps";
import { MyStrip } from "../my-strip";

export default async function Workspace({ searchParams }: PageProps<"/app/workspace">) {
  const ctx = await requireCapability("dashboard.use");
  // A Team Lead may hold the Team member role: they still see their team's day.
  const [data, charts, team] = await Promise.all([myOverview(ctx), myAnalytics(ctx), teamToday(ctx)]);
  return (
    <>
      <Greeting ctx={ctx} subtitle="Your tasks, attendance, timesheet and day report." />
      <MyStrip ctx={ctx} />
      <DueCalendarSection ctx={ctx} month={(await searchParams).cal} />
      <WorkSteps ctx={ctx} flow={await stepsOf(searchParams)} hrefFor={(k) => `/app/workspace?steps=${k}`} />
      <MyDay ctx={ctx} data={data} withDue />
      {team && <div className="mt-8"><TeamToday data={team} /></div>}
      {charts && <div className="mt-6"><MyCharts a={charts} /></div>}
      <OfficeFooter ctx={ctx} />
    </>
  );
}

const stepsOf = async (sp: Promise<Record<string, string | string[] | undefined>>) => { const v = (await sp).steps; return typeof v === "string" ? v : undefined; };
