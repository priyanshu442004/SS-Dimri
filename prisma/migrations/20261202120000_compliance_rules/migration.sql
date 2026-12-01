-- Compliance rules (client workbook, Dec 2026): due-date rules on the master list, per-client dates and team,
-- automatic tasks (period, internal due, task link), task final reviewer and work steps, due-date extensions.
-- Additive only (the leftover organizations / users columns of 20261027000000 are left alone).


-- AlterTable
ALTER TABLE "client_compliances" ADD COLUMN     "checker_employee_id" UUID,
ADD COLUMN     "maker_employee_id" UUID,
ADD COLUMN     "reviewer_employee_id" UUID,
ADD COLUMN     "scheduled_on" DATE,
ADD COLUMN     "start_date" DATE,
ADD COLUMN     "updated_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "client_notices" ADD COLUMN     "task_id" UUID;

-- AlterTable
ALTER TABLE "compliance_entries" ADD COLUMN     "auto_created" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "checker_employee_id" UUID,
ADD COLUMN     "internal_due_date" DATE,
ADD COLUMN     "period_key" VARCHAR(30),
ADD COLUMN     "period_label" VARCHAR(60),
ADD COLUMN     "reviewer_employee_id" UUID,
ADD COLUMN     "task_date" DATE,
ADD COLUMN     "task_id" UUID,
ADD COLUMN     "unallocated" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "compliance_items" ADD COLUMN     "code" VARCHAR(20),
ADD COLUMN     "fallback_hint" VARCHAR(60),
ADD COLUMN     "internal_due_days" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "is_firm_only" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "is_optional" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "organization_id" UUID,
ADD COLUMN     "schedule" JSONB,
ADD COLUMN     "task_lead_days" INTEGER,
ADD COLUMN     "workflow_code" VARCHAR(20);

-- AlterTable
ALTER TABLE "organization_compliance_settings" ADD COLUMN     "auto_tasks" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "fallback_employee_id" UUID,
ADD COLUMN     "internal_due_days" INTEGER,
ADD COLUMN     "task_lead_days" INTEGER;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "compliance_tasks_run_on" DATE;

-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "reviewer_employee_id" UUID,
ADD COLUMN     "stage_no" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "stage_updated_at" TIMESTAMPTZ(3),
ADD COLUMN     "workflow_code" VARCHAR(20);

-- CreateTable
CREATE TABLE "compliance_due_extensions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "compliance_item_id" UUID NOT NULL,
    "period_key" VARCHAR(30) NOT NULL,
    "period_label" VARCHAR(60) NOT NULL,
    "due_date" DATE NOT NULL,
    "remark" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compliance_due_extensions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "compliance_due_extensions_organization_id_compliance_item_i_key" ON "compliance_due_extensions"("organization_id", "compliance_item_id", "period_key");

-- CreateIndex
CREATE INDEX "client_compliances_start_date_idx" ON "client_compliances"("start_date");

-- CreateIndex
CREATE UNIQUE INDEX "client_notices_task_id_key" ON "client_notices"("task_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_entries_task_id_key" ON "compliance_entries"("task_id");

-- CreateIndex
CREATE INDEX "compliance_entries_organization_id_action_taken_internal_du_idx" ON "compliance_entries"("organization_id", "action_taken", "internal_due_date");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_entries_client_id_compliance_item_id_period_key_key" ON "compliance_entries"("client_id", "compliance_item_id", "period_key");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_items_organization_id_code_key" ON "compliance_items"("organization_id", "code");

-- CreateIndex
CREATE INDEX "tasks_reviewer_employee_id_idx" ON "tasks"("reviewer_employee_id");

-- AddForeignKey
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_reviewer_employee_id_fkey" FOREIGN KEY ("reviewer_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_items" ADD CONSTRAINT "compliance_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_compliance_settings" ADD CONSTRAINT "organization_compliance_settings_fallback_employee_id_fkey" FOREIGN KEY ("fallback_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_compliances" ADD CONSTRAINT "client_compliances_maker_employee_id_fkey" FOREIGN KEY ("maker_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_compliances" ADD CONSTRAINT "client_compliances_checker_employee_id_fkey" FOREIGN KEY ("checker_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_compliances" ADD CONSTRAINT "client_compliances_reviewer_employee_id_fkey" FOREIGN KEY ("reviewer_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_due_extensions" ADD CONSTRAINT "compliance_due_extensions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_due_extensions" ADD CONSTRAINT "compliance_due_extensions_compliance_item_id_fkey" FOREIGN KEY ("compliance_item_id") REFERENCES "compliance_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_entries" ADD CONSTRAINT "compliance_entries_checker_employee_id_fkey" FOREIGN KEY ("checker_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_entries" ADD CONSTRAINT "compliance_entries_reviewer_employee_id_fkey" FOREIGN KEY ("reviewer_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_entries" ADD CONSTRAINT "compliance_entries_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_notices" ADD CONSTRAINT "client_notices_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

