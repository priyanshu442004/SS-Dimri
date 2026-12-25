-- AlterEnum
ALTER TYPE "AttendanceRequestKind" ADD VALUE 'CLIENT_HOLIDAY';

-- AlterTable
ALTER TABLE "attendance_policies" ADD COLUMN     "eod_escalate_minutes" INTEGER NOT NULL DEFAULT 120,
ADD COLUMN     "request_escalate_minutes" INTEGER NOT NULL DEFAULT 240;

-- AlterTable
ALTER TABLE "attendance_requests" ADD COLUMN     "sitting_at" VARCHAR(160),
ADD COLUMN     "approver_employee_id" UUID,
ADD COLUMN     "approver_level" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "approver_since" TIMESTAMPTZ(3),
ADD COLUMN     "client_id" UUID,
ADD COLUMN     "proof_file_id" UUID;

-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "einvoice_applicable" BOOLEAN,
ADD COLUMN     "einvoice_from" DATE,
ADD COLUMN     "lut_witnesses" JSONB;

-- AlterTable
ALTER TABLE "compliance_entries" ADD COLUMN     "hold_reason" TEXT,
ADD COLUMN     "track_status" VARCHAR(24),
ADD COLUMN     "tracker_values" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "constitution_members" ADD COLUMN     "din" VARCHAR(8),
ADD COLUMN     "kyc_filed_on" DATE,
ADD COLUMN     "kyc_reference" VARCHAR(40);

-- AlterTable
ALTER TABLE "daily_plans" ADD COLUMN     "eod_level" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "eod_level_at" TIMESTAMPTZ(3),
ADD COLUMN     "eod_told_employee_id" UUID;

-- AlterTable
ALTER TABLE "leave_requests" ADD COLUMN     "sitting_at" VARCHAR(160),
ADD COLUMN     "approver_employee_id" UUID,
ADD COLUMN     "approver_level" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "approver_since" TIMESTAMPTZ(3),
ADD COLUMN     "client_id" UUID;

-- CreateTable
CREATE TABLE "client_portal_logins" (
    "id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "portal" VARCHAR(12) NOT NULL,
    "login_id" TEXT,
    "password_encrypted" TEXT,
    "status" VARCHAR(16),
    "checked_on" DATE,
    "checked_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "client_portal_logins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracker_records" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "register" VARCHAR(16) NOT NULL,
    "period_key" VARCHAR(30) NOT NULL DEFAULT '',
    "line_key" VARCHAR(40) NOT NULL DEFAULT '',
    "status" VARCHAR(24),
    "values" JSONB NOT NULL DEFAULT '{}',
    "next_action" TEXT,
    "next_action_on" DATE,
    "alerts" JSONB NOT NULL DEFAULT '{}',
    "closed_at" TIMESTAMPTZ(3),
    "created_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tracker_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_weekly_timings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "days" JSONB NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_weekly_timings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_holidays" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "holiday_date" DATE NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "client_portal_logins_client_id_portal_key" ON "client_portal_logins"("client_id", "portal");

-- CreateIndex
CREATE INDEX "tracker_records_organization_id_register_period_key_idx" ON "tracker_records"("organization_id", "register", "period_key");

-- CreateIndex
CREATE UNIQUE INDEX "tracker_records_client_id_register_period_key_line_key_key" ON "tracker_records"("client_id", "register", "period_key", "line_key");

-- CreateIndex
CREATE INDEX "client_weekly_timings_organization_id_idx" ON "client_weekly_timings"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "client_weekly_timings_client_id_effective_from_key" ON "client_weekly_timings"("client_id", "effective_from");

-- CreateIndex
CREATE INDEX "client_holidays_organization_id_holiday_date_idx" ON "client_holidays"("organization_id", "holiday_date");

-- CreateIndex
CREATE UNIQUE INDEX "client_holidays_client_id_holiday_date_key" ON "client_holidays"("client_id", "holiday_date");

-- AddForeignKey
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_approver_employee_id_fkey" FOREIGN KEY ("approver_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_requests" ADD CONSTRAINT "attendance_requests_approver_employee_id_fkey" FOREIGN KEY ("approver_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_requests" ADD CONSTRAINT "attendance_requests_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_requests" ADD CONSTRAINT "attendance_requests_proof_file_id_fkey" FOREIGN KEY ("proof_file_id") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_portal_logins" ADD CONSTRAINT "client_portal_logins_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracker_records" ADD CONSTRAINT "tracker_records_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracker_records" ADD CONSTRAINT "tracker_records_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_weekly_timings" ADD CONSTRAINT "client_weekly_timings_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_holidays" ADD CONSTRAINT "client_holidays_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
