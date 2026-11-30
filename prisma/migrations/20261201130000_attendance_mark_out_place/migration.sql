-- Attendance (client feedback 1 Dec 2026): the client / place at mark-out, kept apart from the mark-in
-- place. Until now a mark-out at a client wrote that client over the mark-in place.
ALTER TABLE "attendance_records" ADD COLUMN "time_out_work_place" TEXT;

-- Earlier days: the place at mark-out was the one stored (same client, or written over the mark-in one).
UPDATE "attendance_records"
SET "time_out_work_place" = "work_place"
WHERE "time_out" IS NOT NULL
  AND "time_out_work_location" IS NOT NULL
  AND "time_out_work_location" <> 'OFFICE'
  AND "work_place" IS NOT NULL;

-- A mark-in at the office never has a client: one stored there came from the mark-out.
UPDATE "attendance_records"
SET "work_place" = NULL
WHERE "work_location" = 'OFFICE'
  AND "work_place" IS NOT NULL;
