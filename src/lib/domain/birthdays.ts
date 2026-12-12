// Birthday dates, worked out on calendar days ("YYYY-MM-DD") so no time zone can shift them.

/** Colleagues see a birthday from six days before it up to the day itself (client, 12 Dec 2026: 10 Dec shows from 4 Dec). */
export const BIRTHDAY_NOTICE_DAYS = 6;
const DAY_MS = 86400_000;

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** The birthday in a given year; 29 February is kept on 28 February when the year has none. */
export function birthdayInYear(dateOfBirth: string, year: number): string {
  const md = dateOfBirth.slice(5, 10);
  return `${year}-${md === "02-29" && !isLeap(year) ? "02-28" : md}`;
}

/** The next birthday on or after `today`, and how many days away it is (0 = today). */
export function nextBirthday(dateOfBirth: string, today: string): { date: string; inDays: number } {
  const year = Number(today.slice(0, 4));
  const thisYear = birthdayInYear(dateOfBirth, year);
  const date = thisYear >= today ? thisYear : birthdayInYear(dateOfBirth, year + 1);
  return { date, inDays: Math.round((Date.parse(date) - Date.parse(today)) / DAY_MS) };
}

export const birthdayWhen = (inDays: number) => (inDays === 0 ? "Today" : inDays === 1 ? "Tomorrow" : `In ${inDays} days`);
