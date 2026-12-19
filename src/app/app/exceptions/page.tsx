import { notFound } from "next/navigation";
import { TriangleAlert } from "lucide-react";
import { requireCapability } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { exceptionScope } from "@/lib/services/exception-reports";
import { ExceptionReport } from "./report";

/**
 * Exception reports (client tracker S.No. 174–176, 8 Dec 2026): EOD report not filed / filed late, morning
 * plans waiting for approval, and attendance marked outside the place's range. Team Leads see their line;
 * the owner / administrators everyone. The same report is in Notifications → Exception reports.
 */
export default async function ExceptionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("timesheet.fill_own");
  const scope = await exceptionScope(ctx);
  if (!scope) notFound();
  return (
    <>
      <PageHeader icon={<TriangleAlert />} title="Exception reports" description="EOD reports, morning plan approvals and attendance location that did not follow the rules. Notifications → Exception reports shows this same report." />
      <ExceptionReport ctx={ctx} scope={scope} sp={await searchParams} />
    </>
  );
}
