import clsx from "clsx";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ListChecks } from "lucide-react";
import { ActionForm, SelectField, SubmitButton, TextArea, TextField } from "@/components/form";
import { SearchSelect } from "@/components/pickers";
import { Badge, Card, DetailList, LinkButton, Notice, PageHeader } from "@/components/ui";
import { prisma } from "@/lib/db";
import { formatDate, formatDateTime, toIsoDate, todayDateOnly } from "@/lib/dates";
import { advanceTax, daysText, daysTone, entryFields, INSTALMENTS, inr, PORTAL_LABELS, registerOf, statusOf, TRUSTREG_FIELDS, trustReg, valuesOf, workedOut, type PortalKey } from "@/lib/domain/tracker-registers";
import { visibleClientOptions } from "@/lib/services/lookups";
import { loginInfo, mayRevealFor } from "@/lib/services/portal-logins";
import { hrefOfTarget, loadRow, usedValues, type RowTarget } from "@/lib/services/tracker-registers";
import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { StepCell } from "../cells";
import { addRecordAction, saveRowFormAction, saveTrustRegAction, uploadAckAction } from "../actions";
import { LoginCell } from "../register-cells";
import { statusOptions } from "../register-panel";
import { RegisterFields } from "./fields";

export const metadata: Metadata = { title: "Tracker line" };
const UUID = /^[0-9a-f-]{36}$/i;

/** One line of a tracker (S.No. 228): the details kept out of the table — maker / checker, fees, documents, next action. */
export default async function TrackerRowPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("tasks.use");
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");

  if (s("new")) {
    const reg = registerOf(s("new"));
    if (!reg || reg.source !== "records") notFound();
    const clients = await visibleClientOptions(ctx);
    return (
      <>
        <PageHeader icon={<ListChecks />} title={reg.addLabel!} back={{ href: `/app/trackers?tab=${reg.tab}&reg=${reg.key}`, label: reg.label }} description={reg.what.charAt(0).toUpperCase() + reg.what.slice(1)} />
        <Card className="max-w-5xl">
          <ActionForm action={addRecordAction.bind(null, reg.key)} className="space-y-6">
            <div className="max-w-md"><SearchSelect label="Client" name="clientId" required options={clients} defaultValue={UUID.test(s("client")) ? s("client") : undefined} /></div>
            <RegisterFields fields={reg.fields!} values={{}} />
            <SubmitButton>{reg.addLabel}</SubmitButton>
          </ActionForm>
        </Card>
      </>
    );
  }

  const target: RowTarget | null = UUID.test(s("e")) ? { e: s("e") } : UUID.test(s("r")) ? { r: s("r") } : UUID.test(s("c")) ? { c: s("c"), reg: s("reg"), p: s("p"), l: s("l") } : UUID.test(s("pc")) && UUID.test(s("pi")) ? { pick: { clientId: s("pc"), itemId: s("pi"), key: s("pk") } } : null;
  const found = target && (await loadRow(ctx, target));
  if (!found || !target) notFound();
  const { reg, row, period } = found;
  const entries = reg.source === "entries";
  // TDS work needs TRACES and the income-tax TAN login; the e-invoice check also the e-way bill login.
  const portals = [...new Set<PortalKey>([reg.portal, ...(reg.department === "TDS" ? ["itTan" as const] : reg.key === "einvoice" ? ["ewayBill" as const, "gst" as const] : [])])];
  const today = todayDateOnly(ctx.organization.timezone);
  const fields = entries ? entryFields(row.code) : reg.fields!;
  const [client, logins, reveal, dues, demands, history, used, ack] = await Promise.all([
    prisma.client.findUniqueOrThrow({ where: { id: row.clientId }, select: { legalName: true, pan: true, tan: true, lutWitnesses: true, einvoiceApplicable: true, einvoiceFrom: true, constitution: { select: { name: true } }, gstRegistrations: { select: { gstin: true, state: true } }, constitutionMembers: { orderBy: { createdAt: "asc" }, select: { id: true, fullName: true, din: true, kycFiledOn: true, kycReference: true } }, compliances: { where: { item: { code: { in: ["ADVTAX", "TAR", "AGM", "AOC4"] } } }, select: { startDate: true, item: { select: { code: true } } } } } }),
    loginInfo([row.clientId], portals), mayRevealFor(ctx, [row.clientId]),
    can(ctx, "dues.manage") ? prisma.clientDue.findMany({ where: { clientId: row.clientId, status: "OPEN" }, orderBy: { invoiceDate: "desc" }, take: 5, select: { id: true, referenceNumber: true, amount: true, receivedAmount: true, tdsAmount: true, invoiceDate: true } }) : Promise.resolve(null),
    reg.department === "Income Tax" ? prisma.trackerRecord.findMany({ where: { clientId: row.clientId, register: "itdemand", closedAt: null }, select: { id: true, values: true } }) : Promise.resolve([]),
    prisma.auditLog.findMany({ where: { organizationId: ctx.organization.id, entityType: entries ? "compliance_entry" : "tracker_record", entityId: "e" in target ? target.e : "r" in target ? target.r : row.clientId, action: { startsWith: "tracker." } }, orderBy: { createdAt: "desc" }, take: 12, select: { id: true, createdAt: true, metadata: true, actor: { select: { name: true } } } }),
    fields.some((f) => f.suggest) ? usedValues(ctx.organization.id, "auditor").then((auditor) => ({ auditor })) : Promise.resolve({}),
    typeof row.values.ackFileId === "string" ? prisma.storedFile.findFirst({ where: { id: row.values.ackFileId, organizationId: ctx.organization.id, deletedAt: null }, select: { id: true, originalFileName: true } }) : Promise.resolve(null),
  ]);
  const regs = reg.key === "trust" ? await prisma.trackerRecord.findMany({ where: { clientId: row.clientId, register: "trustreg" } }) : [];
  // Earlier years of the same work stay as history on the line (S.No. 217).
  const past = entries && "e" in target ? await prisma.complianceEntry.findMany({ where: { clientId: row.clientId, item: { code: { in: reg.key === "itr" ? reg.codes : [row.code ?? ""] } }, id: { not: target.e }, OR: [{ filedOn: { not: null } }, { actionTaken: true }, { task: { status: "COMPLETED" } }] }, orderBy: { dueDate: "desc" }, take: 8, select: { id: true, periodLabel: true, filedOn: true, filingReference: true, item: { select: { name: true } } } }) : [];
  const st = statusOf(reg, row.status), options = statusOptions(reg), adv = reg.key === "advtax" ? advanceTax(row.values, Number(period), today) : null;
  const witnesses = (Array.isArray(client.lutWitnesses) ? client.lutWitnesses : []) as { name?: string; address?: string }[];
  const has = (code: string) => client.compliances.some((c) => c.item.code === code);

  return (
    <>
      <PageHeader icon={<ListChecks />} title={row.client} back={{ href: `/app/trackers?tab=${reg.tab}&reg=${reg.key}`, label: reg.label }}
        description={<span className="flex flex-wrap items-center gap-2"><span>{entries ? row.returnName : reg.label}{row.period && ` · ${row.period}`}</span><Badge tone={st.tone}>{st.label}</Badge>{row.daysLeft !== null && <Badge tone={daysTone(row.daysLeft)}>{daysText(row.daysLeft)}</Badge>}{row.late > 0 && <Badge tone="warn">Filed {row.late} day{row.late === 1 ? "" : "s"} late</Badge>}</span>}
        actions={<><LinkButton variant="secondary" href={`/app/clients/${row.clientId}`}>Client profile</LinkButton>{row.taskId && <LinkButton variant="secondary" href={`/app/tasks/${row.taskId}`}>Open the task</LinkButton>}</>} />
      {row.alerts.map((a) => <div key={a.text} className="mb-3"><Notice tone={a.tone === "danger" ? "danger" : "warn"}>{a.text}</Notice></div>)}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          {row.stages.length > 0 && (
            <Card title="Work steps">
              <ol className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                {row.stages.map((x) => (
                  <li key={x.n} className="flex items-start gap-2">
                    <span className="shrink-0"><StepCell taskId={row.taskId} n={x.n} name={x.name} state={x.done ? "done" : "todo"} label={x.done ? "Done" : "Not done"} cls={x.done ? "bg-ok/80 text-white" : "bg-subtle text-muted"} mark={x.done ? "✓" : String(x.n)} last={x.n === row.stageNo} tickable={row.taskOpen} /></span>
                    <span className={clsx(x.done && "text-muted")}>{x.name}{x.on && <span className="block text-xs text-muted">{x.on}{x.by && ` · ${x.by}`}</span>}</span>
                  </li>
                ))}
              </ol>
              {row.taskOpen && <p className="mt-3 text-xs text-muted">Click a step to mark it done: the date and your name are saved with it.</p>}
            </Card>
          )}
          {adv && (
            <Card title="Instalments (cumulative)">
              <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm">
                <thead className="text-left text-xs text-muted"><tr>{["Due date", "To be paid by then", "Paid", "Paid on", "Challan CIN"].map((h) => <th key={h} className="py-1.5 pr-3 font-medium">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">{adv.list.map((i) => <tr key={i.n}><td className="py-1.5 pr-3">{formatDate(i.due)} <span className="text-xs text-muted">({INSTALMENTS[i.n - 1].percent}%)</span></td><td className="pr-3 tabular-nums">{adv.estimate ? inr(i.required) : "—"}</td><td className="pr-3 tabular-nums">{i.paid ? inr(i.paid) : "—"}</td><td className="pr-3">{i.paidOn ? formatDate(new Date(i.paidOn)) : "—"}</td><td className="font-mono text-xs">{i.cin ?? "—"}</td></tr>)}</tbody>
              </table></div>
              <p className="mt-3 text-sm">Total paid <b>{inr(adv.total)}</b> · shortfall today <b className={adv.shortfall ? "text-danger" : "text-ok"}>{inr(adv.shortfall)}</b>{adv.next && adv.estimate > 0 && <> · next: <b>{inr(adv.next.amount)}</b> by {formatDate(adv.next.due)}</>}</p>
            </Card>
          )}
          <Card title="Status & details">
            <ActionForm action={saveRowFormAction.bind(null, target)} className="space-y-6">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {options.length > 0 && <SelectField label="Status" name="status" defaultValue={row.status} options={options} placeholder={null} hint={reg.key === "refund" ? "Moves on by itself as you enter the dates" : undefined} />}
                {entries && <TextField label={reg.refLabel} name="reference" maxLength={100} defaultValue={row.reference ?? ""} hint="Mandatory to mark it Filed" />}
                {entries && <TextField label="Filed on" name="filedOn" type="date" max={toIsoDate(today)} defaultValue={row.filedOn ? toIsoDate(row.filedOn) : ""} />}
                {entries && <TextField label="Reason (hold / pending / not applicable)" name="reason" maxLength={500} defaultValue={row.reason ?? ""} className="sm:col-span-2 lg:col-span-3" />}
              </div>
              <RegisterFields fields={fields} values={row.values} used={used} />
              {!entries && reg.source === "records" && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"><TextField label="Next action" name="nextAction" maxLength={500} defaultValue={row.nextAction ?? ""} className="lg:col-span-2" /><TextField label="Next action date" name="nextActionOn" type="date" defaultValue={row.nextActionOn ? toIsoDate(row.nextActionOn) : ""} /></div>}
              {reg.key !== "einvoice" && <TextArea label="Remark" name="remark" rows={2} defaultValue={row.remark ?? ""} />}
              {workedOut(row.code, row.values).map(([l, n]) => <p key={l} className="text-sm">{l}: <b className={Math.abs(n) >= 1 ? "text-danger" : "text-ok"}>{inr(n)}</b></p>)}
              <SubmitButton>Save</SubmitButton>
              {"pick" in target && <p className="text-xs text-muted">This return has no task yet: saving creates it for the client&apos;s team.</p>}
            </ActionForm>
          </Card>
          {reg.key === "trust" && ["12AB", "80G"].map((kind) => {
            const v = valuesOf(regs.find((r) => r.lineKey === kind)?.values), x = trustReg(v, today);
            return (
              <Card key={kind} title={<span className="flex items-center gap-2">{kind} registration <Badge tone={x.tone}>{x.label}</Badge></span>}>
                {x.renewBy && <p className="mb-3 text-sm text-muted">Renewal due by <b className="text-ink">{formatDate(x.renewBy)}</b> (six months before expiry); the coordinator is told from {formatDate(x.alertFrom)}.</p>}
                <ActionForm action={saveTrustRegAction.bind(null, row.clientId, kind)} className="space-y-4"><RegisterFields fields={TRUSTREG_FIELDS} values={v} /><SubmitButton size="sm">Save {kind}</SubmitButton></ActionForm>
              </Card>
            );
          })}
        </div>
        <div className="min-w-0 space-y-6">
          <Card title="Client">
            <DetailList items={[
              ["Legal name", client.legalName], ["Constitution", client.constitution?.name], [reg.idLabel, reg.idLabel === "GSTIN" ? client.gstRegistrations.map((g) => g.gstin).join(", ") || null : row.idNo], ...(reg.idLabel === "PAN" ? [] : [["PAN", client.pan] as [string, string | null]]), ["State", row.state],
              ...(reg.department === "GST" ? [["Registration type", row.regType] as [string, string | null]] : []),
              ["Coordinator", row.coordinator?.name ?? <span key="n" className="font-medium text-danger">Not allocated</span>], ["Team lead", row.lead?.name], ["Checker", row.checker?.name],
              ["Internal due date", row.internalDue ? formatDate(row.internalDue) : null], ["Due date", row.due ? formatDate(row.due) : null],
              ...(reg.key === "itr" || reg.key === "audit" ? [["Audit applicable", has("TAR") ? "Yes" : "No"], ["Advance tax applicable", has("ADVTAX") ? "Yes" : "No"]] as [string, string][] : []),
              ...(reg.key === "audit" ? [["ITR due date", row.due ? `31 Oct ${row.due.getUTCFullYear()}` : "—"]] as [string, string][] : []),
              ...(reg.key === "einvoice" ? [["E-invoice applicable", client.einvoiceApplicable === null ? "Not entered" : client.einvoiceApplicable ? `Yes${client.einvoiceFrom ? `, from ${formatDate(client.einvoiceFrom)}` : ""}` : "No"]] as [string, string][] : []),
              ...(reg.key === "lut" ? [["Witnesses", witnesses.map((w) => w.name).filter(Boolean).join(", ") || "Not entered (Client profile → Portal logins & timings)"]] as [string, string][] : []),
            ]} />
          </Card>
          <Card title="Portal logins">
            <ul className="space-y-3 text-xs">{portals.map((p) => { const l = logins.get(row.clientId)![p]; return <li key={p}><div className="mb-0.5 font-medium">{PORTAL_LABELS[p]}</div><LoginCell clientId={row.clientId} client={row.client} portal={p} label={PORTAL_LABELS[p]} loginId={l.loginId} hasPassword={l.hasPassword} status={l.status} reveal={reveal.has(row.clientId)} />{l.checkedOn && <span className="text-muted">Last checked {formatDate(l.checkedOn)}</span>}</li>; })}</ul>
            <Link href={`/app/clients/${row.clientId}?tab=logins`} className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline">Update logins in the client profile</Link>
          </Card>
          {entries && "e" in target && (
            <Card title="Acknowledgement">
              {ack && <p className="mb-3 text-sm"><a href={`/api/files/${ack.id}`} target="_blank" rel="noopener noreferrer" className="font-medium break-all text-brand-700 hover:underline">{ack.originalFileName}</a></p>}
              <ActionForm action={uploadAckAction.bind(null, target.e)} resetOnSuccess className="space-y-3"><input name="file" type="file" aria-label="Acknowledgement file" accept="application/pdf,image/*" className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm" /><SubmitButton size="sm" variant="secondary">{ack ? "Replace" : "Upload"}</SubmitButton></ActionForm>
            </Card>
          )}
          {reg.key === "refund" && <Card title="Notice / appeal"><p className="text-sm">A show-cause notice or a rejection goes on in <Link href="/app/trackers?tab=notices" className="font-medium text-brand-700 hover:underline">Notices</Link> and <Link href="/app/trackers?tab=appeals" className="font-medium text-brand-700 hover:underline">GST appeals</Link>.</p></Card>}
          {demands.length > 0 && reg.key !== "itdemand" && <Card title="Open demands"><ul className="space-y-1 text-sm">{demands.map((x) => { const v = valuesOf(x.values); return <li key={x.id}><Link href={hrefOfTarget({ r: x.id })} className="text-brand-700 hover:underline">AY {String(v.ay ?? "—")} · {String(v.section ?? "demand")}</Link> · {inr(Number(v.demand ?? 0) + Number(v.interest ?? 0))}</li>; })}</ul></Card>}
          {row.code === "DIRKYC" && <Card title="Directors & DIN"><ul className="space-y-2 text-sm">{client.constitutionMembers.map((m) => <li key={m.id}><span className="font-medium">{m.fullName}</span> <span className="font-mono text-xs">{m.din ?? "DIN not entered"}</span><span className="block text-xs text-muted">{m.kycFiledOn ? `KYC filed ${formatDate(m.kycFiledOn)}${m.kycReference ? ` · ${m.kycReference}` : ""}` : "KYC date not entered"}</span></li>)}{client.constitutionMembers.length === 0 && <li className="text-muted">No director recorded.</li>}</ul><Link href={`/app/clients/${row.clientId}?tab=registration`} className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline">Directors in the client profile</Link></Card>}
          {dues && <Card title="Fees">{dues.length === 0 ? <p className="text-sm text-muted">No invoice outstanding.</p> : <ul className="space-y-1 text-sm">{dues.map((x) => <li key={x.id}>{x.referenceNumber ?? "Invoice"}{x.invoiceDate && ` · ${formatDate(x.invoiceDate)}`} · <b>{inr(Number(x.amount) - Number(x.receivedAmount) - Number(x.tdsAmount))}</b> due</li>)}</ul>}<Link href="/app/dues" className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline">Debtors</Link></Card>}
          {past.length > 0 && <Card title="Earlier periods"><ul className="space-y-1 text-sm">{past.map((x) => <li key={x.id}><Link href={hrefOfTarget({ e: x.id })} className="text-brand-700 hover:underline">{reg.key === "itr" ? `${x.item?.name} · ` : ""}{x.periodLabel}</Link>{x.filedOn && ` · ${formatDate(x.filedOn)}`}{x.filingReference && <span className="font-mono text-xs text-muted"> {x.filingReference}</span>}</li>)}</ul></Card>}
          {history.length > 0 && <Card title="Changes"><ul className="space-y-1 text-xs text-muted">{history.map((h) => <li key={h.id}>{formatDateTime(h.createdAt, ctx.organization.timezone)} · {h.actor?.name ?? "ERP"} · {statusOf(reg, String((h.metadata as { status?: string } | null)?.status ?? "")).label || "saved"}</li>)}</ul></Card>}
        </div>
      </div>
    </>
  );
}
