import { lineIds } from "@/lib/hierarchy";
import { NO_EMPLOYEE } from "@/lib/ids";
import { teamAnalytics } from "@/lib/services/analytics";
import { TeamCharts } from "../chart-sections";
import { requireCapability } from "@/lib/session";
import { leadOverview, myOverview } from "@/lib/services/dashboard";
import { DayReportsReceived, Deadlines, Greeting, LeadStats, MyDay, ReviewQueue, StatutoryDue, TeamToday, Workload } from "../dashboard-sections";
import { teamToday } from "@/lib/services/team-today";
import { DueCalendarSection } from "../due-calendar-section";
import { OfficeFooter, WorkSteps } from "../work-steps";
import { MyStrip } from "../my-strip";

export default async function SeniorDashboard({ searchParams }: PageProps<"/app/senior">) {
  const ctx = await requireCapability("tasks.review");
  // My team = everyone in my line, all levels (tracker S.No. 96, 97).
  const line = (await lineIds(ctx)).filter((id) => id !== (ctx.employee?.id ?? NO_EMPLOYEE));
  const [team, mine, charts, today] = await Promise.all([leadOverview(ctx, "team"), myOverview(ctx), teamAnalytics(ctx, line), teamToday(ctx)]);
  return (
    <>
      <Greeting ctx={ctx} subtitle="Senior dashboard — your team's work, reviews and your own day." />
      <MyStrip ctx={ctx} />
      <DueCalendarSection ctx={ctx} month={(await searchParams).cal} />
      <WorkSteps ctx={ctx} flow={await stepsOf(searchParams)} hrefFor={(k) => `/app/senior?steps=${k}`} />
      {today && <TeamToday data={today} />}
      <LeadStats data={team} />
      <TeamCharts a={charts} scope="my team" />
      <div className="mb-8 grid gap-6 lg:grid-cols-3">
        <ReviewQueue data={team} />
        <Deadlines data={team} />
        <StatutoryDue />
        <div className="lg:col-span-2"><Workload data={team} title={`My team (${team.teamSize})`} /></div>
        <DayReportsReceived data={team} />
      </div>
      <h2 className="mb-3 font-editorial text-2xl">My day</h2>
      <MyDay ctx={ctx} data={mine} />
      <OfficeFooter ctx={ctx} />
    </>
  );
}

const stepsOf = async (sp: Promise<Record<string, string | string[] | undefined>>) => { const v = (await sp).steps; return typeof v === "string" ? v : undefined; };
