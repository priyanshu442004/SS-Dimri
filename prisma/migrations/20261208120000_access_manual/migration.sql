-- Client & staff access: "Select manually" mode per list (client feedback 8 Dec 2026).
ALTER TABLE "access_restrictions" ADD COLUMN "manual_employees" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "access_restrictions" ADD COLUMN "manual_clients" BOOLEAN NOT NULL DEFAULT false;
