import type { Metadata } from "next";
import { BriefcaseBusiness } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { Card, PageHeader } from "@/components/ui";
import { PositionForm } from "../position-form";
import { savePositionAction } from "../actions";

export const metadata: Metadata = { title: "New open position" };

export default async function NewPositionPage() {
  const ctx = await requireCapability("careers.manage");
  const designations = await prisma.designation.findMany({ where: { organizationId: ctx.organization.id, isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { name: true } });
  return (
    <>
      <PageHeader icon={<BriefcaseBusiness />} title="New open position" back={{ href: "/app/careers?tab=positions", label: "Open positions" }}
        description="Once published, every team member sees it in Careers — with the designation, salary, JD and the JD file — and can upload candidates' resumes for it." />
      <div className="max-w-3xl">
        <Card><PositionForm action={savePositionAction.bind(null, null)} designations={designations.map((d) => d.name)} isNew /></Card>
      </div>
    </>
  );
}
