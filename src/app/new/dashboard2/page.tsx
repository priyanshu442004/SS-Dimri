import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { filterOptions, scope2FromSearch } from "@/lib/perf/scope2";
import { PerfDashboard2 } from "@/components/perf2/dashboard";

export const metadata: Metadata = { title: "Daily Performance Report", robots: { index: false } };

// The second Daily Performance Report (client request, 11 Dec 2026): the two-page design, stand-alone
// (no sidebar), on the live database, with the Staff / Client / Service / Department / Work Type
// filters. ?page=2 = the second page. For the same people as /new/dashboard (owners, administrators,
// and the demo login).
export default async function NewDashboard2Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getContext();
  if (!ctx) redirect("/login?next=/new/dashboard2");
  if (ctx.mustChangePassword) redirect("/account/set-password");
  if (ctx.role === "CLIENT" || !can(ctx, "assistant.chat")) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#eef1f7] p-6">
        <div className="max-w-md rounded-xl border border-[#dfe3ea] bg-white p-8 text-center">
          <h1 className="text-lg font-bold text-[#1b2048]">Daily Performance Report</h1>
          <p className="mt-2 text-sm text-[#4b5563]">This report is open to the firm&apos;s owners and administrators.</p>
          <a href="/app" className="mt-5 inline-block rounded-full bg-[#1b2048] px-5 py-2 text-sm font-semibold text-white">Back to Office ERP</a>
        </div>
      </main>
    );
  }
  const [{ scope, page }, options] = await Promise.all([scope2FromSearch(ctx.organization, await searchParams), filterOptions(ctx.organization.id)]);
  return <PerfDashboard2 scope={scope} page={page} options={options} userName={ctx.user.name} generatedAt={new Date()} />;
}
