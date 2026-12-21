// Travel time between clients (client, 21 Dec 2026): someone who visits several clients a day presses
// "Move to" when they leave and "Reached" when they arrive, then checks in as usual. The time between
// checking out of one client and checking in at the next is travel, not free time. Pure: no I/O.

export const OFFICE_PLACE = "Office";

export type VisitSpan = { placeName: string; startedAt: Date; endedAt: Date | null };
export type TravelSpan = { fromName: string | null; toName: string; startedAt: Date; endedAt: Date | null; endedBy: string | null };
export type TravelLeg = {
  from: string;
  to: string;
  start: Date;
  end: Date | null;
  /** On the road, without a lunch break taken on the way. */
  minutes: number;
  /** Reached, but could check in only later (gate, reception): shown, not counted as travel. */
  waitMinutes: number;
  /** false = Move to / Reached were not pressed: the whole gap between check-out and the next check-in counts. */
  recorded: boolean;
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The travel legs of one person's day, oldest first.
 * `now` is given for today only: a journey that is going on counts up to now. On a past day a journey that
 * was never finished has no length, so it counts as 0.
 */
export function dayLegs(o: { visits: readonly VisitSpan[]; travels: readonly TravelSpan[]; lunch?: { out: Date | null; in: Date | null } | null; now?: Date | null }): TravelLeg[] {
  const visits = [...o.visits].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const travels = [...o.travels].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const lunchFrom = o.lunch?.out?.getTime() ?? null;
  const lunchTo = o.lunch?.in?.getTime() ?? o.now?.getTime() ?? null;
  const onRoad = (a: number, b: number) => {
    const lunch = lunchFrom !== null && lunchTo !== null ? Math.max(0, Math.min(b, lunchTo) - Math.max(a, lunchFrom)) : 0;
    return Math.max(0, Math.round((b - a - lunch) / 60_000));
  };
  const legs: TravelLeg[] = [];

  travels.forEach((t, i) => {
    const at = t.startedAt.getTime();
    // Checked out a while before pressing "Move to": the travel starts at the check-out, unless another journey came between.
    const left = visits.filter((v) => v.endedAt && v.endedAt.getTime() <= at).at(-1);
    const between = left && travels.slice(0, i).some((x) => (x.endedAt ?? x.startedAt).getTime() > left.endedAt!.getTime());
    const start = left && !between ? left.endedAt! : t.startedAt;
    const end = t.endedAt ?? o.now ?? null;
    const next = t.endedBy === "REACHED" && t.endedAt ? visits.find((v) => v.startedAt.getTime() >= t.endedAt!.getTime()) : undefined;
    const waited = next && same(next.placeName, t.toName) && !travels.slice(i + 1).some((x) => x.startedAt.getTime() <= next.startedAt.getTime());
    legs.push({
      from: t.fromName ?? left?.placeName ?? OFFICE_PLACE,
      to: t.toName,
      start,
      end: t.endedAt,
      minutes: end ? onRoad(start.getTime(), end.getTime()) : 0,
      waitMinutes: waited ? onRoad(t.endedAt!.getTime(), next!.startedAt.getTime()) : 0,
      recorded: true,
    });
  });

  visits.forEach((v, i) => {
    const next = visits[i + 1];
    if (!v.endedAt || !next || same(v.placeName, next.placeName)) return;
    const a = v.endedAt.getTime();
    const b = next.startedAt.getTime();
    if (b <= a || travels.some((t) => t.startedAt.getTime() >= a && t.startedAt.getTime() <= b)) return;
    legs.push({ from: v.placeName, to: next.placeName, start: v.endedAt, end: next.startedAt, minutes: onRoad(a, b), waitMinutes: 0, recorded: false });
  });

  // A wrong tap (Move to, then changed at once) is not a journey.
  return legs.filter((l) => l.minutes >= 1 || l.waitMinutes >= 1 || (l.end === null && !!o.now)).sort((a, b) => a.start.getTime() - b.start.getTime());
}

export const travelMinutes = (legs: readonly TravelLeg[]) => legs.reduce((s, l) => s + l.minutes, 0);

/**
 * Where the person is in the cycle check in → check out → Move to → Reached → check in, for the buttons:
 * `at` a place, `moving`, `reached` (not checked in yet) or `free`.
 */
export type VisitState =
  | { kind: "at"; place: string; since: Date }
  | { kind: "moving"; place: string; since: Date }
  | { kind: "reached"; place: string; since: Date }
  | { kind: "free"; place: string | null };

export function visitState(visits: readonly VisitSpan[], travels: readonly TravelSpan[], startPlace: string | null = null): VisitState {
  const open = visits.find((v) => !v.endedAt);
  if (open) return { kind: "at", place: open.placeName, since: open.startedAt };
  const moving = travels.find((t) => !t.endedAt);
  if (moving) return { kind: "moving", place: moving.toName, since: moving.startedAt };
  const lastVisit = visits.reduce<VisitSpan | null>((m, v) => (!m || v.endedAt! > m.endedAt! ? v : m), null);
  const lastTravel = travels.filter((t) => t.endedBy === "REACHED").reduce<TravelSpan | null>((m, t) => (!m || t.endedAt! > m.endedAt! ? t : m), null);
  if (lastTravel && (!lastVisit || lastTravel.endedAt! >= lastVisit.endedAt!)) {
    return same(lastTravel.toName, OFFICE_PLACE) ? { kind: "free", place: OFFICE_PLACE } : { kind: "reached", place: lastTravel.toName, since: lastTravel.endedAt! };
  }
  return { kind: "free", place: lastVisit?.placeName ?? startPlace };
}
