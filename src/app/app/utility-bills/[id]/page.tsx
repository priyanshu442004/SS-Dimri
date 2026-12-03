import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Receipt } from "lucide-react";
import { requireCapability } from "@/lib/session";
import { formatDate, formatDateTime, isoDateInTz, toIsoDate } from "@/lib/dates";
import { employeeOptions } from "@/lib/services/lookups";
import { canManageBills, getBill } from "@/lib/services/utility-bills";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, DetailList, Notice, PageHeader, Table, Td, Th } from "@/components/ui";
import { payBillAction, saveBillAction, setBillActiveAction, verifyPaymentAction } from "../actions";
import { BillForm, PayForm, VerifyForm } from "../forms";

export const metadata: Metadata = { title: "Utility bill" };
const inr = (n: unknown) => (n === null || n === undefined ? "—" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const STATE_TONE = { OVERDUE: "danger", FINAL_DAY: "danger", DUE: "warn", UPCOMING: "info", SCHEDULED: "neutral", NO_DATE: "warn" } as const;

export default async function UtilityBillPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCapability("app.use");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const bill = await getBill(ctx, id);
  if (!bill) notFound();
  const manage = canManageBills(ctx);
  const me = ctx.employee?.id;
  const myRoles = [bill.makerId === me && "Maker", bill.checkerId === me && "Checker", bill.ownerId === me && "Owner"].filter(Boolean).join(", ");
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  const people = manage ? await employeeOptions(ctx.organization.id) : [];
  const canVerify = (manage || bill.checkerId === me);

  return (
    <>
      <PageHeader icon={<Receipt />} title={bill.name}
        description={[bill.provider, bill.accountNumber && `A/c / consumer no. ${bill.accountNumber}`, bill.location].filter(Boolean).join(" · ") || "Utility bill"}
        actions={<Link href="/app/utility-bills" className="text-sm text-muted hover:text-ink">← All bills</Link>} />
      {myRoles && <p className="mb-4 text-sm text-muted">You are the <strong className="text-ink">{myRoles}</strong> of this bill.</p>}
      {!bill.isActive && <div className="mb-4"><Notice tone="info">This bill is stopped: no reminders.{manage && " Restart it below."}</Notice></div>}
      {bill.isActive && bill.state === "OVERDUE" && <div className="mb-4"><Notice tone="danger">Overdue by {bill.overdueDays} day{bill.overdueDays === 1 ? "" : "s"} — the last date was {formatDate(bill.nextDueDate)}. The Maker, Checker and Owner are reminded every day until it is marked paid.</Notice></div>}
      {bill.isActive && bill.state === "NO_DATE" && <div className="mb-4"><Notice tone="warn">No due date: enter the last due date (Edit) so that the reminders can start.</Notice></div>}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-6">
          <Card title="This cycle">
            <DetailList items={[
              ["Status", <Badge key="s" tone={bill.isActive ? STATE_TONE[bill.state] : "neutral"}>{bill.stateLabel}</Badge>],
              ["Internal due date", bill.internalDue ? `${formatDate(bill.internalDue)} (${bill.leadDays} day${bill.leadDays === 1 ? "" : "s"} before)` : "—"],
              ["Last due date", bill.nextDueDate ? formatDate(bill.nextDueDate) : "—"],
              ["Frequency", bill.frequencyLabel],
              ["Usual amount", inr(bill.usualAmount)],
              ["Maker (pays)", bill.makerName || "—"],
              ["Checker (verifies)", bill.checkerName || "—"],
              ["Owner", bill.ownerName || "—"],
              ...(bill.remark ? [["Remark", bill.remark] as [string, string]] : []),
            ]} />
          </Card>
          <section id="payments" className="scroll-mt-24">
            <Card title={`Payments (${bill.payments.length})`} padded={false}>
              {bill.payments.length === 0 ? <p className="p-4 text-sm text-muted">Not paid yet.</p> : (
                <Table minWidth={760}>
                  <thead><tr><Th>Cycle (last date)</Th><Th>Paid on</Th><Th>Amount</Th><Th>Ref / UTR</Th><Th>Paid by</Th><Th>Checker</Th></tr></thead>
                  <tbody>
                    {bill.payments.map((p) => (
                      <tr key={p.id}>
                        <Td className="whitespace-nowrap text-xs">{formatDate(p.dueDate)}</Td>
                        <Td className="whitespace-nowrap text-xs">{formatDate(p.paidOn)}{p.paidOn > p.dueDate && <> <Badge tone="danger">late</Badge></>}</Td>
                        <Td className="whitespace-nowrap">{inr(p.amount)}</Td>
                        <Td className="text-xs">{p.reference}{p.note && <div className="text-muted">{p.note}</div>}</Td>
                        <Td className="text-xs">{p.paidBy?.name ?? "—"}</Td>
                        <Td className="text-xs">
                          {p.verifiedAt ? <Badge tone="ok">Verified · {p.verifiedBy?.name ?? ""} · {formatDateTime(p.verifiedAt, ctx.organization.timezone)}</Badge> : (
                            <div className="space-y-1">
                              {p.checkerRemark && <div className="text-danger">Query: {p.checkerRemark}</div>}
                              {canVerify ? <VerifyForm verify={verifyPaymentAction.bind(null, p.id, bill.id, true)} query={verifyPaymentAction.bind(null, p.id, bill.id, false)} /> : <Badge tone="warn">Checker to verify</Badge>}
                            </div>
                          )}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          </section>
        </div>
        <div className="space-y-6">
          {bill.isActive && bill.nextDueDate && (
            <Card title={`Mark paid — cycle of ${formatDate(bill.nextDueDate)}`}>
              <PayForm action={payBillAction} billId={bill.id} today={today} amount={bill.usualAmount ? String(Number(bill.usualAmount)) : undefined} />
              <p className="mt-2 text-xs text-muted">This stops the reminders for this cycle and moves the bill to its next due date. The Checker is told to verify the payment.</p>
            </Card>
          )}
          {manage && (
            <Card title="Edit bill">
              <BillForm key={bill.updatedAt.toISOString()} edit action={saveBillAction.bind(null, bill.id)} people={people} d={{
                name: bill.name, provider: bill.provider ?? "", accountNumber: bill.accountNumber ?? "", location: bill.location ?? "", frequency: bill.frequency,
                everyNDays: bill.everyNDays ? String(bill.everyNDays) : "", lastDueDate: bill.nextDueDate ? toIsoDate(bill.nextDueDate) : "",
                internalDueDate: bill.internalDue ? toIsoDate(bill.internalDue) : "", usualAmount: bill.usualAmount ? String(Number(bill.usualAmount)) : "",
                makerId: bill.makerId ?? "", checkerId: bill.checkerId ?? "", ownerId: bill.ownerId ?? "", remark: bill.remark ?? "",
              }} />
              <div className="mt-3 border-t border-line pt-3">
                {bill.isActive
                  ? <ActionButton variant="ghost" action={setBillActiveAction.bind(null, bill.id, false)} confirm="Stop this bill? No more reminders until it is restarted.">Stop this bill</ActionButton>
                  : <ActionButton variant="secondary" action={setBillActiveAction.bind(null, bill.id, true)}>Restart this bill</ActionButton>}
              </div>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
