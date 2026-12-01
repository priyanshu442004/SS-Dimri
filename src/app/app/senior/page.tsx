import { prisma } from "@/lib/db";
import { lineIds } from "@/lib/hierarchy";
import { NO_EMPLOYEE } from "@/lib/ids";
import { teamAnalytics } from "@/lib/services/analytics";
import { TeamCharts } from "../chart-sections";
import { requireCapability } from "@/lib/session";
import { leadOverview, myOverview } from "@/lib/services/dashboard";
import { DayReportsReceived, Deadlines, Greeting, LeadStats, MyDay, ReviewQueue, StatutoryDue, TeamToday, Workload } from "../dashboard-sections";
import { teamToday } from "@/lib/services/team-today";
import { DueCalendarSection } from "../due-calendar-section";

export default async function SeniorDashboard({ searchParams }: PageProps<"/app/senior">) {
  const ctx = await requireCapability("tasks.review");
  // My team = everyone in my line, all levels (tracker S.No. 96, 97).
  const line = (await lineIds(ctx)).filter((id) => id !== (ctx.employee?.id ?? NO_EMPLOYEE));
  const [team, mine, charts, today] = await Promise.all([leadOverview(ctx, "team"), myOverview(ctx), teamAnalytics(ctx, line), teamToday(ctx)]);
  return (
    <>
      <Greeting ctx={ctx} subtitle="Senior dashboard — your team's work, reviews and your own day." />
      <DueCalendarSection ctx={ctx} month={(await searchParams).cal} />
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
    </>
  );
}
