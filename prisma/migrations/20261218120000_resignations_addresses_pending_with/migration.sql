-- AlterTable
ALTER TABLE "attendance_records" ADD COLUMN     "lunch_in_address" TEXT,
ADD COLUMN     "lunch_out_address" TEXT,
ADD COLUMN     "time_in_address" TEXT,
ADD COLUMN     "time_out_address" TEXT;

-- AlterTable
ALTER TABLE "client_visits" ADD COLUMN     "end_address" TEXT,
ADD COLUMN     "start_address" TEXT;

-- AlterTable
ALTER TABLE "daily_plan_items" ADD COLUMN     "pending_with" VARCHAR(8);

-- CreateTable
CREATE TABLE "resignations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "resigned_on" DATE NOT NULL,
    "last_working_day" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "exited_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "resignations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "geo_addresses" (
    "lat_key" DECIMAL(8,4) NOT NULL,
    "lng_key" DECIMAL(8,4) NOT NULL,
    "address" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "geo_addresses_pkey" PRIMARY KEY ("lat_key","lng_key")
);

-- CreateIndex
CREATE INDEX "resignations_organization_id_status_idx" ON "resignations"("organization_id", "status");

-- CreateIndex
CREATE INDEX "resignations_employee_id_idx" ON "resignations"("employee_id");

-- AddForeignKey
ALTER TABLE "resignations" ADD CONSTRAINT "resignations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resignations" ADD CONSTRAINT "resignations_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resignations" ADD CONSTRAINT "resignations_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

