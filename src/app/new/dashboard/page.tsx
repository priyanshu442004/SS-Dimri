import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { scopeFromSearch } from "@/lib/perf/scope";
import { PerfDashboard } from "@/components/perf/dashboard";

export const metadata: Metadata = { title: "Daily Performance Report", robots: { index: false } };

// Daily Performance Report (client request, 10 Dec 2026): a stand-alone dashboard, no sidebar, on the live
// database. Every figure is worked out when the page is opened or reloaded. For firm owners and
// administrators (and the demo login), the same people as the AI assistant chat.
export default async function NewDashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getContext();
  if (!ctx) redirect("/login?next=/new/dashboard");
  if (ctx.mustChangePassword) redirect("/account/set-password");
  if (ctx.role === "CLIENT" || !can(ctx, "assistant.chat")) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f3f5f8] p-6">
        <div className="max-w-md rounded-xl border border-[#dfe3ea] bg-white p-8 text-center">
          <h1 className="text-lg font-bold text-[#1c2b4a]">Daily Performance Report</h1>
          <p className="mt-2 text-sm text-[#4b5563]">This report is open to the firm&apos;s owners and administrators.</p>
          <a href="/app" className="mt-5 inline-block rounded-full bg-[#1c2b4a] px-5 py-2 text-sm font-semibold text-white">Back to Office ERP</a>
        </div>
      </main>
    );
  }
  const { scope, dim } = await scopeFromSearch(ctx.organization, await searchParams);
  return <PerfDashboard scope={scope} dim={dim} userName={ctx.user.name} generatedAt={new Date()} />;
}
