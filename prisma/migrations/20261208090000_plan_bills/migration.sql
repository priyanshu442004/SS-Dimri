-- Feedback 8 Dec 2026 (additive only): utility bills as morning-plan lines.
ALTER TABLE "daily_plan_items" ADD COLUMN "utility_bill_id" UUID;
ALTER TABLE "daily_plan_items" ADD COLUMN "bill_due_date" DATE;
CREATE INDEX "daily_plan_items_utility_bill_id_idx" ON "daily_plan_items"("utility_bill_id");
ALTER TABLE "daily_plan_items" ADD CONSTRAINT "daily_plan_items_utility_bill_id_fkey" FOREIGN KEY ("utility_bill_id") REFERENCES "utility_bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- "Compliance" as a type of work in every firm's Team Daily Work Log (client, 8 Dec 2026), before "Other".
INSERT INTO "work_types" ("id", "organization_id", "name", "sort_order", "is_active", "created_at", "updated_at")
SELECT gen_random_uuid(), o."id", 'Compliance',
       COALESCE((SELECT w."sort_order" FROM "work_types" w WHERE w."organization_id" = o."id" AND w."name" = 'Other'), 99),
       true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "organizations" o
WHERE EXISTS (SELECT 1 FROM "work_types" w WHERE w."organization_id" = o."id")
ON CONFLICT ("organization_id", "name") DO NOTHING;
UPDATE "work_types" SET "sort_order" = "sort_order" + 1, "updated_at" = CURRENT_TIMESTAMP WHERE "name" = 'Other';
