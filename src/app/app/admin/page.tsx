import { requireCapability } from "@/lib/session";
import { can } from "@/lib/permissions";
import { isoDateInTz } from "@/lib/dates";
import { dashboardBundle, parseBizFilters } from "@/lib/services/business360";
import { Greeting } from "../dashboard-sections";
import { DueCalendarSection } from "../due-calendar-section";
import { OfficeFooter, WorkSteps } from "../work-steps";
import { AiAssistant } from "./ai-assistant";
import { BusinessDashboard } from "./business-dashboard";
import { ClassicDashboard } from "./classic-dashboard";
import { MyStrip } from "../my-strip";

// The AI Reporting login gets the Business 360° dashboard (client format, 20 Nov 2026): financials,
// clients and team; operations, tasks and compliance; then the operations detail — with period and
// dimension filters. Everyone else keeps the firm dashboard.
export default async function AdminDashboard({ searchParams }: PageProps<"/app/admin">) {
  const ctx = await requireCapability("org.manage");
  const sp = await searchParams;
  if (!can(ctx, "assistant.use")) return <ClassicDashboard ctx={ctx} month={sp.cal} steps={sp.steps} />;
  const f = parseBizFilters(sp);
  const data = await dashboardBundle(ctx, f);
  return (
    <>
      <Greeting ctx={ctx} subtitle={`${ctx.role === "OWNER" ? "Firm owner" : "Administrator"} dashboard · ${ctx.organization.tradeName}`} />
      <MyStrip ctx={ctx}><AiAssistant chat reporting /></MyStrip>
      <DueCalendarSection ctx={ctx} month={sp.cal} />
      <WorkSteps ctx={ctx} flow={typeof sp.steps === "string" ? sp.steps : undefined} hrefFor={(k) => `/app/admin?steps=${k}`} />
      <BusinessDashboard initial={data} today={isoDateInTz(new Date(), ctx.organization.timezone)} />
      <OfficeFooter ctx={ctx} />
    </>
  );
}
