-- Client feedback 30 Nov 2026 (tracker S.No. 99–131): salary-slip letterhead, plan-line priority, leave
-- cancellation, advance requests, temporary responsibility handover. Additive only.
-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "letterhead_address" VARCHAR(300),
ADD COLUMN     "letterhead_logo" TEXT,
ADD COLUMN     "letterhead_name" VARCHAR(120),
ADD COLUMN     "letterhead_phone" VARCHAR(80),
ADD COLUMN     "letterhead_tagline" VARCHAR(160),
ADD COLUMN     "letterhead_website" VARCHAR(120);

-- AlterTable
ALTER TABLE "employee_reporting_relationships" ADD COLUMN     "handover_id" UUID;

-- AlterTable
ALTER TABLE "team_allocations" ADD COLUMN     "handover_id" UUID;

-- AlterTable
ALTER TABLE "leave_requests" ADD COLUMN     "cancel_decided_at" TIMESTAMPTZ(3),
ADD COLUMN     "cancel_decided_by_id" UUID,
ADD COLUMN     "cancel_note" TEXT,
ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancel_requested_at" TIMESTAMPTZ(3),
ADD COLUMN     "cancel_status" VARCHAR(10);

-- AlterTable
ALTER TABLE "daily_plan_items" ADD COLUMN     "priority" VARCHAR(8);

-- CreateTable
CREATE TABLE "advance_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "monthly_deduction" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "advance_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "advance_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "responsibility_handovers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "from_employee_id" UUID NOT NULL,
    "to_employee_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "include_clients" BOOLEAN NOT NULL DEFAULT true,
    "include_tasks" BOOLEAN NOT NULL DEFAULT true,
    "include_approvals" BOOLEAN NOT NULL DEFAULT true,
    "reason" TEXT,
    "status" VARCHAR(12) NOT NULL DEFAULT 'SCHEDULED',
    "activated_at" TIMESTAMPTZ(3),
    "returned_at" TIMESTAMPTZ(3),
    "moved" JSONB,
    "summary" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "responsibility_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "advance_requests_advance_id_key" ON "advance_requests"("advance_id");

-- CreateIndex
CREATE INDEX "advance_requests_organization_id_status_idx" ON "advance_requests"("organization_id", "status");

-- CreateIndex
CREATE INDEX "advance_requests_employee_id_idx" ON "advance_requests"("employee_id");

-- CreateIndex
CREATE INDEX "responsibility_handovers_organization_id_status_idx" ON "responsibility_handovers"("organization_id", "status");

-- CreateIndex
CREATE INDEX "responsibility_handovers_from_employee_id_idx" ON "responsibility_handovers"("from_employee_id");

-- CreateIndex
CREATE INDEX "responsibility_handovers_to_employee_id_idx" ON "responsibility_handovers"("to_employee_id");

-- AddForeignKey
ALTER TABLE "advance_requests" ADD CONSTRAINT "advance_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advance_requests" ADD CONSTRAINT "advance_requests_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advance_requests" ADD CONSTRAINT "advance_requests_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "advance_requests" ADD CONSTRAINT "advance_requests_advance_id_fkey" FOREIGN KEY ("advance_id") REFERENCES "employee_advances"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "responsibility_handovers" ADD CONSTRAINT "responsibility_handovers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "responsibility_handovers" ADD CONSTRAINT "responsibility_handovers_from_employee_id_fkey" FOREIGN KEY ("from_employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "responsibility_handovers" ADD CONSTRAINT "responsibility_handovers_to_employee_id_fkey" FOREIGN KEY ("to_employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "responsibility_handovers" ADD CONSTRAINT "responsibility_handovers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

