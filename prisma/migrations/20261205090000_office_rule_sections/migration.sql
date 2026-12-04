-- 4 Dec 2026 round: Office rules an administrator adds or rewrites. Additive only.

CREATE TABLE "office_rule_sections" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "key" VARCHAR(60) NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "points" TEXT[],
  "position" INTEGER NOT NULL DEFAULT 0,
  "hidden" BOOLEAN NOT NULL DEFAULT false,
  "updated_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "office_rule_sections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "office_rule_sections_organization_id_key_key" ON "office_rule_sections"("organization_id", "key");

ALTER TABLE "office_rule_sections" ADD CONSTRAINT "office_rule_sections_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
