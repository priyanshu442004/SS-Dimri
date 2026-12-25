import { NextResponse } from "next/server";
import { dateOnly, isoDateInTz } from "@/lib/dates";
import { NATIONAL_HOLIDAYS, dateInYear } from "@/lib/domain/fixed-holidays";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { xlsxResponse } from "@/lib/xlsx";

/** Holiday calendar template: the firm's "ERP Import" layout, for next year, with the national holidays filled in. */
export async function GET() {
  const ctx = await getContext();
  if (!ctx || ctx.mustChangePassword || ctx.access.state === "locked" || !can(ctx, "org.manage")) return new NextResponse("Not found", { status: 404 });
  const year = Number(isoDateInTz(new Date(), ctx.organization.timezone).slice(0, 4)) + 1;
  const rows = NATIONAL_HOLIDAYS.map((h) => {
    const d = dateOnly(dateInYear(h.month, h.day, year)!);
    return [d, h.name, d.toLocaleDateString("en-IN", { weekday: "long", timeZone: "UTC" }), year, "Full Day", ""];
  });
  return xlsxResponse(`holiday-calendar-${year}.xlsx`, [
    { name: "ERP Import", rows: [["Date", "Holiday Name", "Day", "Year", "Holiday Type", "Remark"], ...rows], widths: [14, 32, 14, 8, 16, 40] },
    {
      name: "Instructions", widths: [18, 110],
      rows: [
        ["Column", "How to fill"],
        ["Date", "DD-MM-YYYY. One row per holiday."],
        ["Holiday Name", "As everyone should see it, e.g. Holi."],
        ["Day, Year", "Optional, for reading only."],
        ["Holiday Type", "Full Day (or blank) = office closed. Working = a festival on which the office is open: it is not a holiday, even if it is a yearly fixed holiday."],
        ["Remark", "Optional."],
        ["", "The upload replaces the holidays of the years in this file. Fixed yearly holidays (26 January, 15 August …) stay even if you leave them out."],
      ],
    },
  ]);
}
