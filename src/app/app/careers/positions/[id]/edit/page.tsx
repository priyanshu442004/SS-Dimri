import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PencilLine } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { Card, PageHeader } from "@/components/ui";
import { positionDetail } from "@/lib/services/job-openings";
import { PositionForm } from "../../position-form";
import { savePositionAction } from "../../actions";

export const metadata: Metadata = { title: "Edit open position" };

export default async function EditPositionPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCapability("careers.manage");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [p, designations] = await Promise.all([
    positionDetail(ctx, id),
    prisma.designation.findMany({ where: { organizationId: ctx.organization.id, isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { name: true } }),
  ]);
  if (!p) notFound();
  const jd = p.jdFile && !p.jdFile.deletedAt ? { id: p.jdFile.id, name: p.jdFile.originalFileName } : null;
  return (
    <>
      <PageHeader icon={<PencilLine />} title={`Edit: ${p.title}`} back={{ href: `/app/careers/positions/${p.id}`, label: p.title }}
        description={p.status === "OPEN" ? "The team sees the changes at once. Resumes already uploaded stay with this position." : undefined} />
      <div className="max-w-3xl">
        <Card>
          <PositionForm action={savePositionAction.bind(null, p.id)} designations={designations.map((d) => d.name)} isNew={false}
            initial={{ title: p.title, designation: p.designation, salaryMin: p.salaryMin, salaryMax: p.salaryMax, salaryPeriod: p.salaryPeriod, description: p.description, jd }} />
        </Card>
      </div>
    </>
  );
}
