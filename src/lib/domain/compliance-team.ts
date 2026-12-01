// Who an automatic compliance task goes to (sheet "How ERP should use this", point 3): the team allocated to
// the client in Team Allocation — maker = junior, checker = mid-level / team lead, final reviewer = HOD
// (senior). A person named on the client's compliance overrides the allocation. With no one allocated the
// task goes to the compliance's "if not allocated" person, with a warning to allocate. Pure.

export type TeamAllocationLite = {
  employeeId: string;
  seniorityLevel: string | null;
  reportsToEmployeeId: string | null;
  teamLeaderEmployeeId: string | null;
  /** Department of the service the allocation is for (null = the whole client). */
  department: string | null;
  startDate: Date;
};

export type ComplianceTeam = {
  makerId: string | null;
  checkerId: string | null;
  reviewerId: string | null;
  /** No maker from the overrides or the allocation: the task went to the fallback person (or nobody). */
  unallocated: boolean;
};

const JUNIOR = ["JUNIOR", "TRAINEE"];
const MID = ["MID_LEVEL"];
const SENIOR = ["SENIOR", "TEAM_LEADER"];

export function resolveComplianceTeam(
  allocations: TeamAllocationLite[],
  department: string,
  overrides: { makerId?: string | null; checkerId?: string | null; reviewerId?: string | null },
  fallbackId: string | null,
): ComplianceTeam {
  // Allocations for this department's service, when there are any; otherwise the client's whole team.
  const forDept = allocations.filter((a) => a.department === department);
  const pool = [...(forDept.length ? forDept : allocations)].sort((a, b) => b.startDate.getTime() - a.startDate.getTime());
  const pick = (levels: (string | null)[], not: (string | null)[] = []) => pool.find((a) => levels.includes(a.seniorityLevel) && !not.includes(a.employeeId)) ?? null;

  const makerAlloc = pick(JUNIOR) ?? pick(MID) ?? pick([null]) ?? pick(SENIOR);
  let makerId = overrides.makerId ?? makerAlloc?.employeeId ?? null;
  let unallocated = false;
  if (!makerId) {
    makerId = fallbackId;
    unallocated = true;
  }
  const mine = pool.find((a) => a.employeeId === makerId) ?? makerAlloc;
  const differs = (id: string | null | undefined) => (id && id !== makerId ? id : null);
  const checkerId = overrides.checkerId ?? pick(MID, [makerId])?.employeeId ?? differs(mine?.reportsToEmployeeId) ?? pick(SENIOR, [makerId])?.employeeId ?? null;
  const reviewerId = overrides.reviewerId ?? pick(SENIOR, [makerId])?.employeeId ?? differs(mine?.teamLeaderEmployeeId) ?? null;
  return { makerId, checkerId, reviewerId, unallocated };
}
