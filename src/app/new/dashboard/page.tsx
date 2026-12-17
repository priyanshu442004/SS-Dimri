import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { filterOptions, scope2FromSearch } from "@/lib/perf/scope2";
import { PerfDashboard2 } from "@/components/perf2/dashboard";

export const metadata: Metadata = { title: "Daily Performance Dashboard", robots: { index: false } };

// View 1 of the AI reporting dashboard (client, 17 Dec 2026, the default view): the KPIs and charts by
// dimension (wireframe "Dashboard by Dimension v2"), two pages, with the same period and dimension
// filters as View 2 (/new/dashboard2). Stand-alone (no sidebar), on the live database, for firm owners,
// administrators and the demo login.
export default async function NewDashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getContext();
  if (!ctx) redirect("/login?next=/new/dashboard");
  if (ctx.mustChangePassword) redirect("/account/set-password");
  if (ctx.role === "CLIENT" || !can(ctx, "assistant.chat")) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#eef1f7] p-6">
        <div className="max-w-md rounded-xl border border-[#dfe3ea] bg-white p-8 text-center">
          <h1 className="text-lg font-bold text-[#1b2048]">Daily Performance Dashboard</h1>
          <p className="mt-2 text-sm text-[#4b5563]">This report is open to the firm&apos;s owners and administrators.</p>
          <a href="/app" className="mt-5 inline-block rounded-full bg-[#1b2048] px-5 py-2 text-sm font-semibold text-white">Back to Office ERP</a>
        </div>
      </main>
    );
  }
  const [{ scope, page }, options] = await Promise.all([scope2FromSearch(ctx.organization, await searchParams), filterOptions(ctx.organization.id)]);
  return <PerfDashboard2 view={1} scope={scope} page={page === 2 ? 2 : 1} options={options} userName={ctx.user.name} generatedAt={new Date()} />;
}
