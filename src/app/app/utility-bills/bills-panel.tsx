import clsx from "clsx";
import { filterItems } from "@/lib/domain/search-match";
import { SearchBox } from "@/components/suggest-input";
import Link from "next/link";
import type { AppContext } from "@/lib/session";
import { billHref, billsHref } from "@/lib/domain/utility-bills";
import { formatDate, isoDateInTz } from "@/lib/dates";
import { employeeOptions } from "@/lib/services/lookups";
import { billCounts, billPayments, canManageBills, listBills, type BillRow } from "@/lib/services/utility-bills";
import { Badge, Card, EmptyState, Notice, Stat, Table, Td, Th } from "@/components/ui";
import { SheetImport } from "@/components/sheet-import";
import { previewBillImportAction, runBillImportAction, saveBillAction, verifyPaymentAction } from "./actions";
import { BillForm, VerifyForm } from "./forms";

const inr = (n: unknown) => (n === null || n === undefined ? "—" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const STATE_TONE = { OVERDUE: "danger", FINAL_DAY: "danger", DUE: "warn", UPCOMING: "info", SCHEDULED: "neutral", NO_DATE: "warn" } as const;
const FILTERS = { all: "All", action: "To pay now", OVERDUE: "Overdue", UPCOMING: "Coming up (7 days)", NO_DATE: "Due date needed", stopped: "Stopped" } as const;

// Utility Bill Tracker (client, 3 Dec 2026): every bill with its Maker, Checker and Owner, the cycle's
// internal and last due dates, pay / verify, the payment log, and adding bills one by one or from Excel.
// Shown inside Trackers → Utility bills since 21 Dec 2026 (client); the page checks hasBillAccess first.
export async function BillsPanel({ ctx, sp }: { ctx: AppContext; sp: Record<string, string | string[] | undefined> }) {
  const manage = canManageBills(ctx);
  const tab = sp.sub === "payments" ? "payments" : sp.sub === "add" && manage ? "add" : "bills";
  const counts = await billCounts(ctx);
  // Verify on the row itself (S.No. 202): the bill's Checker, and whoever manages the bills.
  const verifyOn = (paymentId: string, bill: { id: string; checkerId: string | null }) =>
    (manage || (!!ctx.employee && bill.checkerId === ctx.employee.id)) && <VerifyForm verify={verifyPaymentAction.bind(null, paymentId, bill.id, true)} query={verifyPaymentAction.bind(null, paymentId, bill.id, false)} />;

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">{manage
        ? "Electricity, phone, internet, cards, gas and insurance bills. From the internal due date the Maker and Checker are reminded every day and see the bill in their Morning Plan until it is marked Paid; from the last date the Owner is reminded too."
        : "The bills you are Maker, Checker or Owner of. Mark a bill Paid (date, amount, reference) to stop its reminders; the Checker then verifies it."}</p>
      <nav aria-label="Utility bills" className="flex flex-wrap items-center gap-2 text-sm">
        {([
          { key: "bills", label: "Bills", count: counts.overdue + counts.dueNow },
          { key: "payments", label: "Payment log", count: counts.unverified },
          ...(manage && !ctx.viewOnly ? [{ key: "add", label: "Add / import bills", count: 0 }] : []),
        ] as { key: "bills" | "payments" | "add"; label: string; count: number }[]).map((t) => (
          <Link key={t.key} href={billsHref({ sub: t.key })} aria-current={tab === t.key ? "page" : undefined}
            className={clsx("inline-flex min-h-10 items-center gap-2 rounded-md border px-3 py-1.5", tab === t.key ? "border-brand-700 bg-brand-50 font-medium text-brand-700" : "border-line bg-surface hover:bg-subtle")}>
            {t.label}{t.count > 0 && <span className="rounded-full bg-danger px-1.5 text-xs font-medium text-white">{t.count}</span>}
          </Link>
        ))}
      </nav>
      {tab === "bills" ? <Bills /> : tab === "payments" ? <Payments /> : <Add />}
    </div>
  );

  async function Bills() {
    const filter = typeof sp.show === "string" && sp.show in FILTERS ? (sp.show as keyof typeof FILTERS) : "all";
    const all = await listBills(ctx, { includeStopped: filter === "stopped" });
    const q = typeof sp.q === "string" ? sp.q.trim() : "";
    const rows = filterItems(all, q, (b) => [b.name, b.provider, b.accountNumber, b.location, b.makerName, b.checkerName].filter(Boolean).join(" "))
      .filter((b) => filter === "all" ? b.isActive : filter === "stopped" ? !b.isActive : filter === "action" ? b.isActive && ["DUE", "FINAL_DAY", "OVERDUE"].includes(b.state) : b.isActive && b.state === filter);
    const href = (show: string) => billsHref({ show: show === "all" ? undefined : show });
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Stat label="Overdue" value={counts.overdue} tone={counts.overdue ? "danger" : "neutral"} href={href("OVERDUE")} active={filter === "OVERDUE"} hint="Last date passed, not paid" />
          <Stat label="To pay now" value={counts.overdue + counts.dueNow} tone={counts.dueNow ? "warn" : "neutral"} href={href("action")} active={filter === "action"} hint="Internal due date reached" />
          <Stat label="Coming up" value={counts.upcoming} tone="info" href={href("UPCOMING")} active={filter === "UPCOMING"} hint="Internal due in 7 days" />
          <Stat label="Paid, to verify" value={counts.unverified} tone={counts.unverified ? "warn" : "neutral"} href={billsHref({ sub: "payments", show: "unverified" })} hint="Checker to verify" />
          <Stat label="All bills" value={counts.total} href={href("all")} active={filter === "all"} hint={counts.noDate ? `${counts.noDate} need a due date` : "Active bills"} />
        </div>
        {counts.noDate > 0 && manage && <Notice tone="warn">{counts.noDate} bill{counts.noDate === 1 ? " has" : "s have"} no due date yet (e.g. IGL every 45 days): open {counts.noDate === 1 ? "it" : "each"} and enter the last due date, or no reminder can go out. <Link className="font-medium underline" href={href("NO_DATE")}>Show them</Link></Notice>}
        <form className="flex flex-wrap items-center gap-2" role="search">
          <input type="hidden" name="tab" value="utility" />
          <input type="hidden" name="show" value={filter} />
          <SearchBox key={q} defaultValue={q} placeholder="Bill, provider, account no., person" ariaLabel="Search bills" options={all.map((b) => ({ id: b.id, label: b.name, sub: b.accountNumber ?? b.provider }))} className="w-72" />
          <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm hover:bg-subtle">Search</button>
          <span className="text-xs text-muted">Showing: {FILTERS[filter]} ({rows.length})</span>
          {manage && <Link href={href("stopped")} className="ml-auto text-xs text-muted hover:text-ink">Stopped bills</Link>}
        </form>
        {rows.length === 0 ? (
          <EmptyState kind="documents" title={all.length ? "Nothing here" : "No bills yet"}>{all.length ? "Try another filter." : manage && !ctx.viewOnly ? <>Add bills one by one or import them from Excel in <Link className="underline" href={billsHref({ sub: "add" })}>Add / import bills</Link>.</> : "No bill is given to you."}</EmptyState>
        ) : <BillTable rows={rows} verifyOn={verifyOn} />}
      </div>
    );
  }

  async function Payments() {
    const unverifiedOnly = sp.show === "unverified";
    const rows = await billPayments(ctx, { unverifiedOnly, take: 200 });
    return (
      <Card title={unverifiedOnly ? `Paid, waiting for the Checker (${rows.length})` : "Payment log"} padded={false}
        actions={<Link href={billsHref({ sub: "payments", show: unverifiedOnly ? undefined : "unverified" })} className="text-xs font-medium text-brand-700 hover:underline">{unverifiedOnly ? "Show all" : "Only not verified"}</Link>}>
        {rows.length === 0 ? <p className="p-4 text-sm text-muted">No payments yet.</p> : (
          <Table minWidth={900}>
            <thead><tr><Th>Paid on</Th><Th>Bill</Th><Th>Cycle (last date)</Th><Th>Amount</Th><Th>Ref / UTR</Th><Th>Paid by</Th><Th>Checker</Th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDate(p.paidOn)}</Td>
                  <Td><Link href={`${billHref(p.bill.id)}#payments`} className="font-medium text-ink hover:underline">{p.bill.name}</Link></Td>
                  <Td className="whitespace-nowrap text-xs">{formatDate(p.dueDate)}{p.paidOn > p.dueDate && <Badge tone="danger">late</Badge>}</Td>
                  <Td className="whitespace-nowrap">{inr(p.amount)}</Td>
                  <Td className="text-xs">{p.reference}{p.note && <div className="text-muted">{p.note}</div>}</Td>
                  <Td className="text-xs">{p.paidBy?.name ?? "—"}</Td>
                  <Td className="text-xs">{p.verifiedAt ? <Badge tone="ok">Verified{p.verifiedBy ? ` · ${p.verifiedBy.name}` : ""}</Badge> : <><Badge tone="warn">To verify</Badge>{p.checkerRemark && <div className="mt-1 text-danger">Query: {p.checkerRemark}</div>}<div className="mt-1.5">{verifyOn(p.id, p.bill)}</div></>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    );
  }

  async function Add() {
    const people = await employeeOptions(ctx);
    return (
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card title="Add a bill">
          <BillForm action={saveBillAction.bind(null, null)} people={people} d={{ lastDueDate: isoDateInTz(new Date(), ctx.organization.timezone) }} />
        </Card>
        <Card title="Import bills from Excel">
          <SheetImport templateHref="/app/utility-bills/template" templateLabel="Download the utility bills template" preview={previewBillImportAction} run={runBillImportAction} what="bills"
            help={<>Every row is checked before anything is saved: missing fields, wrong date format (use DD-MM-YYYY), unknown frequency, unknown Maker / Checker, and duplicates (same name and account number, already in the tracker or twice in the file). Rows with problems are skipped — use <strong>Download error report</strong>, fix them and upload again. The client&apos;s own &ldquo;Bills Master&rdquo; sheet can be uploaded as it is.</>} />
        </Card>
      </div>
    );
  }
}

function BillTable({ rows, verifyOn }: { rows: BillRow[]; verifyOn: (paymentId: string, bill: { id: string; checkerId: string | null }) => React.ReactNode }) {
  return (
    <Table minWidth={1040}>
      <thead><tr><Th>Bill</Th><Th>Frequency</Th><Th>Internal due</Th><Th>Last due date</Th><Th>Usual amount</Th><Th>Maker / Checker / Owner</Th><Th>Status</Th><Th>Last paid</Th></tr></thead>
      <tbody>
        {rows.map((b) => (
          <tr key={b.id} className={b.state === "OVERDUE" && b.isActive ? "bg-danger/5" : undefined}>
            <Td>
              <Link href={billHref(b.id)} className="font-medium text-ink hover:underline">{b.name}</Link>
              <div className="text-xs text-muted">{[b.provider, b.accountNumber && `A/c ${b.accountNumber}`, b.location].filter(Boolean).join(" · ")}</div>
            </Td>
            <Td className="text-xs">{b.frequencyLabel}</Td>
            <Td className="whitespace-nowrap text-xs">{b.internalDue ? formatDate(b.internalDue) : "—"}</Td>
            <Td className="whitespace-nowrap text-xs font-medium">{b.nextDueDate ? formatDate(b.nextDueDate) : "—"}</Td>
            <Td className="whitespace-nowrap text-xs">{inr(b.usualAmount)}</Td>
            <Td className="text-xs">{b.makerName || "—"} / {b.checkerName || "—"}<div className="text-muted">Owner: {b.ownerName || "—"}</div></Td>
            <Td className="text-xs">
              <Badge tone={b.isActive ? STATE_TONE[b.state] : "neutral"}>{b.stateLabel}{b.overdueDays ? ` · ${b.overdueDays} day${b.overdueDays === 1 ? "" : "s"}` : ""}</Badge>
            </Td>
            <Td className="whitespace-nowrap text-xs">{b.lastPayment ? <>{formatDate(b.lastPayment.paidOn)} · {inr(b.lastPayment.amount)}<div>{b.lastPayment.verifiedAt ? <span className="text-ok">verified</span> : <><span className="text-warn">paid, to verify</span><div className="mt-1.5">{verifyOn(b.lastPayment.id, b)}</div></>}</div></> : "—"}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
