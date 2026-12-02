-- 2 Dec 2026, client: three teams decide the working hours.
--   Backend team (STANDARD)            office hours 9:30–18:30
--   Outsourcing team (ONSITE)          9 hours from the client's opening time
--   Multi-client visit team (new)      office hours; 8 h 30 min on a day marked in or out at a client
-- The two old-policy profiles go: "far-off client" people become the multi-client visit team (they
-- go out to clients), "reduced hours" (nobody on it) becomes the backend team.

ALTER TABLE "attendance_policies" ADD COLUMN "multi_client_site_minutes" INTEGER NOT NULL DEFAULT 510;
ALTER TABLE "attendance_policies" ALTER COLUMN "onsite_required_minutes" SET DEFAULT 540;

CREATE TYPE "AttendanceProfile_new" AS ENUM ('STANDARD', 'ONSITE', 'MULTI_CLIENT');
ALTER TABLE "employees" ALTER COLUMN "attendance_profile" DROP DEFAULT;
ALTER TABLE "employees" ALTER COLUMN "attendance_profile" TYPE "AttendanceProfile_new"
  USING (CASE "attendance_profile"::text
           WHEN 'FAR_CLIENT' THEN 'MULTI_CLIENT'
           WHEN 'REDUCED_HOURS' THEN 'STANDARD'
           ELSE "attendance_profile"::text END)::"AttendanceProfile_new";
ALTER TYPE "AttendanceProfile" RENAME TO "AttendanceProfile_old";
ALTER TYPE "AttendanceProfile_new" RENAME TO "AttendanceProfile";
DROP TYPE "AttendanceProfile_old";
ALTER TABLE "employees" ALTER COLUMN "attendance_profile" SET DEFAULT 'STANDARD';
