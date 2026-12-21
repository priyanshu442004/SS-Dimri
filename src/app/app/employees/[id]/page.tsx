import { employeeScope } from "@/lib/hierarchy";
import { teamOfDepartment } from "@/lib/domain/staff-departments";
import { notFound } from "next/navigation";
import { DeleteFileButton } from "@/components/delete-file-button";
import { canDeleteFiles } from "@/lib/services/file-removal";
import { prisma } from "@/lib/db";
import { can, parseExpiries, ROLE_LABELS, type Role } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import Link from "next/link";
import { assetsOf } from "@/lib/services/assets";
import { dateOnly, formatDate, formatDateTime, isoDateInTz, minutesToHhmm, monthRange } from "@/lib/dates";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import { TEAM_WORDS, teamOf, teamOptions } from "@/lib/domain/attendance-policy";
import { getPolicy } from "@/lib/services/office-rules";
import { employeeFiles, loadEmployeeProfile, onboardingDefaults } from "@/lib/services/employee-view";
import { Card, DetailList, humanize, Notice, PageHeader, StatusBadge, TabNav } from "@/components/ui";
import { OnboardingForm } from "../onboarding-form";
import { decideOnboardingAction, moveToExEmployeeAction, resendInvitationAction, resetPasswordAction, restoreEmployeeAction, saveEmployeeDetailsAction, updateAccessAction, updateRightsAction } from "../actions";
import { DeleteButton } from "@/components/delete-dialog";
import { canDelete } from "@/lib/services/deletions";
import { RightsForm } from "./rights-form";
import { ActionButton } from "@/components/action-button";
import { AccessForm, DecisionForm, ExitForm, ResetPasswordForm } from "./admin-forms";
import { EXIT_TYPES } from "@/lib/services/ex-employees";
import { LettersTab } from "./letters-tab";
import { AccessForm as PersonAccessForm } from "../../access/access-form";
import { saveAccessRuleAction } from "../../access/actions";
import { accessRule as loadAccessRule } from "@/lib/services/access-restrictions";
import { RESTRICTABLE_ROLES } from "@/lib/domain/access-restrictions";

export default async function EmployeeDetailPage({ params, searchParams }: PageProps<"/app/employees/[id]">) {
  const ctx = await requireCapability("employees.view");
  const { id } = await params;
  const sp = await searchParams;
  const tab = sp.tab === "edit" || sp.tab === "letters" ? sp.tab : "profile";
  // Leads open only the people in their own line (hierarchy rule); admins everyone.
  if (!(await prisma.employee.count({ where: { AND: [employeeScope(ctx), { id }] } }))) notFound();
  const e = await loadEmployeeProfile(ctx.organization.id, id);
  if (!e) notFound();
  const manage = can(ctx, "employees.manage");
  const approve = can(ctx, "employees.approve");
  const invite = can(ctx, "employees.invite");
  // Whoever approves a person must be able to read what they submitted.
  const seesPersonal = manage || approve;
  const accessManage = can(ctx, "access.manage");
  const mayDelete = canDelete(ctx, "employee") && e.id !== ctx.employee?.id && e.membership?.role !== "OWNER";

  const [designations, departments, colleagues] = manage
    ? await Promise.all([
        prisma.designation.findMany({ where: { organizationId: ctx.organization.id, OR: [{ isActive: true }, { employees: { some: { id } } }] }, orderBy: { sortOrder: "asc" } }),
        // Staff departments only (3 Dec 2026); the person's present one stays listed until it is changed.
        prisma.department.findMany({ where: { organizationId: ctx.organization.id, OR: [{ forStaff: true }, { employees: { some: { id } } }] }, orderBy: [{ forStaff: "desc" }, { code: "asc" }, { name: "asc" }] }),
        prisma.employee.findMany({
          where: { organizationId: ctx.organization.id, id: { not: e.id }, employmentStatus: { not: "EXITED" } },
          orderBy: { firstName: "asc" },
          select: { id: true, firstName: true, lastName: true },
        }),
      ])
    : [[], [], []];

  // Client & staff access of this one person (client feedback 8 Dec 2026): Select All / Select Manually.
  const accessRule = accessManage && tab === "profile" && e.membership && e.employmentStatus !== "EXITED" && (RESTRICTABLE_ROLES as readonly string[]).includes(e.membership.role)
    ? await loadAccessRule(ctx, "MEMBER", e.membership.id)
    : null;
  const name = `${e.firstName} ${e.lastName ?? ""}`.trim();
  const files = seesPersonal ? employeeFiles(e) : [];
  const lastEmail = (manage || invite) && e.membership
    ? await prisma.emailOutbox.findFirst({ where: { organizationId: ctx.organization.id, relatedUserId: e.membership.userId }, orderBy: { createdAt: "desc" } })
    : null;
  const EMAIL_KIND: Record<string, string> = {
    "staff.invitation": "Invitation", "staff.approved": "Approval", "staff.rejected": "Rejection", "staff.on_hold": "On-hold notice", "staff.hr_document": "Letter / memo",
  };

  return (
    <>
      <PageHeader
        title={name}
        back={{ href: "/app/employees", label: "Employees" }}
        actions={mayDelete && <DeleteButton entity="employee" id={e.id} redirectTo="/app/employees" />}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{e.permanentEmployeeCode ?? `${e.temporaryEmployeeCode} (temporary)`}</span>
            <StatusBadge status={e.approvalStatus} />
            {e.employmentStatus === "EXITED" ? <StatusBadge status="INACTIVE" label="Ex-Employee" /> : <StatusBadge status={e.employmentStatus} />}
            {e.membership && <span>· {ROLE_LABELS[e.membership.role as Role]}</span>}
          </span>
        }
      />
      {manage && (
        <TabNav
          current={tab}
          tabs={[
            { key: "profile", label: "Profile & approval", href: `/app/employees/${e.id}` },
            ...(ctx.viewOnly ? [] : [{ key: "edit", label: "Edit details", href: `/app/employees/${e.id}?tab=edit` }]),
            { key: "letters", label: "Letters & memos", href: `/app/employees/${e.id}?tab=letters` },
          ]}
        />
      )}

      {tab === "letters" && manage ? (
        <LettersTab
          ctx={ctx}
          e={e}
          letter={typeof sp.letter === "string" ? sp.letter : undefined}
          memo={typeof sp.memo === "string" ? sp.memo : undefined}
        />
      ) : tab === "edit" && manage ? (
        <Card className="max-w-4xl">
          <OnboardingForm action={saveEmployeeDetailsAction.bind(null, e.id)} d={onboardingDefaults(e)} selfService={false} aadhaarLast4={e.aadhaarLast4} />
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
          <div className="space-y-6">
            {e.employmentStatus === "EXITED" && (
              <Notice tone="warn">
                Ex-Employee — {EXIT_TYPES[(e.exitType ?? "OTHER") as keyof typeof EXIT_TYPES] ?? "Left"}{e.exitDate ? `, last working day ${formatDate(e.exitDate)}` : ""}.{e.exitReason ? ` ${e.exitReason}` : ""} Sign-in is disabled; attendance, payroll and letters are kept as history.
              </Notice>
            )}
            <Card title="Employment">
              <DetailList
                items={[
                  ["Designation", e.designation?.name],
                  ["Department", e.department?.name],
                  ["Appointment type", humanize(e.employmentType)],
                  ["Type of employment", e.workLocationType ? humanize(e.workLocationType) : null],
                  ["Date of joining", formatDate(e.dateOfJoining)],
                  ["Probation", e.probationEndDate ? `${formatDate(e.probationStartDate)} – ${formatDate(e.probationEndDate)}` : null],
                  ["Reports to", e.reportsTo.map((r) => `${r.manager.firstName} ${r.manager.lastName ?? ""}`.trim()).join(", ")],
                  ["Team", TEAM_WORDS[teamOf(e.attendanceProfile)]],
                  ["Login ID", e.membership?.user.username],
                  ["Approved", e.approvedAt ? `${formatDateTime(e.approvedAt)} by ${e.approvedBy?.name ?? "—"}` : null],
                ]}
              />
            </Card>
            <WorkSummary employeeId={e.id} timezone={ctx.organization.timezone} />
            <Card title="Personal & contact">
              <DetailList
                items={[
                  ["Mobile", e.mobile],
                  ["Email", e.email],
                  ["Official email", e.officialEmail],
                  ["Date of birth", seesPersonal ? formatDate(e.dateOfBirth) : "Restricted"],
                  ["Gender", e.gender ? humanize(e.gender) : null],
                  ["Current address", e.addresses.find((a) => a.type === "CURRENT")?.line1],
                  ["Emergency contact", e.emergencyContactName ? `${e.emergencyContactName} (${e.emergencyContactRelation ?? "—"}) ${e.emergencyContactPhone ?? ""}` : null],
                  ["PAN", seesPersonal ? e.panNumber : e.panNumber ? "On file" : null],
                  ["Aadhaar", e.aadhaarLast4 ? `XXXX XXXX ${e.aadhaarLast4}` : null],
                  ["Bank account", e.bankAccounts[0] ? `••••${e.bankAccounts[0].accountNumberLast4} · ${e.bankAccounts[0].ifscCode}` : null],
                  ["Qualification", e.qualifications[0]?.qualification],
                  ["Previous employer", e.previousEmployments[0]?.employerName],
                ]}
              />
            </Card>
            {seesPersonal && (
              <Card title="Documents">
                {files.length === 0 ? (
                  <p className="text-sm text-muted">No documents uploaded yet.</p>
                ) : (
                  <ul className="divide-y divide-line text-sm">
                    {files.map(([label, fileId]) => (
                      <li key={fileId} className="flex items-center justify-between py-2">
                        <span>{label}</span>
                        <span className="flex shrink-0 items-center gap-2">
                          <a href={`/api/files/${fileId}`} className="font-medium text-brand-700 hover:underline" target="_blank" rel="noopener noreferrer">
                            View
                          </a>
                          {canDeleteFiles(ctx) && <DeleteFileButton fileId={fileId} />}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}
            <AllottedWork employeeId={e.id} manage={can(ctx, "allocations.manage")} />
          </div>

          {(seesPersonal || invite) && (
            <div className="space-y-6">
              {approve && <Card title="Onboarding approval">
                {e.approvalStatus === "APPROVED" ? (
                  <>
                    <Notice tone="ok">Approved. Permanent ID {e.permanentEmployeeCode}.</Notice>
                    {manage && <p className="mt-3 text-sm"><Link href={`/app/employees/${e.id}?tab=letters`} className="font-medium text-brand-700 hover:underline">Letters &amp; memos</Link> — issue the appointment letter, offer letter or a memo.</p>}
                  </>
                ) : e.approvalStatus === "REJECTED" ? (
                  <Notice tone="danger">Rejected{e.reviewNotes ? ` (reason: ${e.reviewNotes.replace(/\.$/, "")})` : ""}. Waiting for the staff member to correct and resubmit.</Notice>
                ) : !e.onboardingSubmittedAt ? (
                  <Notice tone="warn">
                    Invited{e.membership?.mustChangePassword ? " — has not set a password yet" : " — password set, details not submitted yet"}. You can review once they submit their details.
                  </Notice>
                ) : (
                  <>
                    <div className="mb-3"><Notice tone={e.approvalStatus === "ON_HOLD" ? "warn" : "info"}>{e.approvalStatus === "ON_HOLD" ? "On hold" : "Under review"} — submitted {formatDateTime(e.onboardingSubmittedAt)}.</Notice></div>
                    {e.reviewNotes && <p className="mb-3 text-sm text-muted">Last note: {e.reviewNotes}</p>}
                    {manage && (
                      <p className="mb-3 text-sm">
                        To approve and send the appointment letter together, use{" "}
                        <Link href={`/app/employees/${e.id}?tab=letters`} className="font-medium text-brand-700 hover:underline">Letters &amp; memos</Link>.
                      </p>
                    )}
                    <DecisionForm action={decideOnboardingAction.bind(null, e.id)} canHold={e.approvalStatus !== "ON_HOLD"} />
                  </>
                )}
              </Card>}
              {accessManage && e.membership && e.membership.role !== "OWNER" && e.membership.userId !== ctx.user.id && (
                <Card title="Module access & extra rights">
                  <RightsForm
                    action={updateRightsAction.bind(null, e.id)}
                    role={e.membership.role as Role}
                    rights={e.membership.grantedCapabilities}
                    until={parseExpiries(e.membership.grantExpiries)}
                    today={isoDateInTz(new Date(), ctx.organization.timezone)}
                    restricted={e.membership.moduleRestricted}
                    modules={e.membership.allowedModules}
                    revoked={e.membership.revokedCapabilities}
                  />
                </Card>
              )}
              {accessRule && e.membership && (
                <Card title="Client & staff access">
                  <p className="mb-3 text-sm text-muted">Which clients and which staff members {e.firstName} may see. Select All, or Select Manually and tick them one by one. Rules for their whole role or team (in <Link href="/app/access" className="font-medium text-brand-700 hover:underline">Client &amp; team access</Link>) also apply.</p>
                  <PersonAccessForm action={saveAccessRuleAction} kind="MEMBER" scopeKey={e.membership.id}
                    employees={accessRule.employees.filter((x) => x.id !== e.id)} clients={accessRule.clients}
                    hiddenEmployeeIds={accessRule.hiddenEmployeeIds} hiddenClientIds={accessRule.hiddenClientIds}
                    manualEmployees={accessRule.manualEmployees} manualClients={accessRule.manualClients} stacked person={e.firstName} />
                </Card>
              )}
              {manage && e.membership && e.membership.role !== "OWNER" && e.employmentStatus !== "EXITED" && (
                <Card title="Access, role & reporting">
                  <AccessForm
                    action={updateAccessAction.bind(null, e.id)}
                    defaults={{
                      role: e.membership.role,
                      status: e.membership.status === "DISABLED" ? "DISABLED" : "ACTIVE",
                      designationId: e.designationId ?? "",
                      departmentId: e.departmentId ?? "",
                      employmentStatus: e.employmentStatus,
                      attendanceProfile: e.attendanceProfile,
                      managerIds: e.reportsTo.map((r) => r.managerId),
                    }}
                    designations={designations.map((d) => ({ value: d.id, label: d.name }))}
                    departments={departments.map((d) => ({ value: d.id, label: d.forStaff ? d.name : `${d.name} (old — choose a new department)`, team: teamOfDepartment(d.forStaff ? d.name : null) ?? undefined }))}
                    canDriver={can(ctx, "attendance.reporting_time")}
                    colleagues={colleagues.map((c) => ({ value: c.id, label: `${c.firstName} ${c.lastName ?? ""}`.trim() }))}
                    teams={teamOptions((await getPolicy(ctx.organization.id)).times).filter((t) => t.value !== "DRIVER" || can(ctx, "attendance.reporting_time") || e.attendanceProfile === "DRIVER")}
                  />
                </Card>
              )}
              {e.membership && (manage || invite) && e.employmentStatus !== "EXITED" && (
                <Card title="Sign-in">
                  <p className="mb-3 text-sm">Email: <span className="font-medium">{e.membership.user.email}</span></p>
                  {lastEmail && (
                    <p className="mb-3 text-xs text-muted">
                      Last email: {EMAIL_KIND[lastEmail.template] ?? lastEmail.template} ·{" "}
                      {lastEmail.status === "SENT" ? "sent" : lastEmail.status === "FAILED" ? <span className="text-danger">failed — {lastEmail.error}</span> : "not sent (test address)"} · {formatDateTime(lastEmail.createdAt)}
                    </p>
                  )}
                  {e.membership.mustChangePassword ? (
                    <>
                      <p className="mb-3 text-sm text-muted">
                        Temporary password not used yet{e.membership.tempPasswordExpiresAt ? ` · ${e.membership.tempPasswordExpiresAt < new Date() ? "expired" : "valid until"} ${formatDateTime(e.membership.tempPasswordExpiresAt)}` : ""}.
                      </p>
                      <ActionButton action={resendInvitationAction.bind(null, e.id)} confirm="Email a new temporary password? The previous one stops working.">Resend invitation</ActionButton>
                    </>
                  ) : manage ? (
                    <ResetPasswordForm action={resetPasswordAction.bind(null, e.id)} />
                  ) : null}
                </Card>
              )}
              {manage && e.membership?.role !== "OWNER" && e.membership?.userId !== ctx.user.id && e.approvalStatus === "APPROVED" && (
                e.employmentStatus === "EXITED" ? (
                  <Card title="Ex-Employee">
                    <p className="mb-3 text-sm text-muted">Joined again or moved by mistake? Bring them back: sign-in is allowed again. Allocate clients afresh if needed.</p>
                    <ActionButton action={restoreEmployeeAction.bind(null, e.id)} confirm={`Bring ${name} back as an active employee?`}>Bring back as active</ActionButton>
                  </Card>
                ) : (
                  <Card title="Resigned or terminated?">
                    <EmployeeAssets employeeId={e.id} exit />
                    <ExitForm action={moveToExEmployeeAction.bind(null, e.id)} today={isoDateInTz(new Date(), ctx.organization.timezone)} />
                  </Card>
                )
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** Allocation, task, attendance and timesheet summary for the current month. */
async function WorkSummary({ employeeId, timezone }: { employeeId: string; timezone: string }) {
  const today = isoDateInTz(new Date(), timezone);
  const { start, end } = monthRange(today);
  const [allocations, tasks, attendance, timesheet] = await Promise.all([
    prisma.teamAllocation.findMany({ where: { employeeId, status: { in: ["ACTIVE", "PLANNED"] } }, select: { id: true, client: { select: { tradeName: true } } } }),
    prisma.task.findMany({
      where: { status: { in: OPEN_STATUSES }, assignments: { some: { employeeId, removedAt: null } } },
      orderBy: { dueAt: { sort: "asc", nulls: "last" } },
      take: 6,
      select: { id: true, title: true, dueAt: true },
    }),
    prisma.attendanceRecord.groupBy({ by: ["status"], where: { employeeId, attendanceDate: { gte: start, lte: end } }, _count: true }),
    prisma.timesheetEntry.aggregate({ where: { employeeId, workDate: { gte: start, lte: dateOnly(today) } }, _sum: { approxMinutes: true }, _count: true }),
  ]);
  const att = (k: string) => attendance.find((a) => a.status === k)?._count ?? 0;
  return (
    <Card title="Work this month">
      <DetailList items={[
        ["Allocated clients", allocations.length ? allocations.map((a) => a.client.tradeName).join(", ") : "None"],
        ["Attendance", `${att("PRESENT")} present · ${att("HALF_DAY")} half days · ${att("LEAVE")} leave · ${att("ABSENT")} absent`],
        ["Timesheet", `${minutesToHhmm(timesheet._sum.approxMinutes ?? 0)} across ${timesheet._count} entries`],
        ["Open tasks", tasks.length ? <ul key="t" className="space-y-0.5">{tasks.map((t) => <li key={t.id}><Link href={`/app/tasks/${t.id}`} className="text-brand-700 hover:underline">{t.title}</Link>{t.dueAt && <span className="text-xs text-muted"> · due {formatDate(t.dueAt)}</span>}</li>)}</ul> : "None"],
      ]} />
    </Card>
  );
}

/**
 * Clients allotted to the person (Team allocation, current and planned) and, for a Team Lead, the team
 * members under them — reporting to them, or allotted to a client with them as reviewer / team leader
 * (client feedback, 26 Nov 2026).
 */
async function AllottedWork({ employeeId, manage = false }: { employeeId: string; manage?: boolean }) {
  const live = { status: { in: ["ACTIVE", "PLANNED"] as ("ACTIVE" | "PLANNED")[] } };
  const person = { id: true, firstName: true, lastName: true, designation: { select: { name: true } } } as const;
  const [allocations, reportees, underOnClients] = await Promise.all([
    prisma.teamAllocation.findMany({ where: { employeeId, ...live }, orderBy: [{ client: { tradeName: "asc" } }, { startDate: "asc" }], select: { id: true, status: true, startDate: true, resourceType: true, client: { select: { id: true, tradeName: true } } } }),
    prisma.employeeReportingRelationship.findMany({ where: { managerId: employeeId, employee: { employmentStatus: { not: "EXITED" } } }, select: { employee: { select: person } } }),
    prisma.teamAllocation.findMany({
      where: { ...live, employeeId: { not: employeeId }, OR: [{ reportsToEmployeeId: employeeId }, { teamLeaderEmployeeId: employeeId }], employee: { employmentStatus: { not: "EXITED" } } },
      select: { employee: { select: person }, client: { select: { tradeName: true } } },
    }),
  ]);
  // One row per client (a client can be allotted twice, e.g. two services).
  const clients = [...new Map(allocations.map((a) => [a.client.id, a])).values()];
  const team = new Map<string, { e: (typeof reportees)[number]["employee"]; reports: boolean; clients: Set<string> }>();
  for (const r of reportees) team.set(r.employee.id, { e: r.employee, reports: true, clients: new Set() });
  for (const a of underOnClients) {
    const t = team.get(a.employee.id) ?? { e: a.employee, reports: false, clients: new Set<string>() };
    t.clients.add(a.client.tradeName);
    team.set(a.employee.id, t);
  }
  const members = [...team.values()].sort((x, y) => x.e.firstName.localeCompare(y.e.firstName));
  const nm = (x: { firstName: string; lastName: string | null }) => `${x.firstName} ${x.lastName ?? ""}`.trim();
  return (
    <Card title="Allotted clients & team" actions={manage && clients.length > 0 && (
      <span className="flex flex-wrap gap-3 text-xs">
        <Link href={`/app/allocations/bulk?tab=transfer&from=${employeeId}`} className="font-medium text-brand-700 hover:underline">Transfer clients</Link>
        <Link href={`/app/allocations/bulk?tab=handover&from=${employeeId}`} className="font-medium text-brand-700 hover:underline">Hand over while away</Link>
      </span>
    )}>
      <h3 className="mb-1 text-sm font-semibold">Allotted clients ({clients.length})</h3>
      {clients.length === 0 ? <p className="text-sm text-muted">No client is allotted. Allot clients in <Link href="/app/allocations" className="font-medium text-brand-700 hover:underline">Team allocation</Link>.</p> : (
        <ul className="divide-y divide-line text-sm">
          {clients.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-1.5">
              <Link href={`/app/clients/${a.client.id}`} className="font-medium text-brand-700 hover:underline">{a.client.tradeName}</Link>
              <span className="text-xs text-muted">{[a.resourceType, a.status === "PLANNED" ? `starts ${formatDate(a.startDate)}` : `since ${formatDate(a.startDate)}`].filter(Boolean).join(" · ")}</span>
            </li>
          ))}
        </ul>
      )}
      {members.length > 0 && (
        <>
          <h3 className="mb-1 mt-4 text-sm font-semibold">Allotted team members ({members.length})</h3>
          <ul className="divide-y divide-line text-sm">
            {members.map(({ e: m, reports, clients: cs }) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-1.5">
                <span><Link href={`/app/employees/${m.id}`} className="font-medium text-brand-700 hover:underline">{nm(m)}</Link>{m.designation && <span className="text-xs text-muted"> · {m.designation.name}</span>}</span>
                <span className="text-xs text-muted">{[reports && "Reports to them", cs.size > 0 && `On ${[...cs].sort().join(", ")}`].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/** Office assets with the person (tracker S.No. 90): listed before the exit form, so they are taken back. */
async function EmployeeAssets({ employeeId, exit = false }: { employeeId: string; exit?: boolean }) {
  const rows = (await assetsOf(employeeId)).filter((r) => !r.returnedOn);
  if (!rows.length) return exit ? <p className="mb-3 text-xs text-muted">No office assets are with this person.</p> : null;
  return (
    <div className="mb-3 rounded-md border border-warn/30 bg-warn-bg/50 p-3 text-sm">
      <p className="font-medium">{rows.length} office asset{rows.length > 1 ? "s are" : " is"} with this person{exit ? " — take them back before the last day" : ""}:</p>
      <ul className="mt-1 list-disc pl-5 text-xs">{rows.map((r) => <li key={r.id}>{r.asset.description} ({r.asset.code}) · since {formatDate(r.issuedOn)}</li>)}</ul>
      <Link href="/app/assets" className="mt-1 inline-block text-xs font-medium text-brand-700 hover:underline">Open the assets register</Link>
    </div>
  );
}
