import Link from "next/link";
import { billHref, billsHref } from "@/lib/domain/utility-bills";
import { Receipt } from "lucide-react";
import { formatDate } from "@/lib/dates";
import type { AppContext } from "@/lib/session";
import { myBillsToday } from "@/lib/services/utility-bills";
import { Badge, Card, Table, Td, Th } from "@/components/ui";

const inr = (n: number | null) => (n === null ? "—" : `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);

/**
 * Bills to pay / check today (client, 3 Dec 2026): every bill the person is Maker or Checker of whose
 * internal due date has come, and every overdue one (also to the Owner), until it is marked Paid — and
 * payments waiting for them to verify. Shown in the Morning Plan and on the dashboard; nothing when empty.
 */
export async function BillsToday({ ctx, compact = false }: { ctx: AppContext; compact?: boolean }) {
  const { toPay, toVerify } = await myBillsToday(ctx);
  if (!toPay.length && !toVerify.length) return null;
  const overdue = toPay.filter((b) => b.state === "OVERDUE").length;
  return (
    <Card title={`Utility bills to pay / check today (${toPay.length + toVerify.length})${overdue ? ` · ${overdue} overdue` : ""}`} icon={<Receipt />} padded={false}
      actions={<Link href={billsHref()} className="text-xs font-medium text-brand-700 hover:underline">All my bills</Link>}>
      {!compact && <p className="border-b border-line px-4 py-2 text-xs text-muted">These come in by themselves every morning until the bill is marked Paid (and the Checker verifies it). Bills you pay are also on your To-do list, where you can mark them paid; or open a bill to mark it paid with the date, amount and reference.</p>}
      <Table minWidth={compact ? 520 : 720}>
        <thead><tr><Th>Bill</Th><Th>Last due date</Th><Th>Amount</Th><Th>You are</Th><Th /></tr></thead>
        <tbody>
          {toPay.map((b) => (
            <tr key={b.billId} className={b.state === "OVERDUE" ? "bg-danger/5" : undefined}>
              <Td><Link href={billHref(b.billId)} className="font-medium text-ink hover:underline">{b.name}</Link></Td>
              <Td className="whitespace-nowrap text-xs">
                {formatDate(b.dueDate)}{" "}
                {b.state === "OVERDUE" ? <Badge tone="danger">Overdue {b.overdueDays} day{b.overdueDays === 1 ? "" : "s"}</Badge> : b.state === "FINAL_DAY" ? <Badge tone="danger">Last day today</Badge> : <Badge tone="warn">Pay now</Badge>}
              </Td>
              <Td className="whitespace-nowrap text-xs">{inr(b.amount)}</Td>
              <Td className="text-xs">{b.roles.join(", ")}</Td>
              <Td><Link href={billHref(b.billId)} className="whitespace-nowrap text-sm font-medium text-brand-700 hover:underline">{b.roles.includes("Maker") ? "Mark paid" : "Open"}</Link></Td>
            </tr>
          ))}
          {toVerify.map((p) => (
            <tr key={p.id}>
              <Td><Link href={`${billHref(p.billId)}#payments`} className="font-medium text-ink hover:underline">{p.name}</Link></Td>
              <Td className="whitespace-nowrap text-xs">{formatDate(p.dueDate)} <Badge tone="info">Paid {formatDate(p.paidOn)}</Badge></Td>
              <Td className="whitespace-nowrap text-xs">{inr(p.amount)}<div className="text-muted">Ref {p.reference} · {p.paidBy}</div></Td>
              <Td className="text-xs">Checker</Td>
              <Td><Link href={`${billHref(p.billId)}#payments`} className="whitespace-nowrap text-sm font-medium text-brand-700 hover:underline">Verify</Link></Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}
