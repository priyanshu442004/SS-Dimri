// The staff departments (client, 3 Dec 2026: "Department need to correct as per below list"). They are the
// list on the employee record, in reports and filters. Four of them are also a team that decides the working
// hours (Attendance → Team timings), so picking the department sets the team; Office boy and Audit
// department keep whichever team is chosen (office hours by default).

export type StaffTeam = "STANDARD" | "ONSITE" | "MULTI_CLIENT" | "DRIVER";

export const STAFF_DEPARTMENTS: { code: string; name: string; team: StaffTeam | null }[] = [
  { code: "SD-01", name: "Backend Team", team: "STANDARD" },
  { code: "SD-02", name: "Multi-Client Visit Team", team: "MULTI_CLIENT" },
  { code: "SD-03", name: "Outsourcing – Full Time", team: "ONSITE" },
  { code: "SD-04", name: "Driver", team: "DRIVER" },
  { code: "SD-05", name: "Office boy", team: null },
  { code: "SD-06", name: "Audit department", team: null },
];

const norm = (s: string) => s.toLowerCase().replace(/[–—-]/g, "-").replace(/\s+/g, " ").trim();

/** The team a staff department decides (null = the department leaves the team as chosen). */
export function teamOfDepartment(name: string | null | undefined): StaffTeam | null {
  if (!name) return null;
  return STAFF_DEPARTMENTS.find((d) => norm(d.name) === norm(name))?.team ?? null;
}

/** The staff department that matches a team, for people who have none yet. */
export function departmentForTeam(team: string): string {
  return STAFF_DEPARTMENTS.find((d) => d.team === team)?.name ?? "Backend Team";
}
