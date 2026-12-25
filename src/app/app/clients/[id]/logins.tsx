import Link from "next/link";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, EmptyState, Notice, Table, Td, Th } from "@/components/ui";
import { formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { ENTRY_STATUSES, fyOf, LOGIN_STATUS, PORTAL_KEYS, PORTAL_LABELS, type Tone } from "@/lib/domain/tracker-registers";
import { can } from "@/lib/permissions";
import { clientCalendar, mayKeepHolidays } from "@/lib/services/client-calendar";
import { loginInfo, mayRevealFor } from "@/lib/services/portal-logins";
import { gstYear } from "@/lib/services/tracker-registers";
import type { AppContext } from "@/lib/session";
import { savePortalLoginAction } from "../../trackers/actions";
import { LoginCell } from "../../trackers/register-cells";
import { addClientHolidayAction, removeClientHolidayAction, removeWeeklyTimingAction, saveTaxProfileAction, saveWeeklyTimingAction } from "../calendar-actions";
import { ClientHolidayListForm, PortalLoginForm, TaxProfileForm, WeeklyTimingForm } from "./logins-forms";

type C = { id: string; tradeName: string; einvoiceApplicable: boolean | null; einvoiceFrom: Date | null; lutWitnesses: unknown };

/** Client profile → Portal logins & timings (S.No. 214, 215, 224, 229, 234). */
export async function LoginsTab({ ctx, c }: { ctx: AppContext; c: C }) {
  const [logins, reveal, cal, keepHolidays] = await Promise.all([loginInfo([c.id]), mayRevealFor(ctx, [c.id]), clientCalendar(ctx, c.id), mayKeepHolidays(ctx, c.id)]);
  const edit = can(ctx, "clients.edit") && !ctx.viewOnly, mine = reveal.has(c.id);
  const today = todayDateOnly(ctx.organization.timezone), iso = toIsoDate(today), min = `${iso.slice(0, 8)}01`;
  const info = logins.get(c.id) ?? {};
  const witnesses = (Array.isArray(c.lutWitnesses) ? c.lutWitnesses : []) as { name?: string; address?: string }[];
  const current = cal.timings.find((t) => t.state === "current") ?? null;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <Card title="Portal logins" className="lg:col-span-2">
        <p className="mb-3 text-sm text-muted">The one copy every tracker shows. Passwords are stored encrypted and stay hidden; {mine ? "each time you show or copy one it is logged." : "only the team allocated to this client can show them."}</p>
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {PORTAL_KEYS.map((p) => {
            const l = info[p];
            return (
              <li key={p} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-line p-3 md:has-[form]:col-span-2">
                <div className="min-w-0">
                  <div className="mb-1 flex flex-wrap items-center gap-1.5 text-sm font-medium">{PORTAL_LABELS[p]}{l?.status === "OK" && <Badge tone="ok">{LOGIN_STATUS.OK.label}</Badge>}</div>
                  <div className="text-xs"><LoginCell clientId={c.id} client={c.tradeName} portal={p} label={PORTAL_LABELS[p]} loginId={l?.loginId ?? null} hasPassword={!!l?.hasPassword} status={l?.status ?? null} reveal={mine} /></div>
                  <div className="mt-1 text-xs text-muted">{l?.checkedOn ? `Checked ${formatDate(l.checkedOn)}` : "Not checked yet"}</div>
                </div>
                {(edit || mine) && <PortalLoginForm key={`${l?.loginId}|${l?.status}|${l?.hasPassword}`} action={savePortalLoginAction.bind(null, c.id, p)} label={PORTAL_LABELS[p]} loginId={l?.loginId ?? null} hasPassword={!!l?.hasPassword} status={l?.status ?? null} checkedOn={l?.checkedOn ? toIsoDate(l.checkedOn) : null} today={iso} edit={edit} />}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card title="Weekly timing of the client's office">
        <p className="mb-3 text-sm text-muted">For staff placed full time at this client: late arrival, early leaving, hours, overtime and weekly off follow this table.</p>
        {!cal.dedicated && <div className="mb-3"><Notice>Nobody is allocated here as a dedicated resource, so the timing has no effect until someone is.</Notice></div>}
        {current && <div className="mb-3 rounded-lg border border-ok/40 bg-ok-bg px-3 py-2 text-sm"><b>In force since {formatDate(current.from)}:</b> {current.text}</div>}
        {edit ? <WeeklyTimingForm key={cal.timings[0]?.id ?? "new"} action={saveWeeklyTimingAction.bind(null, c.id)} days={(cal.timings[0] ?? current)?.days ?? null} today={iso} min={min} /> : !current && <p className="text-sm text-muted">Not set: the office timing applies. An administrator or manager can enter it.</p>}
        {cal.timings.length > 0 && (
          <div className="mt-4 border-t border-line pt-3">
            <h3 className="mb-2 text-sm font-medium">Changes</h3>
            <ul className="space-y-2 text-sm">
              {cal.timings.map((t) => (
                <li key={t.id} className="flex flex-wrap items-start justify-between gap-2">
                  <span className="min-w-0"><b>From {formatDate(t.from)}</b> {t.state === "future" && <Badge tone="info">Planned</Badge>} {t.state === "current" && <Badge tone="ok">In force</Badge>}<br /><span className="text-xs text-muted">{t.text}{t.by ? ` · entered by ${t.by}` : ""}</span></span>
                  {edit && t.state === "future" && <ActionButton variant="ghost" confirm="Remove this planned change?" action={removeWeeklyTimingAction.bind(null, c.id, t.id)}>Remove</ActionButton>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <div className="space-y-6">
        <Card title="Client holiday list">
          <p className="mb-3 text-sm text-muted">On these dates everyone placed at this client is on a paid client holiday: no leave, no late mark, no absent mark.</p>
          {keepHolidays && <ClientHolidayListForm action={addClientHolidayAction.bind(null, c.id)} min={min} />}
          {cal.holidays.length === 0 ? <p className="mt-3 text-sm text-muted">No client holidays added.</p> : (
            <ul className="mt-4 divide-y divide-line border-t border-line text-sm">
              {cal.holidays.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-2 py-2">
                  <span><b>{formatDate(h.date)}</b> · {h.name}{h.by && <span className="text-xs text-muted"> · added by {h.by}</span>}</span>
                  {keepHolidays && toIsoDate(h.date) >= min && <ActionButton variant="ghost" confirm={`Remove ${formatDate(h.date)} from the list?`} action={removeClientHolidayAction.bind(null, c.id, h.id)}>Remove</ActionButton>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="E-invoice and LUT details">
          {edit ? <TaxProfileForm action={saveTaxProfileAction.bind(null, c.id)} einvoice={c.einvoiceApplicable} einvoiceFrom={c.einvoiceFrom ? toIsoDate(c.einvoiceFrom) : null} witnesses={witnesses} /> : (
            <ul className="space-y-1 text-sm">
              <li>E-invoice applicable: <b>{c.einvoiceApplicable === null ? "Not set" : c.einvoiceApplicable ? `Yes, from ${formatDate(c.einvoiceFrom)}` : "No"}</b></li>
              <li>LUT witnesses: <b>{witnesses.map((w) => w.name).filter(Boolean).join(", ") || "Not entered"}</b></li>
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

const CELL: Record<Tone, string> = { ok: "bg-ok-bg text-ok border-ok/40", info: "bg-info-bg text-info border-info/40", warn: "bg-warn-bg text-warn border-warn/40", danger: "bg-danger-bg text-danger border-danger/40", neutral: "bg-subtle text-ink border-line" };
const MONTHS = ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"];

/** GST returns of the year, one line per return from April to March (S.No. 212, client page). */
export async function GstYearCard({ ctx, clientId, year, base }: { ctx: AppContext; clientId: string; year?: string }  & { base: string }) {
  const now = fyOf(todayDateOnly(ctx.organization.timezone)), asked = Number(year), fy = Number.isInteger(asked) && asked >= now - 3 && asked <= now ? asked : now;
  const g = await gstYear(ctx, clientId, fy);
  if (!g.rows.length && fy === now && !year) return null;
  const link = (y: number, text: string) => <Link href={`${base}?gstYear=${y}#gst-year`} scroll={false} className="text-sm font-medium text-brand-700 hover:underline">{text}</Link>;
  return (
    <Card title={`GST returns of the year: ${g.fy}`} actions={<span className="flex gap-3">{fy > now - 3 && link(fy - 1, "← Earlier")}{fy < now && link(fy + 1, "Later →")}</span>}>
      <div id="gst-year">
        {g.rows.length === 0 ? <EmptyState kind="calendar" title="No GST returns in this year">Nothing was tracked in the ERP for this year.</EmptyState> : (
          <Table minWidth={980}>
            <thead><tr><Th>Return</Th>{MONTHS.map((m) => <Th key={m} className="text-center">{m}</Th>)}</tr></thead>
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.name}>
                  <Td className="whitespace-nowrap font-medium">{r.name}</Td>
                  {r.cells.map((x, i) => (
                    <Td key={i} className="px-1 text-center text-[11px]">
                      {x ? <Link href={`/app/trackers/row?e=${x.id}`} title={`${r.name} ${x.label}: ${ENTRY_STATUSES[x.status].label}`} className={`block rounded border px-1 py-1 leading-tight hover:underline ${CELL[ENTRY_STATUSES[x.status].tone]}`}>{ENTRY_STATUSES[x.status].label}</Link> : <span className="text-muted">–</span>}
                    </Td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    </Card>
  );
}
