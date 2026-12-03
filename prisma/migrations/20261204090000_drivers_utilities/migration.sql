-- 3 Dec 2026 round: driver duty & overtime, reporting time changes, staff departments, advance policy,
-- utility bills. Additive only.

ALTER TYPE "AttendanceProfile" ADD VALUE IF NOT EXISTS 'DRIVER';

ALTER TABLE "attendance_policies"
  ADD COLUMN "driver_reporting_time" VARCHAR(5) NOT NULL DEFAULT '09:30',
  ADD COLUMN "driver_duty_minutes" INTEGER NOT NULL DEFAULT 600,
  ADD COLUMN "driver_overtime_rate" DECIMAL(8,2) NOT NULL DEFAULT 100,
  ADD COLUMN "driver_overtime_step_minutes" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN "advance_min_service_months" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "advance_max_times_salary" DECIMAL(5,2) DEFAULT 1,
  ADD COLUMN "advance_max_amount" DECIMAL(12,2),
  ADD COLUMN "advance_max_instalments" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN "advance_max_emi_percent" INTEGER NOT NULL DEFAULT 50,
  ADD COLUMN "advance_one_open_only" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "departments" ADD COLUMN "for_staff" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "reporting_time_overrides" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "employee_id" UUID NOT NULL,
  "work_date" DATE NOT NULL,
  "reporting_time" VARCHAR(5) NOT NULL,
  "reason" TEXT NOT NULL,
  "set_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "reporting_time_overrides_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "reporting_time_overrides_employee_id_work_date_key" ON "reporting_time_overrides"("employee_id", "work_date");
CREATE INDEX "reporting_time_overrides_organization_id_work_date_idx" ON "reporting_time_overrides"("organization_id", "work_date");
ALTER TABLE "reporting_time_overrides" ADD CONSTRAINT "reporting_time_overrides_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reporting_time_overrides" ADD CONSTRAINT "reporting_time_overrides_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reporting_time_overrides" ADD CONSTRAINT "reporting_time_overrides_set_by_id_fkey" FOREIGN KEY ("set_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "utility_bills" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "provider" TEXT,
  "account_number" TEXT,
  "location" TEXT,
  "frequency" VARCHAR(16) NOT NULL,
  "every_n_days" INTEGER,
  "due_day" INTEGER,
  "next_due_date" DATE,
  "lead_days" INTEGER NOT NULL DEFAULT 2,
  "usual_amount" DECIMAL(12,2),
  "maker_id" UUID,
  "checker_id" UUID,
  "owner_id" UUID,
  "remark" TEXT,
  "last_reminder_on" DATE,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "utility_bills_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "utility_bills_organization_id_is_active_next_due_date_idx" ON "utility_bills"("organization_id", "is_active", "next_due_date");
ALTER TABLE "utility_bills" ADD CONSTRAINT "utility_bills_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "utility_bills" ADD CONSTRAINT "utility_bills_maker_id_fkey" FOREIGN KEY ("maker_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "utility_bills" ADD CONSTRAINT "utility_bills_checker_id_fkey" FOREIGN KEY ("checker_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "utility_bills" ADD CONSTRAINT "utility_bills_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "utility_bill_payments" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "bill_id" UUID NOT NULL,
  "due_date" DATE NOT NULL,
  "paid_on" DATE NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "reference" TEXT NOT NULL,
  "note" TEXT,
  "paid_by_id" UUID,
  "verified_at" TIMESTAMPTZ(3),
  "verified_by_id" UUID,
  "checker_remark" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "utility_bill_payments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "utility_bill_payments_bill_id_due_date_key" ON "utility_bill_payments"("bill_id", "due_date");
CREATE INDEX "utility_bill_payments_organization_id_paid_on_idx" ON "utility_bill_payments"("organization_id", "paid_on");
ALTER TABLE "utility_bill_payments" ADD CONSTRAINT "utility_bill_payments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "utility_bill_payments" ADD CONSTRAINT "utility_bill_payments_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "utility_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "utility_bill_payments" ADD CONSTRAINT "utility_bill_payments_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "utility_bill_payments" ADD CONSTRAINT "utility_bill_payments_verified_by_id_fkey" FOREIGN KEY ("verified_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
