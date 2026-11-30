import "server-only";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { addDays, dateOnly, formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import { can } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { readTableFile, TableFileError } from "@/lib/table-file";
import { findHeaderRow, isRepeatHeader, locate, norm, readDate, readNumber } from "@/lib/domain/sheet-columns";
import { CONVEYANCE_MODES, conveyanceAmount, isOwnVehicle } from "@/lib/domain/conveyance";
import type { SheetPreview, SheetRowCheck } from "@/components/sheet-import";
import type { Cell } from "@/lib/xlsx";
import { audit } from "./audit";
import { notifyEmployees, notifyRoles } from "./notifications";
import { conveyanceClientOptions } from "./claims";

// Conveyance claims from Excel (tracker S.No. 127, 30 Nov 2026): "Download template → fill → upload",
// in the columns of the SSDA conveyance sheet (Date, Name of client, Total run, Commuted home to office,
// KM run for office, Rate per km, Amount, Remark), as well as entering claims one by one (S.No. 104, 113).
// A team member imports their own claims (sent for approval like any claim); an administrator can
// import for anyone (Employee code column) and approve them in the same step.

const COLUMNS = {
  code: ["employee code", "emp code", "employee no", "employee id"],
  date: ["date", "claim date", "date of travel"],
  client: ["name of client", "client", "client name", "place", "where"],
  mode: ["mode", "mode of conveyance", "vehicle"],
  totalRun: ["total run", "total run km", "total km"],
  commute: ["commuted home to office", "comuted home to offce", "home to office", "home office km", "commute"],
  km: ["km run for office", "km for office", "office km", "km"],
  rate: ["rate per km", "rate"],
  amount: ["amount", "fare", "amount rs", "fare amount"],
  remark: ["remark if any", "remark", "remarks", "purpose"],
};

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Template rows in the SSDA conveyance-sheet columns, with an example for the person. */
export async function conveyanceTemplate(ctx: AppContext): Promise<{ rows: Cell[][]; rate: number; admin: boolean }> {
  const [policy, me] = await Promise.all([
    prisma.attendancePolicy.findUnique({ where: { organizationId: ctx.organization.id }, select: { conveyanceRatePerKm: true } }),
    ctx.employee ? prisma.employee.findUnique({ where: { id: ctx.employee.id }, select: { permanentEmployeeCode: true, temporaryEmployeeCode: true, commuteKm: true } }) : null,
  ]);
  const rate = policy ? Number(policy.conveyanceRatePerKm) : 4.5;
  const admin = can(ctx, "payroll.manage");
  const code = me ? me.permanentEmployeeCode ?? me.temporaryEmployeeCode : "";
  const commute = me?.commuteKm ? Number(me.commuteKm) : 0;
  const t = todayDateOnly(ctx.organization.timezone);
  const head = [...(admin ? ["Employee code"] : []), "Date *", "Name of client", "Mode", "Total run (km)", "Commuted home to office (km)", "KM run for office", "Rate per km", "Amount (₹)", "Remark if any"];
  const example = (d: Date, client: string, mode: string, total: number | null, amount: number | null, remark: string) => {
    const own = isOwnVehicle(mode);
    const km = own && total !== null ? Math.max(0, total - commute) : null;
    return [...(admin ? [code ?? ""] : []), d, client, mode, own ? total : null, own ? commute : null, km, own ? rate : null, own ? Math.round((km ?? 0) * rate * 100) / 100 : amount, remark];
  };
  return {
    rate, admin,
    rows: [head, example(addDays(t, -2), "Client name as in the ERP", "Bike (own)", commute + 30, null, "Example — delete this row"), example(addDays(t, -1), "GST office", "Metro", null, 60, "Example — delete this row")],
  };
}

type Planned = {
  row: number; employeeId: string; name: string; claimDate: string; clientId: string | null; place: string | null; mode: string;
  km: number | null; totalRunKm: number | null; commuteKm: number | null; ratePerKm: number | null; amount: number; remark: string | null;
};

async function analyse(ctx: AppContext, file: File): Promise<{ preview: SheetPreview; planned: Planned[] }> {
  let raw;
  try {
    raw = await readTableFile(file, { what: "conveyance", preferSheet: /convey/i });
  } catch (e) {
    if (e instanceof TableFileError) throw new BusinessRuleError(e.message);
    throw e;
  }
  const cells = raw.map((r) => r.cells);
  const h = findHeaderRow(cells, COLUMNS, 3);
  if (h < 0) throw new BusinessRuleError("The headings were not found. Use the template: Date, Name of client, Total run, Commuted home to office, Rate per km, Amount, Remark.");
  const header = cells[h];
  const col = locate(header, COLUMNS);
  if (col.date < 0) throw new BusinessRuleError("Add the Date column.");
  if (col.amount < 0 && col.totalRun < 0 && col.km < 0) throw new BusinessRuleError("Add the Amount column (or Total run / KM run for office).");

  const admin = can(ctx, "payroll.manage");
  if (!admin && !ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const tz = ctx.organization.timezone;
  const today = todayDateOnly(tz);
  const oldest = addDays(today, admin ? -366 : -62);
  const [policy, employees, mineOptions, allClients] = await Promise.all([
    prisma.attendancePolicy.findUnique({ where: { organizationId: ctx.organization.id }, select: { conveyanceRatePerKm: true } }),
    prisma.employee.findMany({ where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED" }, select: { id: true, firstName: true, lastName: true, permanentEmployeeCode: true, temporaryEmployeeCode: true, commuteKm: true } }),
    conveyanceClientOptions(ctx),
    prisma.client.findMany({ where: { organizationId: ctx.organization.id }, select: { id: true, tradeName: true } }),
  ]);
  const firmRate = policy ? Number(policy.conveyanceRatePerKm) : 4.5;
  const nm = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
  const codeKey = (c: string) => c.trim().toLowerCase().replace(/^0+(?=\d)/, "");
  const byCode = new Map<string, (typeof employees)[number]>();
  for (const e of employees) for (const c of [e.permanentEmployeeCode, e.temporaryEmployeeCode]) if (c) byCode.set(codeKey(c), e);
  const me = employees.find((e) => e.id === ctx.employee?.id);
  const clientByName = new Map(allClients.map((c) => [norm(c.tradeName), c]));
  const allowedClient = new Set(mineOptions.map((o) => o.value));
  const rows: SheetRowCheck[] = [];
  const planned: Planned[] = [];

  // Existing claims in the period, to skip rows already claimed (same person, day, place and amount).
  const existing = await prisma.conveyanceClaim.findMany({
    where: { organizationId: ctx.organization.id, status: { not: "CANCELLED" }, claimDate: { gte: oldest } },
    select: { employeeId: true, claimDate: true, clientId: true, place: true, amount: true },
  });
  const dupKey = (emp: string, iso: string, where: string, amount: number) => `${emp}|${iso}|${where.toLowerCase()}|${amount.toFixed(2)}`;
  const taken = new Set(existing.map((x) => dupKey(x.employeeId, toIsoDate(x.claimDate), x.clientId ?? x.place ?? "", Number(x.amount))));

  for (const r of raw.slice(h + 1)) {
    if (isRepeatHeader(r.cells, header)) continue;
    const v = (i: number) => (i >= 0 ? (r.cells[i] ?? "").trim() : "");
    const dateRaw = v(col.date);
    if (!dateRaw) continue; // totals, titles, blank lines
    const iso = readDate(dateRaw);
    const clientText = v(col.client);
    const who0 = col.code >= 0 && admin ? v(col.code) : "";
    const err = (who: string, message: string) => rows.push({ row: r.n, who, detail: `${dateRaw} · ${clientText || "—"}`, outcome: "error", message });
    if (!iso) { err(who0, `"${dateRaw}" is not a date (use DD-MM-YYYY)`); continue; }
    if (/example/i.test(v(col.remark))) { rows.push({ row: r.n, who: who0, detail: `${dateRaw} · ${clientText}`, outcome: "skip", message: "Example row" }); continue; }
    // Whose claim: an administrator may name anyone by code; everyone else claims for themselves.
    let emp = me;
    if (admin && who0) {
      emp = byCode.get(codeKey(who0));
      if (!emp) { err(who0, `No team member with code ${who0}`); continue; }
    } else if (!admin && col.code >= 0 && v(col.code) && me && ![me.permanentEmployeeCode, me.temporaryEmployeeCode].some((c) => c && codeKey(c) === codeKey(v(col.code)))) {
      err(v(col.code), "You can import only your own claims"); continue;
    }
    if (!emp) { err(who0, admin ? "Fill the Employee code" : "Your login is not linked to a staff record"); continue; }
    const who = nm(emp);
    const day = dateOnly(iso);
    if (day > today) { err(who, "The date is in the future"); continue; }
    if (day < oldest) { err(who, admin ? "More than a year back" : "Claims can be made for at most two months back"); continue; }
    if (!clientText) { err(who, "Fill the Name of client (or the place travelled to)"); continue; }
    const client = clientByName.get(norm(clientText)) ?? null;
    if (client && !admin && !allowedClient.has(client.id)) { err(who, `${client.tradeName} is not one of your clients — write the place instead`); continue; }
    const totalRun = readNumber(v(col.totalRun));
    const commuteCell = readNumber(v(col.commute));
    const kmCell = readNumber(v(col.km));
    const rateCell = readNumber(v(col.rate));
    const amountCell = readNumber(v(col.amount));
    if ([totalRun, commuteCell, kmCell, rateCell, amountCell].some((x) => x !== null && (Number.isNaN(x) || x < 0))) { err(who, "A km / rate / amount is not a number"); continue; }
    const modeText = v(col.mode);
    const mode = CONVEYANCE_MODES.find((m) => norm(m) === norm(modeText)) ?? (/car/i.test(modeText) ? "Car (own)" : /bike|scooty|two|own/i.test(modeText) ? "Bike (own)" : /metro/i.test(modeText) ? "Metro" : /bus/i.test(modeText) ? "Bus" : /auto|rick/i.test(modeText) ? "Auto / rickshaw" : /cab|uber|ola|rapido|taxi/i.test(modeText) ? "Rapido / cab" : modeText ? "Others" : totalRun !== null || kmCell !== null ? "Bike (own)" : "Others");
    let planRow: Planned;
    if (isOwnVehicle(mode) && (totalRun !== null || kmCell !== null)) {
      const rate = rateCell ?? firmRate;
      const commute = commuteCell ?? (totalRun !== null ? (emp.commuteKm ? Number(emp.commuteKm) : 0) : 0);
      const total = totalRun ?? (kmCell ?? 0) + commute;
      if (commute > total) { err(who, "Home ↔ office km is more than the total run"); continue; }
      const calc = conveyanceAmount(total, commute, rate);
      if (calc.amount <= 0) { err(who, "Nothing to claim: km for office is 0"); continue; }
      planRow = { row: r.n, employeeId: emp.id, name: who, claimDate: iso, clientId: client?.id ?? null, place: client ? null : clientText, mode, km: calc.km, totalRunKm: total, commuteKm: commute, ratePerKm: rate, amount: calc.amount, remark: v(col.remark) || null };
      const note = amountCell !== null && Math.abs(amountCell - calc.amount) >= 1 ? `Ready — amount worked out as ${inr(calc.amount)} (sheet says ${inr(amountCell)})` : undefined;
      rows.push({ row: r.n, who, detail: `${formatDate(day)} · ${clientText} · ${total} − ${commute} = ${calc.km} km × ₹${rate} = ${inr(calc.amount)}`, outcome: "ready", message: note });
    } else {
      if (amountCell === null || amountCell <= 0) { err(who, "Fill the Amount (fare paid)"); continue; }
      planRow = { row: r.n, employeeId: emp.id, name: who, claimDate: iso, clientId: client?.id ?? null, place: client ? null : clientText, mode, km: kmCell, totalRunKm: null, commuteKm: null, ratePerKm: null, amount: amountCell, remark: v(col.remark) || null };
      rows.push({ row: r.n, who, detail: `${formatDate(day)} · ${clientText} · ${mode} · ${inr(amountCell)}`, outcome: "ready" });
    }
    const key = dupKey(emp.id, iso, planRow.clientId ?? planRow.place ?? "", planRow.amount);
    if (taken.has(key)) { rows[rows.length - 1] = { ...rows[rows.length - 1], outcome: "skip", message: "Already claimed (same day, place and amount)" }; continue; }
    taken.add(key);
    planned.push(planRow);
  }
  if (!rows.length) throw new BusinessRuleError("No claim rows were found under the headings.");
  return { preview: { rows, ready: planned.length, errors: rows.filter((x) => x.outcome === "error").length, skipped: rows.filter((x) => x.outcome === "skip").length }, planned };
}

export const previewConveyanceImport = async (ctx: AppContext, file: File) => (await analyse(ctx, file)).preview;

/** Saves the ready rows. Administrators may approve them at once; others send them for approval. */
export async function runConveyanceImport(ctx: AppContext, file: File, approve: boolean) {
  const { planned } = await analyse(ctx, file);
  if (!planned.length) throw new BusinessRuleError("No row is ready to import.");
  const admin = can(ctx, "payroll.manage");
  const approveNow = approve && admin;
  await prisma.$transaction(async (tx) => {
    for (const p of planned) {
      const ownApproval = p.employeeId === ctx.employee?.id && ctx.role !== "OWNER";
      await tx.conveyanceClaim.create({
        data: {
          organizationId: ctx.organization.id, employeeId: p.employeeId, claimDate: dateOnly(p.claimDate), clientId: p.clientId, place: p.place, mode: p.mode,
          km: p.km, totalRunKm: p.totalRunKm, commuteKm: p.commuteKm, ratePerKm: p.ratePerKm, amount: p.amount, remark: p.remark, purpose: "Imported from Excel",
          ...(approveNow && !ownApproval ? { status: "APPROVED", decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: "Approved on import" } : {}),
        },
      });
    }
    await audit(tx, ctx, "conveyance.imported", "organization", ctx.organization.id, { count: planned.length, approved: approveNow });
    const total = planned.reduce((t, p) => t + p.amount, 0);
    const people = [...new Set(planned.map((p) => p.employeeId))];
    if (approveNow) {
      for (const id of people.filter((x) => x !== ctx.employee?.id)) {
        const mine = planned.filter((p) => p.employeeId === id);
        await notifyEmployees(tx, ctx.organization.id, [id], { type: "conveyance.decided", title: `${mine.length} conveyance claim${mine.length === 1 ? "" : "s"} added and approved: ${inr(mine.reduce((t, p) => t + p.amount, 0))}`, body: "Paid with that month's salary.", link: "/app/payroll?tab=conveyance" });
      }
    } else {
      await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], {
        type: "conveyance.claimed",
        title: `${planned.length} conveyance claim${planned.length === 1 ? "" : "s"} imported${people.length === 1 ? ` by ${planned[0].name}` : ""}: ${inr(total)}`,
        body: "Waiting for approval.",
        link: "/app/notifications?tab=requests",
      }, ctx.user.id);
    }
  });
  return { saved: planned.length, approved: approveNow, total: planned.reduce((t, p) => t + p.amount, 0) };
}
