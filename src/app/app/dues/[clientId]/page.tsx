import Link from "next/link";
import { notFound } from "next/navigation";
import { MessageCircle, Wallet } from "lucide-react";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, EmptyState, Notice, PageHeader, Stat, Table, Td, Th } from "@/components/ui";
import { addDays, formatDate, formatDateTime, toIsoDate, todayDateOnly } from "@/lib/dates";
import { modeLabel, sumMoney } from "@/lib/domain/debtors";
import { canManageDues, debtorDetail, debtorSettings, inr, reminderPreview } from "@/lib/services/debtors";
import { employeeOptions } from "@/lib/services/lookups";
import { requireCapability } from "@/lib/session";
import { invoiceStateAction, remindAction, removePaymentAction } from "../actions";
import { AttachForm, DebtorCardForm, FollowUpForm, InvoiceForm, ReceiptForm, StatusForm } from "../forms";

const LABEL = { PAID: ["ok", "Paid"], PART_PAID: ["info", "Part paid"], UNPAID: ["warn", "Unpaid"], WRITTEN_OFF: ["neutral", "Written off"] } as const;

export default async function DebtorPage({ params, searchParams }: { params: Promise<{ clientId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("app.use");
  const { clientId } = await params;
  const { pay } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) notFound();
  const d = await debtorDetail(ctx, clientId);
  if (!d) notFound();
  const manage = canManageDues(ctx);
  const [settings, people, reminder] = await Promise.all([debtorSettings(ctx.organization.id), manage ? employeeOptions(ctx) : [], d.balance ? reminderPreview(ctx, clientId) : null]);
  const day = todayDateOnly(ctx.organization.timezone);
  const today = toIsoDate(day);
  const open = d.invoices.filter((i) => i.balance > 0);
  const edit = !ctx.viewOnly;
  const payments = d.invoices.flatMap((i) => i.payments.map((p) => ({ ...p, invoice: i.invoice ?? i.description }))).sort((a, b) => b.paidOn.getTime() - a.paidOn.getTime());
  const contact = d.client.contacts[0];

  return (
    <>
      <PageHeader icon={<Wallet />} title={d.client.tradeName} back={{ href: "/app/dues", label: "Debtors & fees" }}
        description={[contact?.name, contact?.mobile, contact?.email].filter(Boolean).join(" · ") || "No contact on record"} />
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Balance" value={inr(d.balance)} hint={`${open.length} unpaid invoice${open.length === 1 ? "" : "s"}`} tone={d.balance ? "warn" : "ok"} />
        <Stat label="Received" value={inr(sumMoney(d.invoices.map((i) => i.received)))} hint={`TDS ${inr(sumMoney(d.invoices.map((i) => i.tds)))}`} />
        <Stat label="Next follow-up" value={d.balance && d.debtor?.nextFollowUpOn ? formatDate(d.debtor.nextFollowUpOn) : "—"} tone={d.due ? "warn" : "neutral"} hint={d.balance ? `By ${d.ownerName ?? "administrators"}` : "Nothing to follow up"} />
        <Stat label="Promised by the client" value={d.balance && d.debtor?.promisedOn ? formatDate(d.debtor.promisedOn) : "—"} tone={d.missed ? "danger" : "neutral"} hint={d.missed ? "Missed: administrators told" : undefined} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <div className="min-w-0 space-y-6">
          <Card title="Invoices" padded={false}>
            {d.invoices.length === 0 ? <div className="p-4"><EmptyState kind="chart" title="No invoice recorded" /></div> : (
              <Table minWidth={780}>
                <thead><tr><Th>Invoice</Th><Th>Date</Th><Th>Amount</Th><Th>Received</Th><Th>TDS</Th><Th>Balance</Th><Th>Status</Th></tr></thead>
                <tbody>
                  {d.invoices.map((i) => (
                    <tr key={i.id}>
                      <Td><span className="font-medium">{i.invoice ?? i.description}</span>{i.invoice && <div className="text-xs text-muted">{[i.description, i.service].filter(Boolean).join(" · ")}</div>}
                        {i.fileId && <a href={`/api/files/${i.fileId}?inline=1`} target="_blank" rel="noreferrer" className="text-xs text-brand-700 hover:underline">Open invoice copy</a>}
                        {manage && edit && <AttachForm clientId={clientId} dueId={i.id} replace={!!i.fileId} />}</Td>
                      <Td>{formatDate(i.date)}<div className="text-xs text-muted">{i.balance ? `${i.days} days` : ""}{i.due ? ` due ${formatDate(i.due)}` : ""}</div></Td>
                      <Td className="tabular-nums">{inr(i.amount)}</Td><Td className="tabular-nums">{i.received ? inr(i.received) : "—"}</Td><Td className="tabular-nums">{i.tds ? inr(i.tds) : "—"}</Td>
                      <Td className="font-semibold tabular-nums">{i.balance ? inr(i.balance) : "—"}</Td>
                      <Td><Badge tone={LABEL[i.status][0]}>{LABEL[i.status][1]}</Badge>{manage && edit && i.status !== "PAID" && <div className="mt-1"><StatusForm action={invoiceStateAction.bind(null, clientId, i.id)} writtenOff={i.status === "WRITTEN_OFF"} /></div>}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          {payments.length > 0 && (
            <Card title="Payments received" padded={false}>
              <Table minWidth={720}>
                <thead><tr><Th>Date</Th><Th>Invoice</Th><Th>Amount</Th><Th>TDS</Th><Th>How</Th><Th>Received in</Th>{manage && edit && <Th />}</tr></thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id}><Td>{formatDate(p.paidOn)}</Td><Td>{p.invoice}</Td><Td className="font-semibold tabular-nums">{inr(p.amount)}</Td><Td className="tabular-nums">{p.tds ? inr(p.tds) : "—"}</Td><Td>{modeLabel(p.mode)}<div className="text-xs text-muted">{p.reference}</div></Td><Td>{p.receivedIn ?? "—"}<div className="text-xs text-muted">{p.by && `entered by ${p.by}`}</div></Td>
                      {manage && edit && <Td><ActionButton action={removePaymentAction.bind(null, p.id)} variant="ghost" confirm="Remove this payment? The balance of the invoice opens again.">Remove</ActionButton></Td>}</tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}

          <Card title="Follow-up log">
            {!d.debtor?.followUps.length ? <p className="text-sm text-muted">No follow-up yet.</p> : (
              <ol className="space-y-3">
                {d.debtor.followUps.map((f) => (
                  <li key={f.id} className="border-l-2 border-line pl-3 text-sm">
                    <p className="text-xs text-muted">{formatDate(f.followedOn)} · {modeLabel(f.mode)} · {f.actor?.name ?? "ERP"} <span title={formatDateTime(f.createdAt)} /></p>
                    {f.response && <p>{f.response}</p>}
                    {f.remark && <p className="text-muted">{f.remark}</p>}
                    {(f.promisedOn || f.nextFollowUpOn) && <p className="mt-1 text-xs">{[f.promisedOn && `Promised to pay on ${formatDate(f.promisedOn)}`, f.nextFollowUpOn && `next follow-up ${formatDate(f.nextFollowUpOn)}`].filter(Boolean).join(" · ")}</p>}
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          {edit && d.balance > 0 && <Card title="Log a follow-up"><FollowUpForm clientId={clientId} today={today} tomorrow={toIsoDate(addDays(day, 1))} /></Card>}
          {edit && manage && open.length > 0 && (
            <Card title="Payment received"><ReceiptForm clientId={clientId} accounts={settings.accounts} today={today} chosen={typeof pay === "string" ? pay : undefined}
              invoices={open.map((i) => ({ value: i.id, label: `${i.invoice ?? i.description}: ${inr(i.balance)} left` }))} /></Card>
          )}
          {reminder && (
            <Card title="Payment reminder">
              <div className="space-y-3 text-sm">
                <p className="text-muted">{reminder.email ? `Goes to ${reminder.email}` : "This client has no email address on record."}{reminder.email && `, with ${reminder.files} invoice cop${reminder.files === 1 ? "y" : "ies"}`}.{d.debtor?.lastClientReminderOn && ` Last sent ${formatDate(d.debtor.lastClientReminderOn)}.`}</p>
                <details><summary className="cursor-pointer text-brand-700">Read the message</summary><p className="mt-2 font-medium">{reminder.subject}</p><p className="mt-1 whitespace-pre-wrap text-muted">{reminder.text}</p></details>
                {!reminder.approved && <Notice tone="info">An administrator has not approved the wording yet (Debtors & fees → Reminder wording). This standard text is used.</Notice>}
                {edit && (
                  <div className="flex flex-wrap items-center gap-3">
                    {reminder.email && <ActionButton action={remindAction.bind(null, clientId)} variant="primary" confirm={`Send this payment reminder to ${d.client.tradeName} now?`}>Send reminder</ActionButton>}
                    {reminder.mobile && <a href={`https://wa.me/${reminder.mobile.replace(/\D/g, "")}?text=${encodeURIComponent(reminder.text)}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-brand-700 hover:underline"><MessageCircle className="size-4" aria-hidden /> Open in WhatsApp</a>}
                  </div>
                )}
              </div>
            </Card>
          )}
          {manage && d.invoices.length > 0 && <Card title="Who follows up"><DebtorCardForm key={`${d.debtor?.ownerEmployeeId}${d.debtor?.nextFollowUpOn}`} clientId={clientId} people={people} owner={d.debtor?.ownerEmployeeId ?? ""} next={d.debtor?.nextFollowUpOn ? toIsoDate(d.debtor.nextFollowUpOn) : ""} autoRemind={d.debtor?.autoRemind ?? true} today={today} /></Card>}
          {edit && manage && <Card title="Record an invoice"><InvoiceForm clientId={clientId} services={d.client.services.map((s) => ({ value: s.id, label: s.service.name }))} today={today} /></Card>}
          {manage && <p className="text-sm"><Link href={`/app/reports/clients/${clientId}`} className="text-brand-700 hover:underline">Open the full client report</Link></p>}
        </div>
      </div>
    </>
  );
}
