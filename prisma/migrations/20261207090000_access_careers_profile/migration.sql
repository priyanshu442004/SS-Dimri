-- Feedback 7 Dec 2026 (additive only).
ALTER TABLE "organization_memberships" ADD COLUMN "revoked_capabilities" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "resume_submissions" ADD COLUMN "profile" JSONB;
ALTER TABLE "resume_submissions" ADD COLUMN "profile_status" VARCHAR(8);
ALTER TABLE "resume_submissions" ADD COLUMN "profile_at" TIMESTAMPTZ(3);

CREATE TABLE "access_restrictions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "scope_kind" VARCHAR(10) NOT NULL,
    "scope_key" VARCHAR(40) NOT NULL,
    "hidden_employee_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hidden_client_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "access_restrictions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "access_restrictions_organization_id_scope_kind_scope_key_key" ON "access_restrictions"("organization_id", "scope_kind", "scope_key");
ALTER TABLE "access_restrictions" ADD CONSTRAINT "access_restrictions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
