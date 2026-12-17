import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { checkPerfPrintToken, printQuery } from "@/lib/perf/report";
import { filterOptions, scope2FromSearch } from "@/lib/perf/scope2";
import { PerfDashboard2 } from "@/components/perf2/dashboard";

export const metadata: Metadata = { title: "Daily Performance Dashboard", robots: { index: false } };

// The old print page of /new/dashboard (signed link, 5 minutes). Since 17 Dec 2026 /new/dashboard is
// View 1 and is printed through /print/perf2?view=1; this page shows View 1 too, so an old link still works.
export default async function PrintPerf({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? null; };
  const orgId = one("o") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !checkPerfPrintToken(orgId, printQuery({ period: one("period"), from: one("from"), to: one("to"), dim: one("dim") }), one("t"))) notFound();
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { id: true, tradeName: true, timezone: true } });
  if (!org) notFound();
  const [{ scope }, options] = await Promise.all([scope2FromSearch(org, sp), filterOptions(org.id)]);
  return <PerfDashboard2 view={1} scope={scope} page={1} options={options} print printPages={[1, 2]} generatedAt={new Date()} />;
}
