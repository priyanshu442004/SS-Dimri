-- The last working day's unfinished lines join the day's to-do list by themselves, once per plan (client, 12 Dec 2026).
ALTER TABLE "daily_plans" ADD COLUMN "carried_at" TIMESTAMPTZ(3);
