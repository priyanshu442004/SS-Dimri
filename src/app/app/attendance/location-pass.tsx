import Link from "next/link";
import { prisma } from "@/lib/db";
import type { AppContext } from "@/lib/session";
import { Badge, Card, Notice } from "@/components/ui";
import { ActionForm, SelectField, SubmitButton, TextArea, TextField } from "@/components/form";
import { SearchSelect } from "@/components/pickers";
import { formatDate, formatDateTime } from "@/lib/dates";
import { distanceText, mapLink } from "@/lib/domain/geofence";
import { myPassesToday, passesForAdmin, PASS_KINDS, type PassKind } from "@/lib/services/geofence";
import { askPassAction, decidePassAction, grantPassAction } from "./actions";

// Location permission (client feedback 8 Dec 2026): a mark refused for being away from the place can be
// allowed once by an administrator, for that kind of mark on that day only.

const kindText = (k: string) => PASS_KINDS[k as PassKind] ?? k;
const STATUS: Record<string, { label: string; tone: "warn" | "info" | "ok" | "danger" | "neutral" }> = {
  BLOCKED: { label: "Refused, not asked", tone: "neutral" },
  PENDING: { label: "Waiting for admin", tone: "warn" },
  APPROVED: { label: "Allowed once (not used yet)", tone: "ok" },
  USED: { label: "Allowed once, used", tone: "info" },
  REJECTED: { label: "Not allowed", tone: "danger" },
  CANCELLED: { label: "Cancelled", tone: "neutral" },
};

const where = (p: { placeName: string | null; distanceM: number | null; latitude: unknown; longitude: unknown }) => {
  const lat = p.latitude == null ? null : Number(String(p.latitude));
  const lng = p.longitude == null ? null : Number(String(p.longitude));
  return (
    <>
      {p.distanceM != null ? `${distanceText(p.distanceM)} from ${p.placeName ?? "the place"}` : p.placeName ?? "—"}
      {lat != null && lng != null && <> · <a href={mapLink(lat, lng)} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">where they were</a></>}
    </>
  );
};

/** On the person's own Attendance tab: today's refused marks, with "Ask admin to allow once". */
export async function MyLocationPasses({ ctx }: { ctx: AppContext }) {
  const rows = await myPassesToday(ctx);
  if (!rows.length) return null;
  return (
    <Card title="Location permission (today)">
      <ul className="space-y-4">
        {rows.map((p) => (
          <li key={p.id} className="border-b border-line pb-4 last:border-0 last:pb-0" data-pass={p.status}>
            <div className="mb-1 flex flex-wrap items-center gap-2 text-sm">
              <strong>{kindText(p.kind)}</strong>
              <Badge tone={STATUS[p.status]?.tone ?? "neutral"}>{STATUS[p.status]?.label ?? p.status}</Badge>
            </div>
            <p className="mb-2 text-xs text-muted">Refused: {p.blockedReason ?? "away from the place"}{p.attempts > 1 ? ` · tried ${p.attempts} times` : ""}</p>
            {p.status === "BLOCKED" && (
              <ActionForm action={askPassAction.bind(null, p.id)}>
                <TextArea label="Why do you need to mark here? (sent to the administrator)" name="reason" rows={2} required placeholder="e.g. Sent to the client's other branch at Rohini today" />
                <SubmitButton size="sm">Ask admin to allow once</SubmitButton>
              </ActionForm>
            )}
            {p.status === "PENDING" && <Notice tone="info">Asked at {p.requestedAt ? formatDateTime(p.requestedAt, ctx.organization.timezone) : "—"}: “{p.reason}”. You will get a notification when the administrator decides.</Notice>}
            {p.status === "APPROVED" && <Notice tone="ok">Allowed once by the administrator{p.decisionNote ? ` (${p.decisionNote})` : ""}. {kindText(p.kind)} again now — it works one time, today only.</Notice>}
            {p.status === "REJECTED" && <Notice tone="danger">Not allowed{p.decisionNote ? `: ${p.decisionNote}` : ""}. Mark from the place, or speak to the administrator.</Notice>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Administrators' tab: requests to allow a mark away from the place, allow in advance, and the last 14 days. */
export async function LocationPassesTab({ ctx }: { ctx: AppContext }) {
  const rows = await passesForAdmin(ctx);
  const tz = ctx.organization.timezone;
  const open = rows.filter((r) => r.status === "PENDING" || r.status === "BLOCKED");
  const done = rows.filter((r) => r.status !== "PENDING" && r.status !== "BLOCKED");
  const people = await prisma.employee.findMany({ where: { organizationId: ctx.organization.id, employmentStatus: { not: "EXITED" } }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }], select: { id: true, firstName: true, lastName: true, permanentEmployeeCode: true, temporaryEmployeeCode: true } });
  const decide = (id: string) => (
    <ActionForm action={decidePassAction.bind(null, id)}>
      <TextField label="Note to the person (optional)" name="note" placeholder="e.g. OK for today, client's new site" />
      <div className="flex flex-wrap gap-2">
        <SubmitButton size="sm" name="decision" value="APPROVE">Allow once</SubmitButton>
        <SubmitButton size="sm" variant="secondary" name="decision" value="REJECT">Don&apos;t allow</SubmitButton>
      </div>
    </ActionForm>
  );
  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
      <div className="space-y-6">
        <Card title={`Waiting for a decision (${open.filter((r) => r.status === "PENDING").length})`}>
          <p className="mb-4 text-sm text-muted">When someone is too far from the office or the client&apos;s location (Settings → Attendance locations, or the client&apos;s page), their mark is refused. They can ask here; <strong>Allow once</strong> lets exactly one such mark through, today only. Refused marks nobody has asked about yet are listed too.</p>
          {open.length === 0 ? <p className="text-sm text-muted">Nothing waiting.</p> : (
            <ul className="space-y-5">
              {open.map((r) => (
                <li key={r.id} className="border-b border-line pb-5 last:border-0 last:pb-0" data-pass-row={r.employee}>
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-sm">
                    <strong>{r.employee}</strong> · {kindText(r.kind)} · {formatDate(r.passDate)}
                    <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                  </div>
                  <p className="text-xs text-muted">Refused: {r.distanceM != null ? where(r) : <>{r.blockedReason ?? "—"}{r.latitude != null && r.longitude != null && <> · <a href={mapLink(r.latitude, r.longitude)} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">where they were</a></>}</>}{r.attempts > 1 ? ` · tried ${r.attempts} times` : ""}</p>
                  {r.reason && <p className="mt-1 text-sm">Reason: “{r.reason}”</p>}
                  <div className="mt-3">{decide(r.id)}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Last 14 days" padded={false}>
          {done.length === 0 ? <p className="p-4 text-sm text-muted">No decisions yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-subtle text-left text-xs text-muted">
                  <tr><th className="px-3 py-2">Day</th><th className="px-3 py-2">Person</th><th className="px-3 py-2">Mark</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Where</th><th className="px-3 py-2">Decided by</th></tr>
                </thead>
                <tbody>
                  {done.map((r) => (
                    <tr key={r.id} className="border-t border-line">
                      <td className="px-3 py-2 whitespace-nowrap">{formatDate(r.passDate)}</td>
                      <td className="px-3 py-2">{r.employee}</td>
                      <td className="px-3 py-2">{kindText(r.kind)}</td>
                      <td className="px-3 py-2"><Badge tone={STATUS[r.status]?.tone ?? "neutral"}>{STATUS[r.status]?.label ?? r.status}</Badge>{r.usedAt && <span className="block text-xs text-muted">used {formatDateTime(r.usedAt, tz)}</span>}</td>
                      <td className="px-3 py-2 text-xs">{r.blockedReason || r.distanceM != null ? where(r) : "Allowed in advance"}</td>
                      <td className="px-3 py-2 text-xs">{r.decidedBy ?? "—"}{r.decisionNote ? ` · ${r.decisionNote}` : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
      <Card title="Allow a mark in advance" className="h-fit">
        <p className="mb-3 text-sm text-muted">For someone working away from the set place today (e.g. a new client site). It works for one mark of that kind, today only.</p>
        <ActionForm action={grantPassAction} resetOnSuccess>
          <SearchSelect label="Person" name="employeeId" required options={people.map((p) => ({ value: p.id, label: `${p.firstName} ${p.lastName ?? ""}`.trim() + ` (${p.permanentEmployeeCode ?? p.temporaryEmployeeCode})` }))} />
          <SelectField label="Which mark" name="kind" required placeholder={null} defaultValue="MARK_IN" options={Object.entries(PASS_KINDS).map(([value, label]) => ({ value, label }))} />
          <TextField label="Note (optional)" name="note" />
          <SubmitButton>Allow once today</SubmitButton>
        </ActionForm>
        <p className="mt-3 text-xs text-muted">Locations: <Link href="/app/settings?tab=locations" className="font-medium text-brand-700 hover:underline">office</Link> · each client&apos;s page for its sites.</p>
      </Card>
    </div>
  );
}

/** Open requests (count badge on the tab). */
export const pendingPassCount = (ctx: AppContext) => prisma.geofencePass.count({ where: { organizationId: ctx.organization.id, status: "PENDING" } });
