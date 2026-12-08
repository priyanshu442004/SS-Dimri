import Link from "next/link";
import { DeleteFileButton } from "@/components/delete-file-button";
import { canDeleteFiles } from "@/lib/services/file-removal";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { CAPABILITIES, can, ROLE_LABELS, type Capability, type Role } from "@/lib/permissions";
import { formatDate, formatDateTime, isoDateInTz, toIsoDate } from "@/lib/dates";
import { getPolicy } from "@/lib/services/attendance";
import { Card, DetailList, humanize, Notice, PageHeader, Pagination, TabNav, Table, Td, Th } from "@/components/ui";
import { ActionButton } from "@/components/action-button";
import { addHolidayAction, uploadHolidaysAction, addListItemAction, removeHolidayAction, saveCertificateAction, saveLetterheadAction, saveOrganizationAction, savePolicyAction, savePreferencesAction, toggleListItemAction, uploadLeavePolicyAction } from "./actions";
import { CertificateForm, HolidayForm, HolidayUploadForm, LeavePolicyDocForm, LetterheadForm, ListItemForm, OrganizationForm, PolicyForm, PreferencesForm } from "./forms";
import { Settings } from "lucide-react";
import { DEFAULT_PARAMS, MESSAGE_EVENTS, parseTriggers } from "@/lib/services/messaging";
import { saveMessagingAction, testMessageAction } from "./messaging-actions";
import { MessagingForm, TestMessageForm } from "./messaging-forms";
import { GeoPlaces } from "@/components/geo-places";
import { listPlaces, placeCounts } from "@/lib/services/geofence";
import { removePlaceAction, savePlaceAction } from "../geo-actions";

export default async function SettingsPage({ searchParams }: PageProps<"/app/settings">) {
  const ctx = await requireCapability("org.manage");
  const sp = await searchParams;
  const tab = (["policy", "locations", "audit", "roles", "lists", "messaging"] as const).find((t) => t === sp.tab) ?? "organization";
  return (
    <>
      <PageHeader icon={<Settings />} title="Settings" description="Organization registration, certificate, leave & timing policy, email & WhatsApp, and audit log." />
      <TabNav
        current={tab}
        tabs={[
          { key: "organization", label: "Organization", href: "/app/settings" },
          { key: "policy", label: "Leave & timing policy", href: "/app/settings?tab=policy" },
          { key: "locations", label: "Attendance locations", href: "/app/settings?tab=locations" },
          { key: "lists", label: "Lists & preferences", href: "/app/settings?tab=lists" },
          { key: "messaging", label: "Email & WhatsApp", href: "/app/settings?tab=messaging" },
          { key: "roles", label: "Roles & permissions", href: "/app/settings?tab=roles" },
          { key: "audit", label: "Audit log", href: "/app/settings?tab=audit" },
        ]}
      />
      {tab === "organization" && <OrgTab />}
      {tab === "policy" && <PolicyTab />}
      {tab === "locations" && <LocationsTab />}
      {tab === "audit" && <AuditTab />}
      {tab === "roles" && <RolesTab />}
      {tab === "lists" && <ListsTab />}
      {tab === "messaging" && <MessagingTab />}
    </>
  );

  async function MessagingTab() {
    const [m, logs] = await Promise.all([
      prisma.organizationMessaging.findUnique({ where: { organizationId: ctx.organization.id } }),
      prisma.messageLog.findMany({ where: { organizationId: ctx.organization.id }, orderBy: { createdAt: "desc" }, take: 15 }),
    ]);
    const triggers = parseTriggers(m?.triggers);
    const active = Object.values(triggers).filter((t) => t.email || t.whatsapp).length;
    return (
      <div className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <Card title="Email & WhatsApp messages">
          <p className="mb-4 text-sm text-muted">
            Connect the firm&apos;s email and WhatsApp Business accounts, then choose which ERP events send a message. Messages then go out automatically, to the same people who get the notice in the ERP.
            {active ? <> <strong className="text-ink">{active}</strong> event{active === 1 ? "" : "s"} set up.</> : " No events set up yet."}
          </p>
          <MessagingForm
            action={saveMessagingAction}
            events={MESSAGE_EVENTS}
            defaultParams={DEFAULT_PARAMS}
            d={{
              emailEnabled: !!m?.emailEnabled, smtpHost: m?.smtpHost ?? "", smtpPort: m?.smtpPort ? String(m.smtpPort) : "", smtpUser: m?.smtpUser ?? "",
              hasSmtpPass: !!m?.smtpPassEnc, fromEmail: m?.fromEmail ?? "", fromName: m?.fromName ?? "",
              whatsappEnabled: !!m?.whatsappEnabled, waPhoneNumberId: m?.waPhoneNumberId ?? "", waBusinessAccountId: m?.waBusinessAccountId ?? "",
              hasWaToken: !!m?.waTokenEnc, waApiVersion: m?.waApiVersion ?? "v21.0", triggers,
            }}
          />
        </Card>
        <div className="space-y-6">
          <Card title="Test">
            <div className="space-y-4">
              <TestMessageForm action={testMessageAction.bind(null, "EMAIL")} channel="EMAIL" />
              <TestMessageForm action={testMessageAction.bind(null, "WHATSAPP")} channel="WHATSAPP" />
              <p className="text-xs text-muted">Save first. A WhatsApp test without a template name uses Meta&apos;s ready-made &ldquo;hello_world&rdquo; template.</p>
            </div>
          </Card>
          <Card title="Recent WhatsApp messages" padded={false}>
            {logs.length === 0 ? <p className="p-4 text-sm text-muted">None sent yet.</p> : (
              <ul className="divide-y divide-line text-sm">
                {logs.map((l) => (
                  <li key={l.id} className="px-4 py-2">
                    <span className="flex justify-between gap-2"><span className="font-mono text-xs">{l.recipient}</span><span className={l.status === "SENT" ? "text-ok" : "text-danger"}>{l.status === "SENT" ? "Sent" : "Failed"}</span></span>
                    <span className="block text-xs text-muted">{l.event} · {formatDateTime(l.createdAt, ctx.organization.timezone)}{l.error ? ` · ${l.error}` : ""}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    );
  }

  async function OrgTab() {
    const [org, cert, docs, users, people] = await Promise.all([
      prisma.organization.findUniqueOrThrow({ where: { id: ctx.organization.id }, include: { constitution: true } }),
      prisma.organizationCertificate.findUnique({ where: { organizationId: ctx.organization.id }, include: { file: { select: { id: true, originalFileName: true } } } }),
      prisma.organizationDocument.findMany({ where: { organizationId: ctx.organization.id }, orderBy: { createdAt: "desc" }, include: { file: { select: { id: true, originalFileName: true } } } }),
      prisma.organizationMembership.count({ where: { organizationId: ctx.organization.id, status: { not: "DISABLED" } } }),
      // The firm's own people (members without a client). PAN/Aadhaar are not shown here.
      prisma.constitutionMember.findMany({
        where: { organizationId: ctx.organization.id, clientId: null },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: { id: true, fullName: true, role: true, mobile: true, email: true },
      }),
    ]);
    const s = (v: string | null) => v ?? "";
    return (
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0 space-y-6">
        <Card title="Business registration">
          <OrganizationForm
            action={saveOrganizationAction}
            usedLicences={users}
            d={{
              tradeName: org.tradeName, legalName: s(org.legalName), address: s(org.address), pan: s(org.pan), gstin: s(org.gstin), tan: s(org.tan),
              contactPersonName: s(org.contactPersonName), contactMobile: s(org.contactMobile), contactEmail: s(org.contactEmail), contactPhone: s(org.contactPhone),
              accessMode: org.accessMode, licensedUserLimit: String(org.licensedUserLimit),
              declaredEmployeeCount: org.declaredEmployeeCount?.toString() ?? "", declaredClientCount: org.declaredClientCount?.toString() ?? "",
              defaultProbationDays: String(org.defaultProbationDays),
            }}
          />
        </Card>
        <section id="letterhead" className="scroll-mt-24">
          <Card title="Letterhead (salary slips)">
            <p className="mb-3 text-sm text-muted">Printed at the top of every salary slip: the firm&apos;s logo, name, tagline, office address, office phone and website.</p>
            <LetterheadForm
              action={saveLetterheadAction}
              d={{
                tradeName: org.tradeName, letterheadName: s(org.letterheadName), letterheadTagline: s(org.letterheadTagline), letterheadAddress: s(org.letterheadAddress),
                letterheadPhone: s(org.letterheadPhone), letterheadWebsite: s(org.letterheadWebsite), letterheadLogo: s(org.letterheadLogo),
              }}
            />
          </Card>
        </section>
        </div>
        <div className="space-y-6">
          <Card title="Registration status">
            <DetailList items={[
              ["Constitution", org.constitution?.name],
              ["GSTIN verification", org.gstVerificationStatus === "VERIFIED" ? `Verified ${formatDateTime(org.gstVerifiedAt)}` : "Not verified (GST portal integration pending)"],
              ["Profile picture", org.profilePictureFileId ? <span key="p" className="inline-flex items-center gap-2"><a href={`/api/files/${org.profilePictureFileId}`} className="text-brand-700 hover:underline" target="_blank" rel="noopener noreferrer">View</a>{canDeleteFiles(ctx) && <DeleteFileButton fileId={org.profilePictureFileId} what="picture" />}</span> : null],
            ]} />
          </Card>
          <Card title={`${org.constitution?.name ?? "Constitution"}: associated people`}>
            {people.length === 0 ? <p className="text-sm text-muted">None recorded.</p> : (
              <ul className="space-y-2 text-sm">
                {people.map((m) => (
                  <li key={m.id}>
                    <span className="font-medium">{m.fullName}</span> <span className="text-muted">· {humanize(m.role)}</span>
                    {(m.mobile || m.email) && <span className="block text-xs text-muted">{[m.mobile, m.email].filter(Boolean).join(" · ")}</span>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Certificate (one per organization)">
            {cert && (
              <p className="mb-3 text-sm">
                Current: <a href={`/api/files/${cert.file.id}`} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-700 hover:underline">{cert.certificateName ?? cert.file.originalFileName}</a>
                {canDeleteFiles(ctx) && <DeleteFileButton fileId={cert.file.id} what="certificate" className="ml-1" />}
                {cert.expiresOn && <span className="text-muted"> · expires {formatDate(cert.expiresOn)}</span>}
              </p>
            )}
            <CertificateForm
              action={saveCertificateAction}
              d={{ certificateName: s(cert?.certificateName ?? null), certificateNumber: s(cert?.certificateNumber ?? null), issuedOn: cert?.issuedOn ? toIsoDate(cert.issuedOn) : "", expiresOn: cert?.expiresOn ? toIsoDate(cert.expiresOn) : "" }}
              replacing={!!cert}
            />
          </Card>
          <Card title="Leave policy documents">
            <ul className="mb-3 space-y-1 text-sm">
              {docs.map((d) => <li key={d.id}><a href={`/api/files/${d.file.id}`} target="_blank" rel="noopener noreferrer" className="text-brand-700 hover:underline">{d.title ?? d.file.originalFileName}</a>{d.effectiveFrom && <span className="text-muted"> · from {formatDate(d.effectiveFrom)}</span>}{canDeleteFiles(ctx) && <DeleteFileButton fileId={d.file.id} className="ml-1" />}</li>)}
              {docs.length === 0 && <li className="text-muted">None uploaded.</li>}
            </ul>
            <LeavePolicyDocForm action={uploadLeavePolicyAction} />
          </Card>
        </div>
      </div>
    );
  }

  /** Office location(s) for the attendance geofence (client feedback, 8 Dec 2026). */
  async function LocationsTab() {
    const [{ row }, places, counts, missing] = await Promise.all([
      getPolicy(ctx.organization.id), listPlaces(ctx, null), placeCounts(ctx.organization.id),
      prisma.client.findMany({ where: { organizationId: ctx.organization.id, status: "ACTIVE", geoPlaces: { none: {} } }, orderBy: { tradeName: "asc" }, take: 60, select: { id: true, tradeName: true } }),
    ]);
    const mode = row.geofenceMode === "FLAG" ? "allowed but flagged in Exception reports" : row.geofenceMode === "OFF" ? "not checked (switched off)" : "not allowed";
    return (
      <div className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <Card title={`${row.officeName || "Office"} location(s)`}>
          <p className="mb-3 text-sm text-muted">Marking in or out at the office is allowed within {row.geofenceRadiusM} m of one of these. Outside the range attendance is <strong className="text-ink">{mode}</strong> (change it in <Link href="/app/settings?tab=policy" className="font-medium text-brand-700 hover:underline">Leave &amp; timing policy</Link>).</p>
          <GeoPlaces places={places} defaultRadiusM={row.geofenceRadiusM} canEdit saveAction={savePlaceAction.bind(null, null)} removeAction={removePlaceAction} noun="the office" />
        </Card>
        <Card title="How it works">
          <ul className="list-disc space-y-1.5 pl-4 text-sm text-muted">
            <li>Mark in / out at the office: checked against the office location(s) above.</li>
            <li>At a client (client office or visit): checked against that client&apos;s locations, set on the client&apos;s page (<strong className="text-ink">{counts.clients}</strong> client{counts.clients === 1 ? " has" : "s have"} one now).</li>
            <li>Client check-in / check-out (multi-client visits): check-out must be at the same client as the check-in.</li>
            <li>{row.geofenceUnknown === "BLOCK" ? "A place without a location is not allowed (the person asks the administrator to allow it once)." : "A place without a location is not checked."} Every mark keeps its map location, shown in attendance and the Excel export.</li>
            <li>Someone refused can ask to be allowed once: decide under <Link href="/app/attendance?tab=location" className="font-medium text-brand-700 hover:underline">Attendance → Location permissions</Link>.</li>
          </ul>
        </Card>
        <Card title={`Active clients without a location (${missing.length}${missing.length === 60 ? "+" : ""})`} className="xl:col-start-1">
          {missing.length === 0 ? <p className="text-sm text-muted">Every active client has a location.</p> : (
            <>
              <p className="mb-3 text-sm text-muted">Open a client and use <strong className="text-ink">Locations for attendance</strong> to add its site(s).</p>
              <ul className="flex flex-wrap gap-2 text-sm">
                {missing.map((c) => <li key={c.id}><Link href={`/app/clients/${c.id}#locations`} className="inline-block rounded-md border border-line px-2 py-1 hover:bg-subtle">{c.tradeName}</Link></li>)}
              </ul>
            </>
          )}
        </Card>
      </div>
    );
  }

  async function PolicyTab() {
    const { row } = await getPolicy(ctx.organization.id);
    const year = new Date().getUTCFullYear();
    const holidays = await prisma.holiday.findMany({ where: { organizationId: ctx.organization.id, holidayDate: { gte: new Date(Date.UTC(year - 1, 0, 1)) } }, orderBy: { holidayDate: "asc" } });
    const upcoming = holidays.filter((h) => h.holidayDate >= new Date(Date.UTC(year, 0, 1)));
    return (
      <div className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <div className="space-y-4">
          <Notice tone="info">
            These values follow the firm&apos;s <strong>Leave, Timing and Office Decorum Rules and Regulations</strong>. They drive attendance, the morning plan and EOD report, fines and payroll.
            Everyone sees them on the <Link href="/app/rules" className="font-medium underline">Office rules</Link> page; after a change they are asked to accept the rules again.
          </Notice>
          <Card>
            <PolicyForm
              action={savePolicyAction}
              d={Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "boolean" ? (v ? "on" : "") : v === null ? "" : String(v)]))}
            />
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Office holidays">
            <p className="mb-3 text-xs text-muted">Sundays are always off. Holidays are not working days: nobody is marked absent, and a holiday inside a continuous leave counts as leave (rule 10).</p>
            <ul className="mb-4 divide-y divide-line text-sm">
              {upcoming.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-2 py-2">
                  <span><span className="font-medium">{formatDate(h.holidayDate)}</span> · {h.name}</span>
                  <ActionButton variant="ghost" action={removeHolidayAction.bind(null, h.id)} confirm={`Remove ${h.name}?`}>Remove</ActionButton>
                </li>
              ))}
              {upcoming.length === 0 && <li className="py-2 text-muted">No holidays added for {year} yet.</li>}
            </ul>
            <details className="mb-4 rounded-lg border border-line p-3" open={upcoming.length === 0}>
              <summary className="cursor-pointer text-sm font-medium">Upload the holiday list</summary>
              <div className="mt-3"><HolidayUploadForm action={uploadHolidaysAction} today={isoDateInTz(new Date(), ctx.organization.timezone)} /></div>
            </details>
            <p className="mb-2 text-xs font-medium text-muted">Or add one holiday</p>
            <HolidayForm action={addHolidayAction} />
          </Card>
          <RulesAcceptance updatedAt={row.updatedAt} />
        </div>
      </div>
    );
  }

  async function RulesAcceptance({ updatedAt }: { updatedAt: Date }) {
    const staff = await prisma.employee.findMany({
      where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" }, membership: { status: "ACTIVE", role: { notIn: ["OWNER", "CLIENT"] } } },
      orderBy: { firstName: "asc" },
      select: { id: true, firstName: true, lastName: true, rulesAcknowledgedAt: true },
    });
    const pending = staff.filter((e) => !e.rulesAcknowledgedAt || e.rulesAcknowledgedAt < updatedAt);
    return (
      <Card title={`Rules accepted: ${staff.length - pending.length} of ${staff.length}`}>
        {pending.length === 0 ? <p className="text-sm text-muted">Everyone has accepted the current rules.</p> : (
          <>
            <p className="mb-2 text-xs text-muted">Not yet accepted the current version (they see a reminder until they do):</p>
            <p className="text-sm">{pending.map((e) => `${e.firstName} ${e.lastName ?? ""}`.trim()).join(", ")}</p>
          </>
        )}
      </Card>
    );
  }

  async function ListsTab() {
    const [designations, workTypes, org] = await Promise.all([
      prisma.designation.findMany({ where: { organizationId: ctx.organization.id }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], include: { _count: { select: { employees: true } } } }),
      prisma.workType.findMany({ where: { organizationId: ctx.organization.id }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], include: { _count: { select: { timesheetEntries: true } } } }),
      prisma.organization.findUniqueOrThrow({ where: { id: ctx.organization.id }, select: { pendingDaysBasis: true, timezone: true, approvalGraceDays: true, timesheetPenaltyRupees: true } }),
    ]);
    const list = (kind: "designation" | "work_type", rows: { id: string; name: string; isActive: boolean; used: number; extra?: string | null }[]) => (
      <ul className="mb-4 divide-y divide-line text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2 py-2">
            <span className={r.isActive ? "" : "text-muted line-through"}>{r.name}{r.extra && <span className="text-xs text-muted"> · {humanize(r.extra)}</span>}<span className="block text-xs text-muted">Used by {r.used} record(s)</span></span>
            <ActionButton action={toggleListItemAction.bind(null, kind, r.id)} confirm={r.isActive ? `Stop offering "${r.name}" in new forms? Existing records keep it.` : undefined}>{r.isActive ? "Deactivate" : "Reactivate"}</ActionButton>
          </li>
        ))}
        {rows.length === 0 && <li className="py-2 text-muted">None yet.</li>}
      </ul>
    );
    return (
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Designations">
          {list("designation", designations.map((d) => ({ id: d.id, name: d.name, isActive: d.isActive, used: d._count.employees, extra: d.seniorityLevel })))}
          <ListItemForm action={addListItemAction.bind(null, "designation")} withSeniority />
        </Card>
        <Card title="Types of work (timesheet)">
          {list("work_type", workTypes.map((w) => ({ id: w.id, name: w.name, isActive: w.isActive, used: w._count.timesheetEntries })))}
          <ListItemForm action={addListItemAction.bind(null, "work_type")} />
        </Card>
        <div className="space-y-6">
          <Card title="Workflow preferences"><PreferencesForm action={savePreferencesAction} basis={org.pendingDaysBasis} graceDays={String(org.approvalGraceDays)}  penalty={String(org.timesheetPenaltyRupees)} /></Card>
          <Card title="Time zone">
            <p className="text-sm">{org.timezone}</p>
            <p className="mt-1 text-xs text-muted">All dates, attendance cut-offs and reports use this zone. It is fixed for the firm (India Standard Time) and not editable here.</p>
          </Card>
          <Notice tone="info">Departments and the service catalog are managed on <Link href="/app/services" className="font-medium underline">Services &amp; departments</Link>.</Notice>
        </div>
      </div>
    );
  }

  async function RolesTab() {
    const counts = await prisma.organizationMembership.groupBy({
      by: ["role"],
      where: { organizationId: ctx.organization.id, status: "ACTIVE" },
      _count: true,
    });
    const roles = Object.keys(ROLE_LABELS) as Role[];
    return (
      <div className="space-y-4">
        <Notice tone="info">
          This matrix is generated from the rules the server enforces on every page and action. Roles are assigned per person on the Employees page
          (staff) or created by registration (clients). Designation never grants permissions. The owner&apos;s role cannot be changed or removed.
        </Notice>
        <div className="flex flex-wrap gap-2 text-sm">
          {roles.map((r) => (
            <span key={r} className="rounded-md border border-line bg-surface px-2.5 py-1">
              {ROLE_LABELS[r]}: <strong>{counts.find((c) => c.role === r)?._count ?? 0}</strong> active
            </span>
          ))}
        </div>
        <Table minWidth={760}>
          <thead>
            <tr>
              <Th>Permission</Th>
              {roles.map((r) => <Th key={r} className="text-center">{ROLE_LABELS[r]}</Th>)}
            </tr>
          </thead>
          <tbody>
            {(Object.keys(CAPABILITIES) as Capability[]).map((cap) => (
              <tr key={cap}>
                <Td className="font-mono text-xs">{cap}</Td>
                {roles.map((r) => (
                  <Td key={r} className="text-center">
                    {can(r, cap) ? <span aria-label="Allowed" className="text-ok">✓</span> : <span aria-label="Not allowed" className="text-line">—</span>}
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    );
  }

  async function AuditTab() {
    const page = Math.max(1, Number(sp.page) || 1);
    const [rows, total] = await Promise.all([
      prisma.auditLog.findMany({ where: { organizationId: ctx.organization.id }, orderBy: { createdAt: "desc" }, skip: (page - 1) * 15, take: 15, include: { actor: { select: { name: true } } } }),
      prisma.auditLog.count({ where: { organizationId: ctx.organization.id } }),
    ]);
    return (
      <>
        <Pagination top page={page} pageSize={15} total={total} hrefFor={(p) => `/app/settings?tab=audit&page=${p}`} />
        <Table minWidth={720} paginate={false}>
          <thead><tr><Th>When</Th><Th>Who</Th><Th>Action</Th><Th>Record</Th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <Td className="whitespace-nowrap text-xs">{formatDateTime(r.createdAt)}</Td>
                <Td>{r.actor?.name ?? "System"}</Td>
                <Td>{r.action.replace(/[._]/g, " ")}</Td>
                <Td className="font-mono text-xs text-muted">{r.entityType}{r.entityId ? ` · ${r.entityId.slice(0, 8)}` : ""}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <Pagination page={page} pageSize={15} total={total} hrefFor={(p) => `/app/settings?tab=audit&page=${p}`} />
      </>
    );
  }
}
