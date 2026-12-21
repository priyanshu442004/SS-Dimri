import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zOptionalText } from "@/lib/actions";
import { formatTime, toIsoDate, todayDateOnly } from "@/lib/dates";
import { OPEN_STATUSES } from "@/lib/domain/task-workflow";
import type { AppContext } from "@/lib/session";
import { audit } from "./audit";
import { clientScope } from "./clients";
import { lineIds, seesFirm } from "@/lib/hierarchy";
import { notifyUsers } from "./notifications";
import { checkMark, fenceOf } from "./geofence";
import { OFFICE_PLACE, visitState } from "@/lib/domain/travel";
import { isClientPlace } from "@/lib/domain/attendance-policy";
import { travelByDay } from "./travel";

// Client visits during the day (client feedback 12 Nov 2026): someone who visits several
// clients checks in at each one ("move to next client" ends the current visit and starts the
// next), so the firm can see where they are, and on arrival they are told what is still
// pending for that client. Between two clients they press "Move to" and "Reached" (21 Dec 2026):
// that time is travel, not free time (lib/domain/travel.ts).

const coord = (min: number, max: number) => z.coerce.number().min(min).max(max).optional();

export const visitSchema = z
  .object({
    clientId: z.union([z.uuid(), z.literal("")]).optional(),
    placeName: zOptionalText(160),
    purpose: zOptionalText(300),
    latitude: coord(-90, 90),
    longitude: coord(-180, 180),
    accuracy: z.coerce.number().min(0).max(1_000_000).optional(),
  })
  .refine((v) => !!v.clientId || !!v.placeName?.trim(), { message: "Choose the client, or type the place", path: ["clientId"] });

/** Move to: the next client, another place, or back to the office. */
export const moveSchema = z
  .object({
    clientId: z.union([z.uuid(), z.literal("")]).optional(),
    placeName: zOptionalText(160),
    office: z.string().optional(),
    latitude: coord(-90, 90),
    longitude: coord(-180, 180),
    accuracy: z.coerce.number().min(0).max(1_000_000).optional(),
  })
  .refine((v) => !!v.office || !!v.clientId || !!v.placeName?.trim(), { message: "Choose the client you are going to, or type the place", path: ["clientId"] });

export const visitEndSchema = z.object({ latitude: coord(-90, 90), longitude: coord(-180, 180), accuracy: z.coerce.number().min(0).max(1_000_000).optional() });

const pointOf = (v: { latitude?: number; longitude?: number }) => (v.latitude !== undefined && v.longitude !== undefined ? { latitude: v.latitude, longitude: v.longitude } : null);

/** Clients this person may check in at: the ones they can see, active or on hold. */
/**
 * Clients to check in at: every active client of the firm (a team member may visit a client they are
 * not allocated to — tracker S.No. 77), the person's own clients first.
 */
export async function visitClientOptions(ctx: AppContext) {
  // Only the clients related to the person (client, 4 Dec 2026); any other place is typed in "Or another place".
  const firm = seesFirm(ctx, "clients.view_all");
  const [all, mine] = await Promise.all([
    prisma.client.findMany({ where: firm ? { organizationId: ctx.organization.id, status: { in: ["ACTIVE", "ON_HOLD"] } } : { AND: [clientScope(ctx), { status: { in: ["ACTIVE", "ON_HOLD"] } }] }, orderBy: { tradeName: "asc" }, select: { id: true, tradeName: true } }),
    prisma.client.findMany({ where: { AND: [clientScope(ctx), { status: { in: ["ACTIVE", "ON_HOLD"] } }] }, select: { id: true } }),
  ]);
  const own = new Set(mine.map((c) => c.id));
  return all
    .sort((x, y) => Number(own.has(y.id)) - Number(own.has(x.id)) || x.tradeName.localeCompare(y.tradeName))
    .map((c) => ({ value: c.id, label: own.has(c.id) && own.size < all.length ? `${c.tradeName} · allocated` : c.tradeName }));
}

async function todaysOpenRecord(ctx: AppContext) {
  if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const rec = await prisma.attendanceRecord.findFirst({
    where: { organizationId: ctx.organization.id, employeeId: ctx.employee.id, attendanceDate: todayDateOnly(ctx.organization.timezone) },
  });
  if (!rec?.timeIn) throw new BusinessRuleError("Mark in first, then check in at the client.");
  if (rec.timeOut) throw new BusinessRuleError("You have already marked out today.");
  return rec;
}

/** Open work for a client that this person should know about when they arrive there. */
export async function clientPendency(organizationId: string, clientId: string, employeeId: string) {
  const [tasks, pending] = await Promise.all([
    prisma.task.findMany({
      where: { organizationId, clientId, status: { in: OPEN_STATUSES }, assignments: { some: { employeeId, removedAt: null } } },
      orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }],
      take: 6,
      select: { id: true, title: true, dueAt: true, status: true },
    }),
    prisma.pendingItem.findMany({
      where: { organizationId, clientId, status: { not: "CLOSED" }, OR: [{ pendingWith: "CLIENT" }, { pendingWithEmployeeId: employeeId }] },
      orderBy: [{ dueBy: { sort: "asc", nulls: "last" } }],
      take: 6,
      select: { id: true, requestDescription: true, dueBy: true, pendingWith: true },
    }),
  ]);
  return { tasks, pending };
}

/** Check in at a client (or another place). An open visit ends at the same moment. */
export async function startVisit(ctx: AppContext, v: z.infer<typeof visitSchema>) {
  await todaysOpenRecord(ctx);
  const me = ctx.employee!;
  const org = ctx.organization.id;
  let client: { id: string; tradeName: string } | null = null;
  if (v.clientId) {
    client = await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: v.clientId, status: { in: ["ACTIVE", "ON_HOLD"] } }] }, select: { id: true, tradeName: true } });
    if (!client) throw new BusinessRuleError("Client not found.");
  }
  const place = client?.tradeName ?? v.placeName!.trim();
  // Geofence (client, 8 Dec 2026): check-in only within the range of one of the client's locations.
  const fence = client ? await checkMark(ctx, { kind: "CLIENT", clientId: client.id }, pointOf(v), v.accuracy, `checking in at ${client.tradeName}`, "VISIT_IN") : { fence: null, distanceM: null };
  const open = await prisma.clientVisit.findFirst({ where: { employeeId: me.id, endedAt: null }, select: { clientId: true } });
  // Moving on from a client ends that visit here; it is "outside" that client when this spot is away from it.
  const leaving = open?.clientId ? await fenceOf(ctx, { kind: "CLIENT", clientId: open.clientId }, pointOf(v), v.accuracy) : { fence: null, distanceM: null };
  const now = new Date();
  // What is pending for the client is shown only to people who may open that client.
  const inScope = client ? !!(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: client.id }] }, select: { id: true } })) : false;
  const pendency = client && inScope ? await clientPendency(org, client.id, me.id) : null;
  await prisma.$transaction(async (tx) => {
    await tx.clientVisit.updateMany({ where: { employeeId: me.id, endedAt: null }, data: { endedAt: now, endLatitude: v.latitude, endLongitude: v.longitude, endFence: leaving.fence, endDistanceM: leaving.distanceM } });
    // Checked in without pressing "Reached": the journey ends with the check-in.
    await tx.visitTravel.updateMany({ where: { employeeId: me.id, endedAt: null }, data: { endedAt: now, endLatitude: v.latitude, endLongitude: v.longitude, endedBy: "CHECKED_IN" } });
    const visit = await tx.clientVisit.create({
      data: {
        organizationId: org, employeeId: me.id, clientId: client?.id, placeName: place, purpose: v.purpose?.trim() || null,
        visitDate: todayDateOnly(ctx.organization.timezone), startedAt: now, startLatitude: v.latitude, startLongitude: v.longitude,
        startFence: fence.fence, startDistanceM: fence.distanceM,
      },
    });
    await audit(tx, ctx, "client_visit.started", "client_visit", visit.id);
    if (client && pendency && (pendency.tasks.length || pendency.pending.length)) {
      const parts = [
        pendency.tasks.length && `${pendency.tasks.length} open task${pendency.tasks.length > 1 ? "s" : ""}`,
        pendency.pending.length && `${pendency.pending.length} pending item${pendency.pending.length > 1 ? "s" : ""}`,
      ].filter(Boolean);
      await notifyUsers(tx, org, [ctx.user.id], {
        type: "client_visit.pendency",
        title: `At ${client.tradeName}: ${parts.join(" and ")}`,
        body: [...pendency.tasks.map((t) => t.title), ...pendency.pending.map((p) => p.requestDescription)].slice(0, 5).join(" · "),
        link: `/app/clients/${client.id}`,
      });
    }
  });
  const count = pendency ? pendency.tasks.length + pendency.pending.length : 0;
  return `Checked in at ${place} at ${formatTime(now, ctx.organization.timezone)}.` + (count ? ` ${count} pending item${count > 1 ? "s" : ""} for this client are listed below.` : "");
}

/** Leave the current client without going to another. */
export async function endVisit(ctx: AppContext, v: z.infer<typeof visitEndSchema>) {
  if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const open = await prisma.clientVisit.findFirst({ where: { employeeId: ctx.employee.id, endedAt: null }, select: { id: true, clientId: true, placeName: true } });
  if (!open) throw new BusinessRuleError("You are not checked in at a client.");
  // Geofence (client, 8 Dec 2026): check-out from the same client's location as the check-in.
  const fence = open.clientId ? await checkMark(ctx, { kind: "CLIENT", clientId: open.clientId }, pointOf(v), v.accuracy, `checking out from ${open.placeName}`, "VISIT_OUT") : { fence: null, distanceM: null };
  const now = new Date();
  const res = await prisma.clientVisit.updateMany({ where: { id: open.id, endedAt: null }, data: { endedAt: now, endLatitude: v.latitude, endLongitude: v.longitude, endFence: fence.fence, endDistanceM: fence.distanceM } });
  if (!res.count) throw new BusinessRuleError("You are not checked in at a client.");
  return `Checked out at ${formatTime(now, ctx.organization.timezone)}.`;
}

/** Where the person is leaving from: the client they are at, the place they last reached, else the place marked in at. */
async function lastPlace(ctx: AppContext, rec: { workLocation: string | null; workPlace: string | null }) {
  const [visits, travels] = await Promise.all([myVisitsToday(ctx), myTravelsToday(ctx)]);
  const s = visitState(visits, travels, isClientPlace(rec.workLocation) && rec.workPlace ? rec.workPlace : OFFICE_PLACE);
  // A destination changed on the way: the journey still began at the place left before it.
  return s.kind === "moving" ? travels.find((t) => !t.endedAt)?.fromName ?? OFFICE_PLACE : s.place ?? OFFICE_PLACE;
}

/** Move to (client, 21 Dec 2026): checks out of the client the person is at, if any, and starts the travel. */
export async function moveTo(ctx: AppContext, v: z.infer<typeof moveSchema>) {
  const rec = await todaysOpenRecord(ctx);
  const me = ctx.employee!;
  let client: { id: string; tradeName: string } | null = null;
  if (!v.office && v.clientId) {
    client = await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: v.clientId, status: { in: ["ACTIVE", "ON_HOLD"] } }] }, select: { id: true, tradeName: true } });
    if (!client) throw new BusinessRuleError("Client not found.");
  }
  const toName = v.office ? OFFICE_PLACE : (client?.tradeName ?? v.placeName!.trim());
  const from = await lastPlace(ctx, rec);
  const open = await prisma.clientVisit.findFirst({ where: { employeeId: me.id, endedAt: null }, select: { id: true, clientId: true, placeName: true } });
  if (open && (client ? open.clientId === client.id : open.placeName.toLowerCase() === toName.toLowerCase())) {
    throw new BusinessRuleError(`You are already checked in at ${open.placeName}. Choose where you are going next.`);
  }
  // The same check as "Check out": leaving a client is recorded at that client's location.
  const fence = open?.clientId ? await checkMark(ctx, { kind: "CLIENT", clientId: open.clientId }, pointOf(v), v.accuracy, `checking out from ${open.placeName}`, "VISIT_OUT") : { fence: null, distanceM: null };
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    if (open) await tx.clientVisit.updateMany({ where: { id: open.id, endedAt: null }, data: { endedAt: now, endLatitude: v.latitude, endLongitude: v.longitude, endFence: fence.fence, endDistanceM: fence.distanceM } });
    await tx.visitTravel.updateMany({ where: { employeeId: me.id, endedAt: null }, data: { endedAt: now, endLatitude: v.latitude, endLongitude: v.longitude, endedBy: "CHANGED" } });
    const t = await tx.visitTravel.create({
      data: { organizationId: ctx.organization.id, employeeId: me.id, travelDate: rec.attendanceDate, fromName: from, toClientId: client?.id, toName, startedAt: now, startLatitude: v.latitude, startLongitude: v.longitude },
    });
    await audit(tx, ctx, "visit_travel.started", "visit_travel", t.id);
  });
  return `${open ? `Checked out of ${open.placeName}. ` : ""}On the way to ${toName} since ${formatTime(now, ctx.organization.timezone)}. Press Reached when you arrive.`;
}

/** Reached (client, 21 Dec 2026): the travel ends here; checking in is the next step. */
export async function reached(ctx: AppContext, v: z.infer<typeof visitEndSchema>) {
  await todaysOpenRecord(ctx);
  const open = await prisma.visitTravel.findFirst({ where: { employeeId: ctx.employee!.id, endedAt: null }, orderBy: { startedAt: "desc" }, select: { id: true, toName: true, startedAt: true } });
  const now = new Date();
  const res = open ? await prisma.visitTravel.updateMany({ where: { id: open.id, endedAt: null }, data: { endedAt: now, endLatitude: v.latitude, endLongitude: v.longitude, endedBy: "REACHED" } }) : { count: 0 };
  if (!open || !res.count) throw new BusinessRuleError("You are not on the way anywhere. Reload the page.");
  const mins = Math.max(0, Math.round((now.getTime() - open.startedAt.getTime()) / 60_000));
  return `Reached ${open.toName} at ${formatTime(now, ctx.organization.timezone)} (${mins} min).${open.toName === OFFICE_PLACE ? "" : " Now check in there."}`;
}

/** This person's journeys today, oldest first; the last one may still be going on. */
export function myTravelsToday(ctx: AppContext) {
  if (!ctx.employee) return Promise.resolve([]);
  return prisma.visitTravel.findMany({
    where: { organizationId: ctx.organization.id, employeeId: ctx.employee.id, travelDate: todayDateOnly(ctx.organization.timezone) },
    orderBy: { startedAt: "asc" },
  });
}

/** This person's visits today, oldest first; the last one may still be open. */
export function myVisitsToday(ctx: AppContext) {
  if (!ctx.employee) return Promise.resolve([]);
  return prisma.clientVisit.findMany({
    where: { organizationId: ctx.organization.id, employeeId: ctx.employee.id, visitDate: todayDateOnly(ctx.organization.timezone) },
    orderBy: { startedAt: "asc" },
  });
}

/**
 * Visits on a day, grouped by person, for the "where is everyone" board: the whole firm for the owner /
 * administrators (or the right given by name), else only the person's own line (client, 4 Dec 2026).
 */
export async function teamVisits(ctx: AppContext, day: Date, employeeId?: string) {
  const line = seesFirm(ctx, "attendance.view_all") ? null : await lineIds(ctx);
  const who = { organizationId: ctx.organization.id, ...(employeeId ? { employeeId } : {}), ...(line ? { AND: [{ employeeId: { in: line } }] } : {}) };
  const employee = { select: { id: true, firstName: true, lastName: true, designation: { select: { name: true } } } } as const;
  const iso = toIsoDate(day);
  const [visits, travels] = await Promise.all([
    prisma.clientVisit.findMany({ where: { ...who, visitDate: day }, orderBy: { startedAt: "asc" }, include: { employee } }),
    prisma.visitTravel.findMany({ where: { ...who, travelDate: day }, orderBy: { startedAt: "asc" }, include: { employee } }),
  ]);
  const people = new Map([...visits, ...travels].map((x) => [x.employeeId, x.employee]));
  const byDay = await travelByDay(ctx.organization, iso, iso, [...people.keys()]);
  return [...people.values()]
    .map((employee) => {
      const travel = byDay.get(`${employee.id}|${iso}`);
      const mine = visits.filter((v) => v.employeeId === employee.id);
      return { employee, visits: mine, legs: travel?.legs ?? [], travelMinutes: travel?.minutes ?? 0, state: visitState(mine, travels.filter((t) => t.employeeId === employee.id)) };
    })
    .sort((a, b) => a.employee.firstName.localeCompare(b.employee.firstName));
}

/** What is pending for a visited client, only for people who may open that client (else null). */
export async function pendencyIfVisible(ctx: AppContext, clientId: string, employeeId: string) {
  const ok = await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] }, select: { id: true } });
  return ok ? clientPendency(ctx.organization.id, clientId, employeeId) : null;
}
