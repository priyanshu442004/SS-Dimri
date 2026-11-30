-- Careers open positions (client feedback 1 Dec 2026): positions created by administrators, resumes
-- uploaded against a position, and the contact details of whoever shared a resume. Additive only.

-- CreateTable
CREATE TABLE "job_openings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "designation" VARCHAR(200) NOT NULL,
    "salary_min" INTEGER,
    "salary_max" INTEGER,
    "salary_period" VARCHAR(5) NOT NULL DEFAULT 'MONTH',
    "description" TEXT NOT NULL,
    "jd_file_id" UUID,
    "status" VARCHAR(6) NOT NULL DEFAULT 'DRAFT',
    "published_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "job_openings_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "resume_submissions" ADD COLUMN "referrer_phone" VARCHAR(20),
ADD COLUMN "referrer_address" VARCHAR(500),
ADD COLUMN "referrer_other" VARCHAR(500),
ADD COLUMN "position_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "job_openings_jd_file_id_key" ON "job_openings"("jd_file_id");
CREATE INDEX "job_openings_organization_id_status_created_at_idx" ON "job_openings"("organization_id", "status", "created_at");
CREATE INDEX "resume_submissions_position_id_idx" ON "resume_submissions"("position_id");

-- AddForeignKey
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_jd_file_id_fkey" FOREIGN KEY ("jd_file_id") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "job_openings" ADD CONSTRAINT "job_openings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "resume_submissions" ADD CONSTRAINT "resume_submissions_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "job_openings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
