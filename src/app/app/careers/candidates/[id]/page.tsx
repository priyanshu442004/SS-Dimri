import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FileUser } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { resumeDetail } from "@/lib/services/careers";
import { CareersLive } from "../../live";
import { CandidateView } from "../../candidate-view";
import { careersVersion } from "@/lib/services/careers";

export const metadata: Metadata = { title: "Candidate" };

// A candidate's page (7 Dec 2026): opened by clicking a row in a position's candidates or in All resumes.
// Administrators see and act on any resume; a team member opens the ones they uploaded.
export default async function CandidatePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCapability("careers.use");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [d, version] = await Promise.all([resumeDetail(ctx, id), careersVersion(ctx)]);
  if (!d) notFound();
  const positions = d.admin ? await prisma.jobOpening.findMany({ where: { organizationId: ctx.organization.id }, orderBy: { createdAt: "desc" }, select: { id: true, title: true, status: true } }) : [];
  const back = d.position
    ? { href: `/app/careers/positions/${d.position.id}`, label: d.position.title }
    : { href: d.admin ? "/app/careers?tab=all" : "/app/careers?tab=mine", label: d.admin ? "All resumes" : "My uploads" };
  return (
    <>
      <PageHeader icon={<FileUser />} title="Candidate" back={back}
        description={d.position ? `For ${d.position.title} · ${d.position.designation}` : "General resume"}
        actions={<CareersLive initialVersion={version} admin={d.admin} />} />
      <CandidateView d={d} tz={ctx.organization.timezone} positions={positions} />
    </>
  );
}
