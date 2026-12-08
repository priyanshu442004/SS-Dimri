-- Client feedback 8 Dec 2026 (second round): per-person access grants, attendance geofence and location,
-- morning-plan approval reminder, candidate details. Additive only.

ALTER TABLE "access_restrictions" ADD COLUMN "shown_employee_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "access_restrictions" ADD COLUMN "shown_client_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "attendance_records" ADD COLUMN "lunch_out_latitude" DECIMAL(9,6);
ALTER TABLE "attendance_records" ADD COLUMN "lunch_out_longitude" DECIMAL(9,6);
ALTER TABLE "attendance_records" ADD COLUMN "lunch_in_latitude" DECIMAL(9,6);
ALTER TABLE "attendance_records" ADD COLUMN "lunch_in_longitude" DECIMAL(9,6);
ALTER TABLE "attendance_records" ADD COLUMN "time_in_distance_m" INTEGER;
ALTER TABLE "attendance_records" ADD COLUMN "time_in_fence" VARCHAR(4);
ALTER TABLE "attendance_records" ADD COLUMN "time_in_place_name" TEXT;
ALTER TABLE "attendance_records" ADD COLUMN "time_out_distance_m" INTEGER;
ALTER TABLE "attendance_records" ADD COLUMN "time_out_fence" VARCHAR(4);
ALTER TABLE "attendance_records" ADD COLUMN "time_out_place_name" TEXT;

ALTER TABLE "client_visits" ADD COLUMN "start_distance_m" INTEGER;
ALTER TABLE "client_visits" ADD COLUMN "start_fence" VARCHAR(4);
ALTER TABLE "client_visits" ADD COLUMN "end_distance_m" INTEGER;
ALTER TABLE "client_visits" ADD COLUMN "end_fence" VARCHAR(4);

ALTER TABLE "attendance_policies" ADD COLUMN "geofence_mode" VARCHAR(8) NOT NULL DEFAULT 'ENFORCE';
ALTER TABLE "attendance_policies" ADD COLUMN "geofence_radius_m" INTEGER NOT NULL DEFAULT 200;
ALTER TABLE "attendance_policies" ADD COLUMN "geofence_unknown" VARCHAR(8) NOT NULL DEFAULT 'ALLOW';
ALTER TABLE "attendance_policies" ADD COLUMN "plan_approval_remind_at" VARCHAR(5) NOT NULL DEFAULT '11:00';

ALTER TABLE "daily_plans" ADD COLUMN "approval_reminded_at" TIMESTAMPTZ(3);

ALTER TABLE "resume_submissions" ADD COLUMN "address" VARCHAR(500);
ALTER TABLE "resume_submissions" ADD COLUMN "qualification" VARCHAR(300);
ALTER TABLE "resume_submissions" ADD COLUMN "work_experience" TEXT;
ALTER TABLE "resume_submissions" ADD COLUMN "current_company" VARCHAR(200);
ALTER TABLE "resume_submissions" ADD COLUMN "total_experience" VARCHAR(60);
ALTER TABLE "resume_submissions" ADD COLUMN "name_from_resume" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "geo_places" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "client_id" UUID,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "radius_m" INTEGER,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "geo_places_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "geo_places_organization_id_client_id_idx" ON "geo_places"("organization_id", "client_id");
ALTER TABLE "geo_places" ADD CONSTRAINT "geo_places_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "geo_places" ADD CONSTRAINT "geo_places_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "geofence_passes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "pass_date" DATE NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "place_name" TEXT,
    "distance_m" INTEGER,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "blocked_reason" VARCHAR(300),
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "reason" TEXT,
    "requested_at" TIMESTAMPTZ(3),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "geofence_passes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "geofence_passes_organization_id_status_idx" ON "geofence_passes"("organization_id", "status");
CREATE INDEX "geofence_passes_employee_id_pass_date_idx" ON "geofence_passes"("employee_id", "pass_date");
ALTER TABLE "geofence_passes" ADD CONSTRAINT "geofence_passes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
