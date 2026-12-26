-- 26 Dec 2026 round.
-- "Deduct in salary of" on the employee's own advance request (developer task 12).
ALTER TABLE "advance_requests" ADD COLUMN "start_month" VARCHAR(7);
-- Why a task was cancelled (developer task 11).
ALTER TABLE "tasks" ADD COLUMN "cancel_reason" VARCHAR(24);
-- The review list, the unallocated list and the trackers look tasks up by these.
CREATE INDEX "compliance_entries_organization_id_due_date_idx" ON "compliance_entries"("organization_id", "due_date");
CREATE INDEX "tasks_organization_id_workflow_code_idx" ON "tasks"("organization_id", "workflow_code");
