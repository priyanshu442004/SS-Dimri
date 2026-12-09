import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { checkPerfPrintToken, printQuery } from "@/lib/perf/report";
import { scopeFromSearch } from "@/lib/perf/scope";
import { PerfDashboard } from "@/components/perf/dashboard";

export const metadata: Metadata = { title: "Daily Performance Report", robots: { index: false } };

// Opened only by the server's own headless browser to print the Daily Performance Report to PDF
// (Export PDF and the 6 PM mail): a signed link valid for 5 minutes.
export default async function PrintPerf({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? null; };
  const orgId = one("o") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(orgId) || !checkPerfPrintToken(orgId, printQuery({ period: one("period"), from: one("from"), to: one("to"), dim: one("dim") }), one("t"))) notFound();
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { id: true, tradeName: true, timezone: true } });
  if (!org) notFound();
  const { scope, dim } = await scopeFromSearch(org, sp);
  return <PerfDashboard scope={scope} dim={dim} print generatedAt={new Date()} />;
}
