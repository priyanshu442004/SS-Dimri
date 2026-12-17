import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { checkPerf2PrintToken, print2Query } from "@/lib/perf/report2";
import { filterOptions, scope2FromSearch } from "@/lib/perf/scope2";
import { PerfDashboard2 } from "@/components/perf2/dashboard";

export const metadata: Metadata = { title: "Daily Performance Report", robots: { index: false } };

// Opened only by the server's own headless browser to print both pages of /new/dashboard2 (view=1: of /new/dashboard) to PDF
// (Export PDF and the 6 PM mail): a signed link valid for 5 minutes.
export default async function PrintPerf2({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? null; };
  const orgId = one("o") ?? "";
  const query = print2Query(Object.fromEntries(["period", "from", "to", "staff", "client", "service", "dept", "work", "only", "view"].map((k) => [k, one(k)])));
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !checkPerf2PrintToken(orgId, query, one("t"))) notFound();
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { id: true, tradeName: true, timezone: true } });
  if (!org) notFound();
  const [{ scope }, options] = await Promise.all([scope2FromSearch(org, sp), filterOptions(org.id)]);
  const view = one("view") === "1" ? 1 : 2;
  return <PerfDashboard2 view={view} scope={scope} page={1} options={options} print printPages={view === 2 && one("only") === "report" ? [3] : [1, 2]} generatedAt={new Date()} />;
}
