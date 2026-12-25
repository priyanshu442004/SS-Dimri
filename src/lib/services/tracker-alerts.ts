import "server-only";
import { prisma } from "@/lib/db";
import { addDays, dateOnly, formatDate, isoDateInTz, minutesOfDayInTz, toIsoDate } from "@/lib/dates";
import { resolveComplianceTeam } from "@/lib/domain/compliance-team";
import {
  advanceTax, eVerifyAlert, fyOf, has, inr, isFiled, ITR_CODES, refundAlerts, trustReg, valuesOf, yearText,
} from "@/lib/domain/tracker-registers";
import { teamsOf } from "./compliance-autotasks";
import { notificationEmail, sendMail } from "./mailer";
import { notifyClientUsers, notifyEmployees, notifyRoles } from "./notifications";

// Alerts of the compliance trackers (25 Dec 2026): refund dates (S.No. 213), e-verification of the ITR (217),
// renewal of 12AB / 80G (223), LUT missing where export invoices are raised (224) and advance tax, five days
// before each instalment, to the coordinator and the client (225). Each alert goes once: its key is kept in
// tracker_records (register "alert"), whose unique index also stops two runs sending the same one.

const ADVANCE_DAYS = 5;
type Found = { clientId: string; client: string; department: string; /** ≤ 30 characters */ key: string; line: string; title: string; body: string; link: string };

/** True for the first run that takes this alert. */
async function claim(organizationId: string, clientId: string, key: string, line: string) {
  const r = await prisma.trackerRecord.createMany({ data: [{ organizationId, clientId, register: "alert", periodKey: key.slice(0, 30), lineKey: line.slice(0, 40) }], skipDuplicates: true });
  return r.count > 0;
}

export async function sweepTrackerAlerts(organizationId: string, tz: string, now = new Date()) {
  if (minutesOfDayInTz(now, tz) < 9 * 60) return { sent: 0 };
  const today = dateOnly(isoDateInTz(now, tz));
  const found = [...await recordAlerts(organizationId, today), ...await entryAlerts(organizationId, today)];
  const seen = new Set((found.length ? await prisma.trackerRecord.findMany({ where: { organizationId, register: "alert", clientId: { in: [...new Set(found.map((f) => f.clientId))] } }, select: { clientId: true, periodKey: true, lineKey: true } }) : []).map((r) => `${r.clientId}|${r.periodKey}|${r.lineKey}`));
  const fresh = found.filter((f) => !seen.has(`${f.clientId}|${f.key.slice(0, 30)}|${f.line.slice(0, 40)}`));
  const teams = fresh.length ? await teamsOf(organizationId, [...new Set(fresh.map((f) => f.clientId))], today) : new Map();
  let sent = 0;
  for (const f of fresh) {
    if (!(await claim(organizationId, f.clientId, f.key, f.line))) continue;
    const alloc = teams.get(f.clientId) ?? [];
    const t = resolveComplianceTeam(alloc, f.department, {}, null);
    const to = [t.makerId, t.checkerId].filter((x): x is string => !!x);
    const note = { type: "tracker.alert", title: f.title, body: f.body, link: f.link };
    await prisma.$transaction((tx) => (to.length ? notifyEmployees(tx, organizationId, to, note) : notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], { ...note, body: `${f.body} Nobody is allocated to this client.` })));
    sent++;
  }
  return { sent: sent + (await advanceTaxReminders(organizationId, today)) };
}

const ACTIVE = { client: { status: "ACTIVE" as const } };

async function recordAlerts(organizationId: string, today: Date): Promise<Found[]> {
  const rows = await prisma.trackerRecord.findMany({
    where: { organizationId, register: { in: ["refund", "trustreg"] }, closedAt: null, ...ACTIVE },
    select: { id: true, register: true, lineKey: true, status: true, values: true, clientId: true, client: { select: { tradeName: true } } },
  });
  return rows.flatMap((r): Found[] => {
    const v = valuesOf(r.values), client = r.client.tradeName;
    if (r.register === "refund") {
      return refundAlerts(v, r.status ?? "PREPARING", today).map((a) => ({
        clientId: r.clientId, client, department: "GST", key: `${a.key}:${a.tone}:${toIsoDate(a.due)}`, line: r.id,
        title: `GST refund of ${client}: ${a.text}`, body: `Date: ${formatDate(a.due)}.`, link: `/app/trackers/row?r=${r.id}`,
      }));
    }
    const x = trustReg(v, today);
    if (!x.renewBy || !x.alertFrom || today < x.alertFrom) return [];
    const stage = today > x.renewBy ? "late" : "due", name = r.lineKey === "80G" ? "80G" : "12AB";
    return [{
      clientId: r.clientId, client, department: "Trust / NGO", key: `renew:${stage}:${toIsoDate(x.renewBy)}`, line: r.id,
      title: `${name} registration of ${client}: ${stage === "late" ? "renewal is overdue" : "renewal is due"}`,
      body: `Apply by ${formatDate(x.renewBy)}, six months before it expires.`, link: "/app/trackers?tab=itr&reg=trust",
    }];
  });
}

async function entryAlerts(organizationId: string, today: Date): Promise<Found[]> {
  const rows = await prisma.complianceEntry.findMany({
    where: {
      organizationId, ...ACTIVE,
      OR: [
        { item: { code: { in: [...ITR_CODES] } }, filedOn: { not: null, gte: addDays(today, -120), lte: addDays(today, -23) } },
        { item: { code: "LUT" }, dueDate: { gte: addDays(today, -400) } },
      ],
    },
    select: { id: true, clientId: true, filedOn: true, dueDate: true, trackStatus: true, filingReference: true, trackerValues: true, item: { select: { code: true } }, client: { select: { tradeName: true } } },
  });
  return rows.flatMap((e): Found[] => {
    const v = valuesOf(e.trackerValues), client = e.client?.tradeName ?? "", clientId = e.clientId;
    if (!clientId) return [];
    if (e.item?.code === "LUT") {
      if (v.exportInvoice !== "Yes" || isFiled(e.trackStatus ?? "") || (e.filedOn && has(e.filingReference))) return [];
      return [{ clientId, client, department: "GST", key: "lut-export", line: e.id, title: `${client}: export / SEZ invoice raised without a valid LUT`, body: "File the LUT (RFD-11) at once, or pay IGST on those invoices.", link: `/app/trackers/row?e=${e.id}` }];
    }
    const a = eVerifyAlert(e.filedOn, v.eVerifiedOn, today);
    return a ? [{ clientId, client, department: "Income Tax", key: `everify:${a.tone}`, line: e.id, title: `ITR of ${client}: ${a.tone === "danger" ? "not e-verified within 30 days of filing" : "e-verification is due"}`, body: `Last date ${formatDate(a.due)}.`, link: `/app/trackers/row?e=${e.id}` }] : [];
  });
}

/** Five days before an instalment: one note per coordinator with all of their clients, and one to each client. */
async function advanceTaxReminders(organizationId: string, today: Date) {
  const fy = fyOf(today), next = advanceTax({}, fy, today).next;
  if (!next || today < addDays(next.due, -ADVANCE_DAYS)) return 0;
  const links = await prisma.clientCompliance.findMany({
    where: { item: { code: "ADVTAX" }, client: { organizationId, status: "ACTIVE" } },
    select: { clientId: true, client: { select: { tradeName: true, contacts: { orderBy: { isPrimary: "desc" }, select: { name: true, email: true } } } } },
  });
  if (!links.length) return 0;
  const ids = links.map((l) => l.clientId), key = `advtax:${toIsoDate(next.due)}`;
  const [teams, records, done, org] = await Promise.all([
    teamsOf(organizationId, ids, today),
    prisma.trackerRecord.findMany({ where: { organizationId, register: "advtax", periodKey: String(fy), clientId: { in: ids } }, select: { clientId: true, values: true } }),
    prisma.trackerRecord.findMany({ where: { organizationId, register: "alert", periodKey: key }, select: { clientId: true } }),
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { tradeName: true } }),
  ]);
  const values = new Map(records.map((r) => [r.clientId, valuesOf(r.values)])), sentTo = new Set(done.map((d) => d.clientId));
  const by = new Map<string, string[]>();
  for (const l of links) {
    if (sentTo.has(l.clientId)) continue;
    const x = advanceTax(values.get(l.clientId) ?? {}, fy, today), amount = x.next?.amount ?? 0;
    // Nothing more to pay by this date.
    if (x.estimate && !amount) continue;
    if (!(await claim(organizationId, l.clientId, key, ""))) continue;
    const who = resolveComplianceTeam(teams.get(l.clientId) ?? [], "Income Tax", {}, null).makerId ?? "";
    by.set(who, [...(by.get(who) ?? []), `${l.client.tradeName}${x.estimate ? ` (${inr(amount)})` : " (estimate not entered)"}`]);
    const title = `Advance tax for FY ${yearText(fy)} is due on ${formatDate(next.due)}`;
    const body = x.estimate ? `Amount to pay by this date: ${inr(amount)}. Please share the challan once it is paid.` : "Please speak to us about the amount to pay.";
    await prisma.$transaction((tx) => notifyClientUsers(tx, organizationId, l.clientId, { type: "tracker.advance_tax", title, body, link: "/client" }));
    // By email only when an amount has been worked out, so that no client gets a mail without a figure.
    const contact = l.client.contacts.find((c) => c.email);
    if (x.estimate && contact?.email) {
      await sendMail({ organizationId, to: contact.email, template: "advance-tax", ...notificationEmail({ name: contact.name || l.client.tradeName, firm: org.tradeName, title, body, url: null }) }).catch((e) => console.error("advance tax mail failed", e instanceof Error ? e.message : e));
    }
  }
  for (const [who, names] of by) {
    const shown = names.slice(0, 15).join(", ");
    const note = { type: "tracker.alert", title: `Advance tax due on ${formatDate(next.due)}: ${names.length} client${names.length === 1 ? "" : "s"}`, body: `${shown}${names.length > 15 ? ` and ${names.length - 15} more` : ""}.${who ? "" : " Nobody is allocated to these clients."}`, link: "/app/trackers?tab=itr&reg=advtax" };
    await prisma.$transaction((tx) => (who ? notifyEmployees(tx, organizationId, [who], note) : notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], note)));
  }
  return by.size;
}
