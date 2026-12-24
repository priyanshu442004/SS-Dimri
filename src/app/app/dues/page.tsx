import Link from "next/link";
import { notFound } from "next/navigation";
import { Wallet } from "lucide-react";
import { SheetImport } from "@/components/sheet-import";
import { SearchBox } from "@/components/suggest-input";
import { Badge, Card, DownloadButton, EmptyState, humanize, Notice, PageHeader, Stat, TabNav, Table, Td, Th } from "@/components/ui";
import { formatDate, formatDateTime, toIsoDate, todayDateOnly } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { AGE_BUCKETS, modeLabel, sumMoney, type AgeBucket } from "@/lib/domain/debtors";
import { filterItems } from "@/lib/domain/search-match";
import { can } from "@/lib/permissions";
import { clientScope } from "@/lib/services/clients";
import { canManageDues, debtorList, debtorSettings, debtorTotals, hasDebtorAccess, inr, invoiceList, type InvoiceView } from "@/lib/services/debtors";
import { activeClientOptions } from "@/lib/services/lookups";
import { messagingSettings } from "@/lib/services/messaging";
import { requireCapability } from "@/lib/session";
import { previewInvoicesAction, runInvoicesAction } from "./actions";
import { InvoiceForm, ReminderSettingsForm } from "./forms";

const SHOW = { all: "Everyone who owes", due: "Follow-up due today", missed: "Promise missed", none: "No follow-up owner" } as const;
const INVOICE_TONE = { PAID: "ok", PART_PAID: "info", UNPAID: "warn", WRITTEN_OFF: "neutral" } as const;
const INVOICE_LABEL = { PAID: "Paid", PART_PAID: "Part paid", UNPAID: "Unpaid", WRITTEN_OFF: "Written off" } as const;

/**
 * Debtors & fees (tracker S.No. 206): who owes what and since when, whose turn it is to follow up, invoices,
 * payments received and agreed fees. A follow-up owner without the "Debtors & fees" right sees only their own debtors.
 */
export default async function DebtorsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("app.use");
  if (!(await hasDebtorAccess(ctx))) notFound();
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  const manage = canManageDues(ctx);
  const admin = can(ctx, "org.manage");
  const tabs = [
    { key: "debtors", label: "Debtors" }, { key: "invoices", label: "Invoices" }, { key: "payments", label: "Payments received" },
    ...(manage ? [{ key: "fees", label: "Agreed fees" }, ...(ctx.viewOnly ? [] : [{ key: "add", label: "Add / import invoices" }])] : []),
    ...(admin ? [{ key: "settings", label: "Reminder wording" }] : []),
  ].map((t) => ({ ...t, href: `/app/dues?tab=${t.key}` }));
  const tab = tabs.some((t) => t.key === sp.tab) ? (sp.tab as string) : "debtors";
  const today = todayDateOnly(ctx.organization.timezone);
  const q = str("q");

  return (
    <>
      <PageHeader icon={<Wallet />} title="Debtors & fees" description={manage ? "What each client owes, invoice by invoice, who follows it up and when, and every payment received." : "The clients whose payment you follow up."}
        actions={<DownloadButton href="/app/dues/export">Debtors report (Excel)</DownloadButton>} />
      <TabNav tabs={tabs} current={tab} />
      {tab === "debtors" ? <Debtors /> : tab === "invoices" ? <Invoices /> : tab === "payments" ? <Payments /> : tab === "fees" ? <Fees /> : tab === "add" ? <Add /> : <Settings />}
    </>
  );

  function Search({ keep }: { keep: Record<string, string> }) {
    return (
      <form className="flex flex-wrap items-center gap-2" role="search">
        {Object.entries(keep).filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <SearchBox defaultValue={q} ariaLabel="Search" placeholder="Client, invoice no., owner…" />
        <button className="h-10 rounded-md border border-line bg-surface px-4 text-sm font-medium hover:bg-subtle">Search</button>
        {q && <Link href={`/app/dues?${new URLSearchParams(Object.entries(keep).filter(([, v]) => v))}`} className="text-sm text-brand-700 hover:underline">Clear</Link>}
      </form>
    );
  }

  async function Debtors() {
    const all = await debtorList(ctx);
    const t = debtorTotals(all);
    const show = (str("show") in SHOW ? str("show") : "all") as keyof typeof SHOW;
    const age = (AGE_BUCKETS as readonly string[]).includes(str("age")) ? (str("age") as AgeBucket) : null;
    const rows = filterItems(all, q, (r) => [r.client, r.clientCode, r.owner ?? "administrators"].filter(Boolean).join(" "))
      .filter((r) => (show === "due" ? r.due : show === "missed" ? r.missed : show === "none" ? !r.ownerId : true) && (!age || r.age[age] > 0));
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Outstanding" value={inr(t.outstanding)} href="/app/dues?tab=debtors" active={show === "all" && !age} hint={`${t.clients} client${t.clients === 1 ? "" : "s"}`} />
          <Stat label="Follow-up due today" value={t.due} tone={t.due ? "warn" : "neutral"} href="/app/dues?tab=debtors&show=due" active={show === "due"} hint="Today or earlier, not made yet" />
          <Stat label="Promise missed" value={t.missed} tone={t.missed ? "danger" : "neutral"} href="/app/dues?tab=debtors&show=missed" active={show === "missed"} hint="Promised date passed, still unpaid" />
          <Stat label="Over 90 days" value={inr(t.over90)} tone={t.over90 ? "danger" : "neutral"} href="/app/dues?tab=debtors&age=90%2B" active={age === "90+"} hint="Since the invoice date" />
        </div>
        <Card title="Age of what is outstanding" padded={false}>
          <div className="grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x">
            {AGE_BUCKETS.map((b) => (
              <Link key={b} href={`/app/dues?tab=debtors&age=${encodeURIComponent(b)}`} aria-current={age === b ? "true" : undefined} className={`px-4 py-3 hover:bg-subtle ${age === b ? "bg-brand-50" : ""}`}>
                <span className="block text-xs text-muted">{b} days</span>
                <span className="block text-base font-semibold tabular-nums">{inr(t.age[b])}</span>
              </Link>
            ))}
          </div>
        </Card>
        <Search keep={{ tab: "debtors", show: show === "all" ? "" : show, age: age ?? "" }} />
        <Card title={age ? `Owing for ${age} days` : SHOW[show]} padded={false}>
          {rows.length === 0 ? (
            <div className="p-4"><EmptyState kind="chart" title={all.length ? "No client matches" : "Nothing is outstanding"} action={!all.length && manage && !ctx.viewOnly ? <Link href="/app/dues?tab=add" className="font-medium text-brand-700 underline">Record or import invoices</Link> : undefined} /></div>
          ) : (
            <Table minWidth={1080}>
              <thead><tr><Th>Client</Th><Th>Balance</Th>{AGE_BUCKETS.map((b) => <Th key={b}>{b} days</Th>)}<Th>Oldest</Th><Th>Follow-up owner</Th><Th>Next follow-up</Th><Th>Last answer</Th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.clientId}>
                    <Td><Link href={`/app/dues/${r.clientId}`} className="font-medium text-brand-700 hover:underline">{r.client}</Link><div className="text-xs text-muted">{r.count} invoice{r.count === 1 ? "" : "s"} · {inr(r.amount)} billed{r.received + r.tds ? ` · ${inr(sumMoney([r.received, r.tds]))} received incl. TDS` : ""}</div></Td>
                    <Td className="font-semibold tabular-nums">{inr(r.balance)}</Td>
                    {AGE_BUCKETS.map((b) => <Td key={b} className={`tabular-nums ${b === "90+" && r.age[b] ? "font-medium text-danger" : ""}`}>{r.age[b] ? inr(r.age[b]) : "—"}</Td>)}
                    <Td>{r.days} days</Td>
                    <Td>{r.owner ?? "Administrators"}</Td>
                    <Td>{r.next ? formatDate(r.next) : "—"}<div className="mt-1 flex flex-wrap gap-1">{r.due && <Badge tone="warn">Due</Badge>}{r.missed && <Badge tone="danger">Promise missed</Badge>}{r.promised && !r.missed && <Badge tone="info">Promised {formatDate(r.promised)}</Badge>}</div></Td>
                    <Td className="max-w-56 text-xs">{r.last ? <>{formatDate(r.last.followedOn)} · {modeLabel(r.last.mode)}<div className="line-clamp-2 text-muted">{r.last.response ?? r.last.remark}</div></> : "No follow-up yet"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
    );
  }

  async function Invoices() {
    const status = str("status");
    const all = await invoiceList(ctx);
    const count = (k: InvoiceView["status"]) => all.filter((i) => i.status === k).length;
    const rows = filterItems(all, q, (i) => [i.client, i.invoice, i.description, i.service].filter(Boolean).join(" ")).filter((i) => !status || i.status === status).reverse();
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="All invoices" value={all.length} href="/app/dues?tab=invoices" active={!status} />
          {(["UNPAID", "PART_PAID", "PAID"] as const).map((k) => <Stat key={k} label={INVOICE_LABEL[k]} value={count(k)} href={`/app/dues?tab=invoices&status=${k}`} active={status === k} />)}
        </div>
        <Search keep={{ tab: "invoices", status }} />
        <Card title="Invoices" padded={false}>
          {rows.length === 0 ? <div className="p-4"><EmptyState kind="chart" title="No invoices to show" /></div> : (
            <Table minWidth={1040}>
              <thead><tr><Th>Client</Th><Th>Invoice</Th><Th>Date</Th><Th>Amount</Th><Th>Received</Th><Th>TDS</Th><Th>Balance</Th><Th>Days</Th><Th>Received in</Th><Th>Status</Th></tr></thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.id}>
                    <Td><Link href={`/app/dues/${i.clientId}`} className="font-medium text-brand-700 hover:underline">{i.client}</Link></Td>
                    <Td>{i.invoice ?? "—"}<div className="text-xs text-muted">{i.description}{i.fileId && <> · <a href={`/api/files/${i.fileId}?inline=1`} target="_blank" rel="noreferrer" className="text-brand-700 hover:underline">Open copy</a></>}</div></Td>
                    <Td>{formatDate(i.date)}{i.due && <div className="text-xs text-muted">due {formatDate(i.due)}</div>}</Td>
                    <Td className="tabular-nums">{inr(i.amount)}</Td><Td className="tabular-nums">{i.received ? inr(i.received) : "—"}</Td><Td className="tabular-nums">{i.tds ? inr(i.tds) : "—"}</Td>
                    <Td className="font-semibold tabular-nums">{i.balance ? inr(i.balance) : "—"}</Td>
                    <Td>{i.balance ? i.days : "—"}</Td>
                    <Td className="text-xs">{[...new Set(i.payments.map((p) => p.receivedIn).filter(Boolean))].join(", ") || "—"}</Td>
                    <Td><Badge tone={INVOICE_TONE[i.status]}>{INVOICE_LABEL[i.status]}</Badge></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
    );
  }

  async function Payments() {
    const all = (await invoiceList(ctx)).flatMap((i) => i.payments.map((p) => ({ ...p, clientId: i.clientId, client: i.client, invoice: i.invoice ?? i.description }))).sort((a, b) => b.paidOn.getTime() - a.paidOn.getTime());
    const month = toIsoDate(today).slice(0, 7);
    const accounts = [...new Set(all.map((p) => p.receivedIn ?? "Not stated"))];
    const account = str("account");
    const rows = filterItems(all, q, (p) => [p.client, p.invoice, p.reference, p.receivedIn].filter(Boolean).join(" ")).filter((p) => !account || (p.receivedIn ?? "Not stated") === account);
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Received this month" value={inr(sumMoney(all.filter((p) => toIsoDate(p.paidOn).startsWith(month)).map((p) => p.amount)))} href="/app/dues?tab=payments" active={!account} hint="Without TDS" />
          {accounts.map((a) => <Stat key={a} label={a} value={inr(sumMoney(all.filter((p) => (p.receivedIn ?? "Not stated") === a).map((p) => p.amount)))} href={`/app/dues?tab=payments&account=${encodeURIComponent(a)}`} active={account === a} hint="Received so far" />)}
        </div>
        <Search keep={{ tab: "payments", account }} />
        <Card title="Payments received" padded={false}>
          {rows.length === 0 ? <div className="p-4"><EmptyState kind="chart" title="No payment recorded yet" /></div> : (
            <Table minWidth={900}>
              <thead><tr><Th>Date</Th><Th>Client</Th><Th>Invoice</Th><Th>Amount</Th><Th>TDS</Th><Th>Mode</Th><Th>UTR / reference</Th><Th>Received in</Th><Th>Entered by</Th></tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}><Td>{formatDate(p.paidOn)}</Td><Td><Link href={`/app/dues/${p.clientId}`} className="font-medium text-brand-700 hover:underline">{p.client}</Link></Td><Td>{p.invoice}</Td><Td className="font-semibold tabular-nums">{inr(p.amount)}</Td><Td className="tabular-nums">{p.tds ? inr(p.tds) : "—"}</Td><Td>{modeLabel(p.mode)}</Td><Td>{p.reference ?? "—"}</Td><Td>{p.receivedIn ?? "—"}</Td><Td>{p.by ?? "—"}</Td></tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
    );
  }

  async function Fees() {
    const fees = await prisma.clientService.findMany({
      where: { client: clientScope(ctx), status: "ACTIVE", agreedFee: { not: null } }, orderBy: { client: { tradeName: "asc" } },
      select: { id: true, agreedFee: true, engagementNature: true, client: { select: { id: true, tradeName: true } }, service: { select: { name: true } } },
    });
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="Agreed fees (active services)" value={inr(sumMoney(fees.map((f) => Number(f.agreedFee))))} hint={`${fees.length} service${fees.length === 1 ? "" : "s"}`} /></div>
        <Card title="Agreed fees by service" padded={false}>
          {fees.length === 0 ? <div className="p-4"><EmptyState kind="chart" title="No agreed fee on an active service" /></div> : (
            <Table minWidth={640}>
              <thead><tr><Th>Client</Th><Th>Service</Th><Th>Engagement</Th><Th>Agreed fee</Th></tr></thead>
              <tbody>{fees.map((f) => <tr key={f.id}><Td><Link href={`/app/dues/${f.client.id}`} className="text-brand-700 hover:underline">{f.client.tradeName}</Link></Td><Td>{f.service.name}</Td><Td>{f.engagementNature ? humanize(f.engagementNature) : "Not specified"}</Td><Td className="tabular-nums">{inr(Number(f.agreedFee))}</Td></tr>)}</tbody>
            </Table>
          )}
        </Card>
      </div>
    );
  }

  async function Add() {
    const clients = await activeClientOptions(ctx);
    return (
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Record one invoice" className="h-fit"><InvoiceForm clients={clients} today={toIsoDate(today)} /></Card>
        <Card title="Import from Excel" className="h-fit">
          <SheetImport templateHref="/app/dues/template" preview={previewInvoicesAction} run={runInvoicesAction} what="invoices"
            help="One row per invoice: client, invoice no., date, amount, amount received, TDS and the account it came into. An existing payment tracker works too when its headings are similar. The same invoice of a client is never imported twice." />
        </Card>
      </div>
    );
  }

  async function Settings() {
    const [s, m] = await Promise.all([debtorSettings(ctx.organization.id), messagingSettings(ctx.organization.id)]);
    return (
      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <Card title="Payment reminder to clients"><ReminderSettingsForm d={s} /></Card>
        <div className="space-y-4">
          <Notice tone={s.approvedAt ? "ok" : "warn"}>{s.approvedAt ? `Wording approved by ${s.approvedBy ?? "an administrator"} on ${formatDateTime(s.approvedAt)}. Automatic reminders are ${s.autoRemind ? "on" : "off"}.` : "Not approved yet: no client is reminded automatically. Read the wording and press “Approve and save”."}</Notice>
          <Notice tone={m?.whatsappEnabled ? "ok" : "info"}>{m?.whatsappEnabled ? "WhatsApp is connected: with a template name, the reminder goes there too." : "WhatsApp is not connected yet (Settings → Messages). Until then reminders go by email, and “Open in WhatsApp” on a debtor opens the ready message on your own phone."}</Notice>
        </div>
      </div>
    );
  }
}
