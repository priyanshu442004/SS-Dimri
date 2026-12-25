-- Holidays on the same date every year (client, 25 Dec 2026): they carry forward by themselves, in the uploaded calendar or not.
CREATE TABLE "fixed_holidays" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "month" INTEGER NOT NULL,
    "day" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "skipped_years" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fixed_holidays_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fixed_holidays_organization_id_month_day_key" ON "fixed_holidays"("organization_id", "month", "day");
ALTER TABLE "fixed_holidays" ADD CONSTRAINT "fixed_holidays_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "holidays" ADD COLUMN "fixed_holiday_id" UUID;
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_fixed_holiday_id_fkey" FOREIGN KEY ("fixed_holiday_id") REFERENCES "fixed_holidays"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The three national holidays, for every firm. The scheduled job fills the coming years from them; past dates are not touched.
INSERT INTO "fixed_holidays" ("id", "organization_id", "month", "day", "name")
SELECT gen_random_uuid(), o."id", d.m, d.d, d.n
FROM "organizations" o CROSS JOIN (VALUES (1, 26, 'Republic Day'), (8, 15, 'Independence Day'), (10, 2, 'Gandhi Jayanti')) AS d(m, d, n);
