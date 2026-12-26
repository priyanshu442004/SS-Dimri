import { describe, expect, it } from "vitest";
import { dateOnly } from "@/lib/dates";
import { eodProblems, givesReason } from "@/lib/domain/daily-plan";
import { balanceOf, bucketOf, clientReminderDue, daysOutstanding, dueSum, fillTemplate, followUpDue, mapInvoiceHeaders, promiseMissed, readDate, readInvoiceRow, shareReceipt } from "@/lib/domain/debtors";
import { checkState } from "@/lib/domain/plan-checks";
import { fullOrder, LAST, moveTo, type OrderItem } from "@/lib/domain/task-order";

// Client feedback of 21–23 Dec 2026: debtors, one number for every piece of work, two checks a day, reasons in the EOD.

const d = dateOnly;

describe("debtors: balance and ageing", () => {
  it("balance is the amount less what came in and the TDS, without rounding noise", () => {
    expect(balanceOf({ amount: 11800, received: 10620, tds: 1180 })).toBe(0);
    expect(balanceOf({ amount: 0.3, received: 0.1, tds: 0.1 })).toBe(0.1);
    expect(dueSum({ amount: "500.50", receivedAmount: "100", tdsAmount: null })).toBe(400.5);
    expect(dueSum(undefined)).toBe(0);
  });
  it("puts each invoice in its age", () => {
    expect([0, 30, 31, 60, 61, 90, 91].map(bucketOf)).toEqual(["0-30", "0-30", "31-60", "31-60", "61-90", "61-90", "90+"]);
    expect(daysOutstanding(d("2026-11-24"), d("2026-12-24"))).toBe(30);
  });
  it("one receipt pays the oldest invoices first; too much is refused by the rest", () => {
    const r = shareReceipt([{ id: "a", balance: 1000 }, { id: "b", balance: 500 }], 1200, 100);
    expect(r.left).toBe(0);
    expect(r.shares.reduce((s, x) => s + x.amount, 0)).toBe(1200);
    expect(r.shares.reduce((s, x) => s + x.tds, 0)).toBe(100);
    expect(r.shares.filter((x) => x.id === "a").reduce((s, x) => s + x.amount + x.tds, 0)).toBe(1000);
    expect(shareReceipt([{ id: "a", balance: 1000 }], 1100, 0).left).toBe(100);
  });
});

describe("debtors: follow-up, promise, reminder", () => {
  const today = d("2026-12-24");
  it("is due on the day and after it, only while money is owed", () => {
    expect(followUpDue({ balance: 10, nextFollowUpOn: today, promisedOn: null }, today)).toBe(true);
    expect(followUpDue({ balance: 10, nextFollowUpOn: d("2026-12-25"), promisedOn: null }, today)).toBe(false);
    expect(followUpDue({ balance: 0, nextFollowUpOn: today, promisedOn: null }, today)).toBe(false);
  });
  it("a promise is missed the day after", () => {
    expect(promiseMissed({ balance: 10, nextFollowUpOn: null, promisedOn: today }, today)).toBe(false);
    expect(promiseMissed({ balance: 10, nextFollowUpOn: null, promisedOn: d("2026-12-23") }, today)).toBe(true);
  });
  it("the ERP writes to the client only when allowed, past the due date, not during a promise, not too often", () => {
    const v = { autoRemind: true, everyDays: 7, lastOn: null, promisedOn: null, oldestDue: d("2026-12-01") };
    expect(clientReminderDue(v, today)).toBe(true);
    expect(clientReminderDue({ ...v, autoRemind: false }, today)).toBe(false);
    expect(clientReminderDue({ ...v, promisedOn: d("2026-12-26") }, today)).toBe(false);
    expect(clientReminderDue({ ...v, lastOn: d("2026-12-20") }, today)).toBe(false);
    expect(clientReminderDue({ ...v, lastOn: d("2026-12-17") }, today)).toBe(true);
    expect(clientReminderDue({ ...v, oldestDue: today }, today)).toBe(false);
  });
  it("fills the wording", () => {
    expect(fillTemplate("Dear {client}, {amount} {other}", { client: "Alpha", amount: "₹5", invoices: "", date: "", firm: "" })).toBe("Dear Alpha, ₹5 {other}");
  });
});

describe("debtors: Excel import", () => {
  it("reads dates as written in India and as Excel numbers", () => {
    expect(readDate("05-12-2026")).toBe("2026-12-05");
    expect(readDate("5 Dec 2026")).toBe("2026-12-05");
    expect(readDate("46361")).toBe("2026-12-05");
    expect(readDate("31-02-2026")).toBeNull();
    expect(readDate("")).toBeUndefined();
  });
  it("reads a row, skips totals and refuses more money than the invoice", () => {
    const map = mapInvoiceHeaders(["Client", "Invoice no.", "Invoice date", "Invoice amount", "Amount received", "TDS"])!;
    expect(readInvoiceRow(["Alpha", "INV-1", "01-12-2026", "₹ 1,000", "400", "100"], map)).toMatchObject({ row: { client: "Alpha", amount: 1000, received: 400, tds: 100, date: "2026-12-01" } });
    expect(readInvoiceRow(["Total", "", "", "1000"], map)).toEqual({ skip: true });
    expect(readInvoiceRow(["Alpha", "INV-1", "01-12-2026", "100", "90", "20"], map)).toHaveProperty("errors");
  });
});

const item = (taskId: string, sequence: number | null, o: Partial<OrderItem> = {}): OrderItem => ({ taskId, sequence, isAsap: false, priority: "MEDIUM", dueAt: null, assignedAt: new Date("2026-12-23T10:00:00Z"), ...o });
describe("a number for every piece of work", () => {
  it("numbers everything: placed work, then by priority, compliance nobody placed last", () => {
    expect(fullOrder([item("comp", null, { later: true, priority: "HIGH" }), item("plain", null), item("one", 1), item("urgent", null, { isAsap: true })]).map((t) => t.taskId)).toEqual(["urgent", "one", "plain", "comp"]);
  });
  const after = (list: OrderItem[], key: string, at: number | null) => {
    const places = new Map(moveTo(list, key, at).map((p) => [p.key, p.place]));
    return fullOrder(list.map((i) => ({ ...i, sequence: places.get(i.taskId) ?? i.sequence }))).map((t) => t.taskId);
  };
  it("moves one to a place and keeps the others in order", () => {
    const list = [item("a", 1), item("b", 2), item("c", 3)];
    expect(after(list, "c", 1)).toEqual(["c", "a", "b"]);
    expect(after(list, "a", LAST)).toEqual(["b", "c", "a"]);
  });
  it("a compliance task can be put first without writing a place on hundreds of others", () => {
    const list = [item("a", 1), ...Array.from({ length: 300 }, (_, n) => item(`c${String(n).padStart(3, "0")}`, null, { later: true }))];
    expect(moveTo(list, "c200", 1)).toHaveLength(2);
    expect(after(list, "c200", 1).slice(0, 3)).toEqual(["c200", "a", "c000"]);
  });
});

describe("two checks a day", () => {
  const t = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00+05:30`);
  const v = { checkAt: t("14:00"), timeIn: t("09:30"), timeOut: null, sentAt: null, now: t("14:05") };
  it("knows who has, who has not and who need not", () => {
    expect(checkState(v)).toBe("MISSING");
    expect(checkState({ ...v, now: t("13:30") })).toBe("WAITING");
    expect(checkState({ ...v, sentAt: t("13:45") })).toBe("SENT");
    expect(checkState({ ...v, sentAt: t("14:30") })).toBe("LATE");
    expect(checkState({ ...v, timeIn: null })).toBe("NOT_NEEDED");
    expect(checkState({ ...v, timeOut: t("13:00") })).toBe("NOT_NEEDED");
    expect(checkState({ ...v, timeIn: t("14:20"), sentAt: t("14:40") })).toBe("SENT");
  });
});

describe("a reason for every pending line", () => {
  it("refuses empty words", () => {
    for (const s of [null, "", "  ", "-", "...", "pending", "Not done", "NA", "Carried forward."]) expect(givesReason(s), String(s)).toBe(false);
    for (const s of ["Bank statement awaited", "client ne nahi bheja", "बैंक स्टेटमेंट नहीं मिला"]) expect(givesReason(s), s).toBe(true);
  });
  it("stops the EOD for every line without one", () => {
    expect(eodProblems([{ task: "GST", status: "DONE", reason: null }, { task: "TDS", status: "PENDING", reason: "pending" }, { task: "ROC", status: "CARRIED_FORWARD", reason: null }])).toHaveLength(2);
    expect(eodProblems([{ task: "TDS", status: "CARRIED_FORWARD", reason: "Data awaited from client: challan" }])).toEqual([]);
  });
});
