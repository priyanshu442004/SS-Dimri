import { CalendarPlus, Download, Repeat } from "lucide-react";
import { ActionButton } from "@/components/action-button";
import { Badge, Card } from "@/components/ui";
import { dateOnly, isoDateInTz, toIsoDate } from "@/lib/dates";
import { isSunday, nextOccurrence } from "@/lib/domain/fixed-holidays";
import { can } from "@/lib/permissions";
import { holidayCalendar } from "@/lib/services/holidays";
import type { AppContext } from "@/lib/session";
import { addHolidayAction, removeFixedHolidayAction, removeHolidayAction, repeatHolidayAction, uploadHolidaysAction } from "./actions";
import { HolidayForm, HolidayUploadForm } from "./forms";

const long = (iso: string) => dateOnly(iso).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The firm's holiday calendar: everyone sees it (Attendance → Holidays); administrators also upload and change it. */
export async function HolidayCalendar({ ctx }: { ctx: AppContext }) {
  const today = isoDateInTz(new Date(), ctx.organization.timezone);
  const { year, byYear, fixed } = await holidayCalendar(ctx.organization.id, today);
  const manage = can(ctx, "org.manage") && !ctx.viewOnly;
  const yearly = new Set(fixed.map((f) => `${f.month}-${f.day}`));
  const years = [...new Set([year, year + 1, ...byYear.keys()])].sort();
  return (
    <div className={manage ? "grid items-start gap-6 lg:grid-cols-2" : "max-w-2xl space-y-6"}>
      <div className="space-y-6">
        <Card title="Holiday calendar">
          <p className="mb-3 text-xs text-muted">Every Sunday is off. On a holiday nobody is marked absent and no morning plan or EOD is asked; a holiday inside a continuous leave counts as leave (rule 10).</p>
          {years.map((y) => {
            const rows = byYear.get(y) ?? [];
            return (
              <details key={y} open={y <= year + 1} className="mb-3 rounded-lg border border-line p-3">
                <summary className="cursor-pointer text-sm font-medium">{y} <span className="font-normal text-muted">({rows.length} holiday{rows.length === 1 ? "" : "s"})</span></summary>
                <ul className="mt-2 divide-y divide-line text-sm">
                  {rows.map((h) => {
                    const iso = toIsoDate(h.holidayDate);
                    const repeats = yearly.has(`${h.holidayDate.getUTCMonth() + 1}-${h.holidayDate.getUTCDate()}`);
                    return (
                      <li key={h.id} className={`flex flex-wrap items-center justify-between gap-2 py-1.5 ${iso < today ? "text-muted" : ""}`}>
                        <span><span className="font-medium">{long(iso)}</span> · {h.name} {repeats && <Badge tone="info">Every year</Badge>}</span>
                        {manage && (
                          <span className="flex gap-1">
                            {!repeats && <ActionButton variant="ghost" action={repeatHolidayAction.bind(null, h.id)} confirm={`Make ${h.name} a holiday on this same date every year? Use this only for holidays whose date does not change (not Holi, Diwali …).`}>Repeat yearly</ActionButton>}
                            <ActionButton variant="ghost" action={removeHolidayAction.bind(null, h.id)} confirm={repeats ? `Remove ${h.name} for ${y} only? The office works that day; the other years stay a holiday.` : `Remove ${h.name}?`}>Remove</ActionButton>
                          </span>
                        )}
                      </li>
                    );
                  })}
                  {rows.length === 0 && <li className="py-1.5 text-muted">No holidays for {y} yet.</li>}
                </ul>
              </details>
            );
          })}
        </Card>
      </div>
      <div className="space-y-6">
        {manage && (
          <Card title="Upload the year's calendar" icon={<CalendarPlus />} actions={<a href="/app/settings/holidays-template" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"><Download className="size-3.5" aria-hidden /> Excel template</a>}>
            <HolidayUploadForm action={uploadHolidaysAction} today={today} />
            <div className="mt-5 border-t border-line pt-4">
              <p className="mb-2 text-sm font-medium">Or add one holiday</p>
              <HolidayForm action={addHolidayAction} />
            </div>
          </Card>
        )}
        <Card title="Fixed holidays (every year)" icon={<Repeat />}>
          <p className="mb-3 text-xs text-muted">These come back on the same date every year by themselves, even when the uploaded calendar does not list them.</p>
          <ul className="divide-y divide-line text-sm">
            <li className="py-1.5"><span className="font-medium">Every Sunday</span> · weekly off</li>
            {fixed.map((f) => {
              const next = nextOccurrence(f, today);
              const label = dateOnly(`2024-${String(f.month).padStart(2, "0")}-${String(f.day).padStart(2, "0")}`).toLocaleDateString("en-IN", { day: "numeric", month: "long", timeZone: "UTC" });
              const off = f.skippedYears.filter((y) => y >= year).sort();
              return (
                <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span>
                    <span className="font-medium">{label}</span> · {f.name}
                    <span className="block text-xs text-muted">{next && <>Next: {long(next)}{isSunday(next) && " (already off)"}</>}{off.length > 0 && <> · office works in {off.join(", ")}</>}</span>
                  </span>
                  {manage && <ActionButton variant="ghost" action={removeFixedHolidayAction.bind(null, f.id)} confirm={`Stop repeating ${f.name} every year? Dates in your uploaded calendar stay.`}>Stop repeating</ActionButton>}
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
    </div>
  );
}
