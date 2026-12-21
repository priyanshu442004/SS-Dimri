-- AlterTable
ALTER TABLE "task_assignments" ADD COLUMN     "sequence" INTEGER;

-- CreateTable
CREATE TABLE "visit_travels" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "travel_date" DATE NOT NULL,
    "from_name" TEXT,
    "to_client_id" UUID,
    "to_name" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "start_latitude" DECIMAL(9,6),
    "start_longitude" DECIMAL(9,6),
    "ended_at" TIMESTAMPTZ(3),
    "end_latitude" DECIMAL(9,6),
    "end_longitude" DECIMAL(9,6),
    "ended_by" VARCHAR(12),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_travels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_escalations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "suggested_employee_id" UUID,
    "sent_to_user_id" UUID,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "decision_note" TEXT,
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_escalations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "midday_reviews" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "review_date" DATE NOT NULL,
    "outcome" VARCHAR(10) NOT NULL,
    "remark" TEXT,
    "done_count" INTEGER NOT NULL DEFAULT 0,
    "working_count" INTEGER NOT NULL DEFAULT 0,
    "not_started" INTEGER NOT NULL DEFAULT 0,
    "worked_minutes" INTEGER NOT NULL DEFAULT 0,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "midday_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "visit_travels_organization_id_travel_date_idx" ON "visit_travels"("organization_id", "travel_date");

-- CreateIndex
CREATE INDEX "visit_travels_employee_id_travel_date_idx" ON "visit_travels"("employee_id", "travel_date");

-- CreateIndex
CREATE INDEX "visit_travels_to_client_id_idx" ON "visit_travels"("to_client_id");

-- CreateIndex
CREATE INDEX "task_escalations_organization_id_status_idx" ON "task_escalations"("organization_id", "status");

-- CreateIndex
CREATE INDEX "task_escalations_task_id_idx" ON "task_escalations"("task_id");

-- CreateIndex
CREATE INDEX "task_escalations_employee_id_created_at_idx" ON "task_escalations"("employee_id", "created_at");

-- CreateIndex
CREATE INDEX "task_escalations_sent_to_user_id_idx" ON "task_escalations"("sent_to_user_id");

-- CreateIndex
CREATE INDEX "midday_reviews_organization_id_review_date_idx" ON "midday_reviews"("organization_id", "review_date");

-- CreateIndex
CREATE INDEX "midday_reviews_reviewed_by_id_idx" ON "midday_reviews"("reviewed_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "midday_reviews_employee_id_review_date_key" ON "midday_reviews"("employee_id", "review_date");

-- AddForeignKey
ALTER TABLE "visit_travels" ADD CONSTRAINT "visit_travels_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_travels" ADD CONSTRAINT "visit_travels_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_travels" ADD CONSTRAINT "visit_travels_to_client_id_fkey" FOREIGN KEY ("to_client_id") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_escalations" ADD CONSTRAINT "task_escalations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_escalations" ADD CONSTRAINT "task_escalations_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_escalations" ADD CONSTRAINT "task_escalations_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_escalations" ADD CONSTRAINT "task_escalations_suggested_employee_id_fkey" FOREIGN KEY ("suggested_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_escalations" ADD CONSTRAINT "task_escalations_sent_to_user_id_fkey" FOREIGN KEY ("sent_to_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_escalations" ADD CONSTRAINT "task_escalations_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "midday_reviews" ADD CONSTRAINT "midday_reviews_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "midday_reviews" ADD CONSTRAINT "midday_reviews_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "midday_reviews" ADD CONSTRAINT "midday_reviews_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

