-- 2 Dec 2026, client: "Conveyance per day approval not required; conveyance need to add direct in
-- payroll sheet; if any confusion I will reject from payroll sheet."
-- New claims are saved as APPROVED (in payroll). Claims still waiting for approval go into payroll too;
-- decided_by_id stays NULL, which marks them as added without an administrator's decision.
UPDATE conveyance_claims
SET status = 'APPROVED', decided_at = now(), updated_at = now()
WHERE status = 'PENDING';
