import { BirthdayCard } from "@/components/birthday-card";
import { dateOnly, formatDate } from "@/lib/dates";
import { upcomingBirthdays } from "@/lib/services/birthdays";
import type { AppContext } from "@/lib/session";
import { landingPath } from "@/lib/permissions";
import { sendBirthdayWishAction } from "./birthday-actions";

/** Colleagues' birthdays of the coming week; nothing at all when there are none. */
export async function BirthdaysThisWeek({ ctx }: { ctx: AppContext }) {
  const people = await upcomingBirthdays(ctx);
  if (!people.length) return null;
  return <BirthdayCard people={people.map(({ date, ...p }) => ({ ...p, dateText: formatDate(dateOnly(date)) }))} wish={sendBirthdayWishAction} />;
}

/** The same card for people without a dashboard, on the page they land on after signing in. */
export function BirthdaysOnLanding({ ctx, page }: { ctx: AppContext; page: string }) {
  return landingPath(ctx) === page ? <BirthdaysThisWeek ctx={ctx} /> : null;
}
