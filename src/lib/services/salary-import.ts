import "server-only";
import { prisma } from "@/lib/db";
import { BusinessRuleError } from "@/lib/actions";
import { addDays, dateOnly, formatDate, todayDateOnly, toIsoDate } from "@/lib/dates";
import type { AppContext } from "@/lib/session";
import { readTableFile, TableFileError } from "@/lib/table-file";
import { findHeaderRow, locate, readDate, readNumber } from "@/lib/domain/sheet-columns";
import type { SheetPreview, SheetRowCheck } from "@/components/sheet-import";
import type { Cell } from "@/lib/xlsx";
import { salaryOverview, salaryScope, setSalary } from "./payroll";

// Salary increments in bulk (tracker S.No. 103, reopened 28 Nov 2026): download a template with
// everyone's current salary, fill the new salary (or the increase in % or ₹) and the effective date,
// upload, check every row, import. Each row goes through the same "Change salary" as the Salaries tab
// (history kept, "was ₹…", the person notified).

const COLUMNS = {
  code: ["employee code", "emp code", "employee no", "employee id", "code"],
  name: ["employee name", "name", "team member"],
  newSalary: ["new monthly salary", "new salary", "revised salary", "salary after increment"],
  percent: ["increment %", "increase %", "increment in %", "hike %"],
  amount: ["increment ₹", "increment amount", "increase ₹", "increment in ₹", "increment"],
  effective: ["effective from", "effective date", "w e f", "with effect from", "from date"],
  allowance: ["fixed allowance", "allowance"],
  note: ["note", "remark", "remarks"],
};

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** The template: everyone this member may change, with the current salary filled in. */
export async function salaryTemplateRows(ctx: AppContext): Promise<Cell[][]> {
  const rows = await salaryOverview(ctx);
  const t = todayDateOnly(ctx.organization.timezone);
  const firstOfNext = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 1));
  return [
    ["Employee code *", "Employee name", "Current monthly salary", "New monthly salary", "Increment %", "Increment ₹", "Effective from *", "Fixed allowance", "Note"],
    ...rows.map((r) => [r.code, r.name, r.current?.monthly ?? null, null, null, null, firstOfNext, r.current?.allowance || null, null]),
  ];
}

type Planned = { row: number; employeeId: string; name: string; data: Parameters<typeof setSalary>[1] };

async function analyse(ctx: AppContext, file: File): Promise<{ preview: SheetPreview; planned: Planned[] }> {
  let raw;
  try {
    raw = await readTableFile(file, { what: "salary", preferSheet: /salar|increment/i });
  } catch (e) {
    if (e instanceof TableFileError) throw new BusinessRuleError(e.message);
    throw e;
  }
  const cells = raw.map((r) => r.cells);
  const h = findHeaderRow(cells, COLUMNS, 3);
  if (h < 0) throw new BusinessRuleError("The headings were not found. Use the template: Employee code, New monthly salary (or Increment % / ₹), Effective from.");
  const col = locate(cells[h], COLUMNS);
  if (col.code < 0 && col.name < 0) throw new BusinessRuleError("Add the Employee code column (or Employee name).");
  if (col.effective < 0) throw new BusinessRuleError("Add the Effective from column.");
  if (col.newSalary < 0 && col.percent < 0 && col.amount < 0) throw new BusinessRuleError("Add the New monthly salary column (or Increment % / Increment ₹).");

  const scope = await salaryScope(ctx);
  const employees = await prisma.employee.findMany({
    where: { organizationId: ctx.organization.id, approvalStatus: "APPROVED", employmentStatus: { not: "EXITED" } },
    select: { id: true, firstName: true, lastName: true, permanentEmployeeCode: true, temporaryEmployeeCode: true, salaryRecords: { orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }], select: { effectiveFrom: true, agreedSalary: true, salaryPeriod: true } } },
  });
  const nm = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
  const byCode = new Map<string, (typeof employees)[number]>();
  for (const e of employees) for (const c of [e.permanentEmployeeCode, e.temporaryEmployeeCode]) if (c) byCode.set(c.trim().toLowerCase().replace(/^0+(?=\d)/, ""), e);
  const today = todayDateOnly(ctx.organization.timezone);
  const rows: SheetRowCheck[] = [];
  const planned: Planned[] = [];
  const seen = new Set<string>();

  for (const r of raw.slice(h + 1)) {
    const v = (i: number) => (i >= 0 ? (r.cells[i] ?? "").trim() : "");
    const code = v(col.code);
    const name = v(col.name);
    const newSalary = readNumber(v(col.newSalary));
    const pct = readNumber(v(col.percent));
    const amt = readNumber(v(col.amount));
    if (!code && !name) continue;
    if (newSalary === null && pct === null && amt === null) { rows.push({ row: r.n, who: name || code, detail: "—", outcome: "skip", message: "No new salary or increment: not changed" }); continue; }
    const check = (message: string) => rows.push({ row: r.n, who: name || code, detail: [newSalary !== null && `New ${v(col.newSalary)}`, pct !== null && `+${v(col.percent)}%`, amt !== null && `+₹${v(col.amount)}`].filter(Boolean).join(" · ") || "—", outcome: "error", message });
    const emp = code ? byCode.get(code.toLowerCase().replace(/^0+(?=\d)/, "")) : employees.filter((e) => nm(e).toLowerCase() === name.toLowerCase()).length === 1 ? employees.find((e) => nm(e).toLowerCase() === name.toLowerCase()) : undefined;
    if (!emp) { check(code ? `No current team member with code ${code}` : `"${name}" not found (or more than one): add the employee code`); continue; }
    if (scope !== "ALL" && !scope.includes(emp.id)) { check("Not in your team: you cannot change this salary"); continue; }
    if (emp.id === ctx.employee?.id && ctx.role !== "OWNER") { check("You cannot change your own salary"); continue; }
    if ([newSalary, pct, amt].some((x) => x !== null && Number.isNaN(x))) { check("Not a number"); continue; }
    const effective = readDate(v(col.effective));
    if (!effective) { check(`Effective from "${v(col.effective) || "(blank)"}" is not a date (use DD-MM-YYYY)`); continue; }
    if (dateOnly(effective) < addDays(today, -400)) { check("Effective date is more than a year back"); continue; }
    if (seen.has(`${emp.id}|${effective}`)) { check("Same person and date twice in the file"); continue; }
    seen.add(`${emp.id}|${effective}`);
    const base = emp.salaryRecords.find((s) => s.effectiveFrom <= dateOnly(effective));
    if (emp.salaryRecords.some((s) => toIsoDate(s.effectiveFrom) === effective)) { check(`A salary from ${formatDate(dateOnly(effective))} already exists: correct it on the Salaries tab`); continue; }
    const current = base ? Number(base.agreedSalary) / (base.salaryPeriod === "ANNUAL" ? 12 : 1) : null;
    let next: number;
    let change: "set" | "percent" | "amount";
    if (newSalary !== null) { change = "set"; next = newSalary; }
    else if (!base) { check("No salary yet to increase: fill the New monthly salary"); continue; }
    else if (pct !== null) { change = "percent"; next = current! * (1 + pct / 100); }
    else { change = "amount"; next = current! + amt!; }
    next = Math.round(next * 100) / 100;
    if (next <= 0) { check("The new salary must be more than zero"); continue; }
    if (change === "set" && newSalary! > 10_000_000) { check("Salary too large — enter the monthly figure"); continue; }
    const allowance = readNumber(v(col.allowance));
    if (allowance !== null && (Number.isNaN(allowance) || allowance < 0)) { check("Fixed allowance is not a number"); continue; }
    const diff = current !== null ? next - current : null;
    rows.push({
      row: r.n, who: nm(emp),
      detail: `${current !== null ? `${inr(current)} → ` : ""}${inr(next)}${diff !== null && current ? ` (${diff >= 0 ? "+" : ""}${inr(diff)}, ${Math.round((diff / current) * 1000) / 10}%)` : ""} from ${formatDate(dateOnly(effective))}`,
      outcome: "ready",
    });
    planned.push({
      row: r.n, employeeId: emp.id, name: nm(emp),
      data: {
        employeeId: emp.id, change, salaryPeriod: "MONTHLY", effectiveFrom: effective,
        ...(change === "set" ? { agreedSalary: newSalary! } : change === "percent" ? { increasePercent: pct! } : { increaseAmount: amt! }),
        ...(allowance !== null ? { fixedAllowance: allowance } : {}),
        incrementNotes: v(col.note) || "Imported from Excel",
      },
    });
  }
  if (!rows.length) throw new BusinessRuleError("No rows were found under the headings.");
  return { preview: { rows, ready: planned.length, errors: rows.filter((x) => x.outcome === "error").length, skipped: rows.filter((x) => x.outcome === "skip").length }, planned };
}

export const previewSalaryImport = async (ctx: AppContext, file: File) => (await analyse(ctx, file)).preview;

/** Saves every ready row through setSalary (one at a time: one failure does not stop the rest). */
export async function runSalaryImport(ctx: AppContext, file: File) {
  const { planned } = await analyse(ctx, file);
  const failures: { row: number; message: string }[] = [];
  let saved = 0;
  for (const p of planned) {
    try {
      await setSalary(ctx, p.data);
      saved++;
    } catch (e) {
      failures.push({ row: p.row, message: `${p.name}: ${e instanceof BusinessRuleError ? e.message : "could not be saved"}` });
      if (!(e instanceof BusinessRuleError)) console.error("salary import row failed", e instanceof Error ? e.message : e);
    }
  }
  return { saved, failures };
}
