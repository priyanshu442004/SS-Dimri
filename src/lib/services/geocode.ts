import "server-only";
import { shortAddress } from "@/lib/domain/address";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

// Attendance location as an address (tracker S.No. 194, 18 Dec 2026): the map point of every mark (in, lunch,
// out) and client check-in / check-out gets its street address, looked up from the coordinates with
// OpenStreetMap's reverse lookup (Nominatim: at most one request a second, a plain app name as User-Agent) and
// cached by coordinates rounded to 4 decimals (about 11 m), so the office and regular clients are looked up once.
// Only coordinates are sent: never a name or any other detail of the person.

const URL_BASE = process.env.GEOCODE_URL || "https://nominatim.openstreetmap.org/reverse";
const GAP_MS = 1100;
let chain: Promise<unknown> = Promise.resolve();
let lastCall = 0;

const key = (n: number) => Math.round(n * 10_000) / 10_000;

type Num = { toString(): string } | number | null | undefined;
const num = (d: Num) => (d == null ? null : Number(d.toString()));

/** The address; null = the service knows no address there; undefined = the lookup failed (try again later). */
async function lookup(lat: number, lng: number): Promise<string | null | undefined> {
  const run = chain.then(async () => {
    const wait = lastCall + GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    const res = await fetch(`${URL_BASE}?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`, {
      headers: { "User-Agent": "OfficeERP/1.0 (attendance address lookup)", "Accept-Language": "en" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!res.ok) return undefined;
    const j = (await res.json()) as { address?: Record<string, string>; display_name?: string; error?: string };
    return j.error ? null : shortAddress(j.address, j.display_name);
  });
  chain = run.catch(() => undefined);
  return run.catch(() => undefined);
}

/** Address of a point: from the cache, else looked up (and cached). Null = none known; undefined = lookup failed. */
export async function addressOf(latIn: Num, lngIn: Num): Promise<string | null | undefined> {
  const lat = num(latIn), lng = num(lngIn);
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const latKey = new Prisma.Decimal(key(lat)), lngKey = new Prisma.Decimal(key(lng));
  const hit = await prisma.geoAddress.findUnique({ where: { latKey_lngKey: { latKey, lngKey } }, select: { address: true } });
  if (hit) return hit.address;
  const address = await lookup(key(lat), key(lng));
  if (address) await prisma.geoAddress.upsert({ where: { latKey_lngKey: { latKey, lngKey } }, create: { latKey, lngKey, address }, update: { address } });
  return address;
}

/**
 * Fill the missing addresses of a firm's marks and client visits, newest first, at most `max` lookups (about one a
 * second). Runs after each mark, on attendance page loads and from the 15-minute cron; older days fill up over time.
 */
export async function fillMissingAddresses(organizationId: string | null, max = 20, since?: Date): Promise<number> {
  const org = organizationId ? { organizationId } : {};
  const from = since ?? new Date(Date.now() - 62 * 86_400_000);
  let done = 0;
  let failed = false;
  const records = await prisma.attendanceRecord.findMany({
    where: {
      ...org, attendanceDate: { gte: from },
      OR: [
        { timeInLatitude: { not: null }, timeInAddress: null }, { timeOutLatitude: { not: null }, timeOutAddress: null },
        { lunchOutLatitude: { not: null }, lunchOutAddress: null }, { lunchInLatitude: { not: null }, lunchInAddress: null },
      ],
    },
    orderBy: { attendanceDate: "desc" },
    take: max,
    select: {
      id: true, timeInLatitude: true, timeInLongitude: true, timeInAddress: true, timeOutLatitude: true, timeOutLongitude: true, timeOutAddress: true,
      lunchOutLatitude: true, lunchOutLongitude: true, lunchOutAddress: true, lunchInLatitude: true, lunchInLongitude: true, lunchInAddress: true,
    },
  });
  for (const r of records) {
    if (done >= max) break;
    const data: Prisma.AttendanceRecordUpdateInput = {};
    const pts = [
      ["timeInAddress", r.timeInLatitude, r.timeInLongitude, r.timeInAddress],
      ["lunchOutAddress", r.lunchOutLatitude, r.lunchOutLongitude, r.lunchOutAddress],
      ["lunchInAddress", r.lunchInLatitude, r.lunchInLongitude, r.lunchInAddress],
      ["timeOutAddress", r.timeOutLatitude, r.timeOutLongitude, r.timeOutAddress],
    ] as const;
    for (const [field, la, lo, have] of pts) {
      if (have || la == null || lo == null) continue;
      const a = await addressOf(la, lo);
      done++;
      if (a === undefined) { failed = true; break; }
      // A point no address is known for is marked so it is not looked up again and again.
      data[field] = a ?? "Address not found";
    }
    if (Object.keys(data).length) await prisma.attendanceRecord.update({ where: { id: r.id }, data });
    if (failed) return done;
  }
  if (done >= max) return done;
  const visits = await prisma.clientVisit.findMany({
    where: { ...org, visitDate: { gte: from }, OR: [{ startLatitude: { not: null }, startAddress: null }, { endLatitude: { not: null }, endAddress: null }] },
    orderBy: { visitDate: "desc" },
    take: max - done,
    select: { id: true, startLatitude: true, startLongitude: true, startAddress: true, endLatitude: true, endLongitude: true, endAddress: true },
  });
  for (const v of visits) {
    if (done >= max) break;
    const data: Prisma.ClientVisitUpdateInput = {};
    for (const [field, la, lo, have] of [["startAddress", v.startLatitude, v.startLongitude, v.startAddress], ["endAddress", v.endLatitude, v.endLongitude, v.endAddress]] as const) {
      if (have || la == null || lo == null) continue;
      const a = await addressOf(la, lo);
      done++;
      if (a === undefined) { failed = true; break; }
      data[field] = a ?? "Address not found";
    }
    if (Object.keys(data).length) await prisma.clientVisit.update({ where: { id: v.id }, data });
    if (failed) return done;
  }
  return done;
}
