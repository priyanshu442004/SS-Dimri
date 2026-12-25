import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zOptionalText } from "@/lib/actions";
import { can, isAttendanceOnly } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { checkFence, distanceText, isGeofenceMode, outsideMessage, parseCoordinates, type GeofenceMode, type Place, type Point } from "@/lib/domain/geofence";
import { revalidatePath } from "next/cache";
import { todayDateOnly } from "@/lib/dates";
import { notifyEmployees, notifyRoles, notifyUsers } from "./notifications";
import { audit } from "./audit";
import { clientScope } from "./clients";
import { getPolicy, leadsOf } from "./office-rules";

// Attendance geofence (client feedback 8 Dec 2026): attendance is marked only within the range of the place
// chosen. Office places (client_id null) are kept in Settings; a client's places on the client's page.
// Nothing is checked for a place that has no location set, so the check starts place by place.

const num = (d: { toString(): string }) => Number(d.toString());

async function placesWhere(organizationId: string, clientId: string | null): Promise<Place[]> {
  const rows = await prisma.geoPlace.findMany({ where: { organizationId, clientId }, select: { id: true, name: true, latitude: true, longitude: true, radiusM: true } });
  return rows.map((r) => ({ id: r.id, name: r.name, latitude: num(r.latitude), longitude: num(r.longitude), radiusM: r.radiusM }));
}

/** The client a mark-in place names (the client picked at mark-in is stored by its name). */
async function clientByName(organizationId: string, name: string | null | undefined) {
  const n = name?.trim();
  if (!n) return null;
  return prisma.client.findFirst({ where: { organizationId, tradeName: { equals: n, mode: "insensitive" } }, select: { id: true, tradeName: true } });
}

export type Target = { kind: "OFFICE" } | { kind: "CLIENT"; clientId?: string | null; clientName?: string | null };

/** "IN" within range, "OUT" outside (allowed: owner / "flag only"), "PASS" let through once by an administrator. */
export type FenceResult = { fence: "IN" | "OUT" | "PASS" | null; distanceM: number | null; placeName: string | null };

export const PASS_KINDS = { MARK_IN: "Mark in", MARK_OUT: "Mark out", VISIT_IN: "Client check-in", VISIT_OUT: "Client check-out" } as const;
export type PassKind = keyof typeof PASS_KINDS;
export const isPassKind = (v: unknown): v is PassKind => typeof v === "string" && v in PASS_KINDS;

async function placesFor(org: string, target: Target): Promise<{ places: Place[]; label: string }> {
  if (target.kind === "OFFICE") return { places: await placesWhere(org, null), label: (await getPolicy(org)).row.officeName || "the office" };
  const client = target.clientId
    ? await prisma.client.findFirst({ where: { id: target.clientId, organizationId: org }, select: { id: true, tradeName: true } })
    : await clientByName(org, target.clientName);
  return { places: client ? await placesWhere(org, client.id) : [], label: client?.tradeName ?? target.clientName?.trim() ?? "this place" };
}

/** Where a point stands against a target, without refusing anything (e.g. the visit left behind). */
export async function fenceOf(ctx: AppContext, target: Target, at: Point | null, accuracyM?: number | null): Promise<FenceResult> {
  const policy = await getPolicy(ctx.organization.id);
  if (policy.row.geofenceMode === "OFF" || !at) return { fence: null, distanceM: null, placeName: null };
  const { places } = await placesFor(ctx.organization.id, target);
  const c = checkFence(at, places, policy.row.geofenceRadiusM, accuracyM);
  return c.status === "NONE" ? { fence: null, distanceM: null, placeName: null } : { fence: c.status, distanceM: c.distanceM, placeName: c.place.name };
}

const day = (ctx: AppContext) => todayDateOnly(ctx.organization.timezone);

/**
 * Checks a mark (mark in / out, client check-in / check-out) against the places of its target (client,
 * 8 Dec 2026). Refused when the firm blocks marks outside the range and the mark is outside it, the device
 * gave no location, or (if set so) the place has no location at all. A refused mark is kept so the person
 * can ask an administrator to allow it once; an approval lets exactly one such mark through that day.
 */
export async function checkMark(ctx: AppContext, target: Target, at: Point | null, accuracyM: number | null | undefined, what: string, kind: PassKind): Promise<FenceResult> {
  const result = await fenceForMark(ctx, target, at, accuracyM, what, kind);
  if ((result.fence === "OUT" || result.fence === "PASS") && ctx.employee) await flagOutOfRange(ctx, what, result).catch((e) => console.error("out-of-range notice failed", e instanceof Error ? e.message : e));
  return result;
}

/**
 * A mark let through outside the range (flag-only setting, the owner, or a one-time permission) goes to the
 * person's Team Lead — the administrators when they have none — under Notifications → Exception reports (12 Dec 2026).
 */
async function flagOutOfRange(ctx: AppContext, what: string, r: FenceResult) {
  const me = ctx.employee!;
  if (isAttendanceOnly(ctx)) return;
  const leads = (await leadsOf([me.id])).get(me.id) ?? [];
  const name = `${me.firstName} ${me.lastName ?? ""}`.trim();
  const note = {
    type: "attendance.out_of_range",
    title: `${name}: ${what} outside the range${r.placeName ? ` of ${r.placeName}` : ""}`,
    body: `${r.distanceM != null ? `${distanceText(r.distanceM)} away. ` : ""}${r.fence === "PASS" ? "Allowed once by an administrator." : "Let through and flagged."}`,
    link: "/app/exceptions?tab=location",
  };
  await prisma.$transaction(async (tx) => {
    if (leads.length) await notifyEmployees(tx, ctx.organization.id, leads.filter((id) => id !== me.id), note);
    else await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], note, ctx.user.id);
  });
}

async function fenceForMark(ctx: AppContext, target: Target, at: Point | null, accuracyM: number | null | undefined, what: string, kind: PassKind): Promise<FenceResult> {
  const org = ctx.organization.id;
  const policy = await getPolicy(org);
  const mode: GeofenceMode = isGeofenceMode(policy.row.geofenceMode) ? policy.row.geofenceMode : "ENFORCE";
  if (mode === "OFF") return { fence: null, distanceM: null, placeName: null };
  const { places, label } = await placesFor(org, target);
  let blocked: { reason: string; message: string; distanceM: number | null; placeName: string } | null = null;
  let result: FenceResult = { fence: null, distanceM: null, placeName: null };
  if (!places.length) {
    if (mode === "ENFORCE" && policy.row.geofenceUnknown === "BLOCK") {
      blocked = { reason: `No location is set for ${label}`, message: `No location is set for ${label} in the ERP, so ${what} there needs the administrator's permission.`, distanceM: null, placeName: label };
    }
  } else if (!at) {
    if (mode === "ENFORCE") blocked = { reason: "Location not shared", message: `Allow location for this site and try again: ${what} is checked against ${label}'s location.`, distanceM: null, placeName: label };
  } else {
    const c = checkFence(at, places, policy.row.geofenceRadiusM, accuracyM);
    if (c.status !== "NONE") {
      result = { fence: c.status, distanceM: c.distanceM, placeName: c.place.name };
      if (c.status === "OUT" && mode === "ENFORCE") blocked = { reason: `${distanceText(c.distanceM)} from ${c.place.name}`, message: outsideMessage(what, c, accuracyM), distanceM: c.distanceM, placeName: c.place.name };
    }
  }
  // The owner is never stopped (like the absent cut-off); the mark is still flagged.
  if (!blocked || ctx.role === "OWNER" || !ctx.employee) return result;

  const employeeId = ctx.employee.id;
  const today = day(ctx);
  // A one-time permission from an administrator for this kind of mark today: used up now.
  const pass = await prisma.geofencePass.findFirst({ where: { organizationId: org, employeeId, passDate: today, kind, status: "APPROVED" }, orderBy: { decidedAt: "asc" }, select: { id: true } });
  if (pass) {
    const used = await prisma.geofencePass.updateMany({ where: { id: pass.id, status: "APPROVED" }, data: { status: "USED", usedAt: new Date(), latitude: at?.latitude, longitude: at?.longitude, distanceM: blocked.distanceM } });
    if (used.count === 1) {
      await prisma.$transaction((tx) => audit(tx, ctx, "geofence.pass_used", "geofence_pass", pass.id, { kind, place: blocked!.placeName, distanceM: blocked!.distanceM }));
      return { fence: "PASS", distanceM: blocked.distanceM, placeName: blocked.placeName };
    }
  }
  // Kept so the person can ask for permission (one open row per kind and day).
  const open = await prisma.geofencePass.findFirst({ where: { organizationId: org, employeeId, passDate: today, kind, status: { in: ["BLOCKED", "PENDING"] } }, orderBy: { createdAt: "desc" }, select: { id: true, status: true } });
  const attempt = { placeName: blocked.placeName, distanceM: blocked.distanceM, latitude: at?.latitude ?? null, longitude: at?.longitude ?? null, blockedReason: blocked.reason.slice(0, 300) };
  if (open) await prisma.geofencePass.update({ where: { id: open.id }, data: { ...attempt, attempts: { increment: 1 } } });
  else await prisma.geofencePass.create({ data: { organizationId: org, employeeId, passDate: today, kind, status: "BLOCKED", ...attempt } });
  revalidatePath("/app/attendance");
  throw new BusinessRuleError(`${blocked.message} ${open?.status === "PENDING" ? "Your request to allow it once is with the administrator." : "If you have to mark here, press “Ask admin to allow once” on the Attendance page."}`);
}

// ---------------------------------------------------------------- one-time permissions

const nameOf = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();

/** The person's own refused / asked / allowed marks today (Attendance page). */
export async function myPassesToday(ctx: AppContext) {
  if (!ctx.employee) return [];
  return prisma.geofencePass.findMany({ where: { organizationId: ctx.organization.id, employeeId: ctx.employee.id, passDate: day(ctx), status: { in: ["BLOCKED", "PENDING", "APPROVED", "REJECTED"] } }, orderBy: { createdAt: "asc" } });
}

export const askPassSchema = z.object({ reason: z.string({ error: "Write why you need to mark here" }).trim().min(5, "Write why you need to mark here").max(1000) });

/** The person asks the administrators to let the refused mark through once. */
export async function askPass(ctx: AppContext, passId: string, reason: string) {
  if (!ctx.employee) throw new BusinessRuleError("Your login is not linked to a staff record.");
  const p = await prisma.geofencePass.findFirst({ where: { id: passId, organizationId: ctx.organization.id, employeeId: ctx.employee.id, passDate: day(ctx) } });
  if (!p) throw new BusinessRuleError("Not found. Try marking again first.");
  if (p.status !== "BLOCKED" && p.status !== "PENDING") throw new BusinessRuleError(p.status === "APPROVED" ? "Already allowed: mark again now." : "This request is closed.");
  await prisma.$transaction(async (tx) => {
    await tx.geofencePass.update({ where: { id: p.id }, data: { status: "PENDING", reason, requestedAt: new Date() } });
    await audit(tx, ctx, "geofence.pass_requested", "geofence_pass", p.id, { kind: p.kind });
    const deciders = await tx.organizationMembership.findMany({
      where: { organizationId: ctx.organization.id, status: "ACTIVE", OR: [{ role: { in: ["OWNER", "ADMIN"] } }, { grantedCapabilities: { has: "attendance.correct" } }] },
      select: { userId: true },
    });
    await notifyUsers(tx, ctx.organization.id, deciders.map((d) => d.userId).filter((u) => u !== ctx.user.id), {
      type: "attendance.location_pass",
      title: `${nameOf(ctx.employee!)} asks to ${PASS_KINDS[p.kind as PassKind].toLowerCase()} away from the place`,
      body: `${p.blockedReason ?? ""}${p.placeName ? ` (${p.placeName})` : ""}. Reason: ${reason}`,
      link: "/app/attendance?tab=location",
    });
  });
}

export const decidePassSchema = z.object({ decision: z.enum(["APPROVE", "REJECT"]), note: zOptionalText(1000) });

const mayDecide = (ctx: AppContext) => can(ctx, "attendance.correct");

/** An administrator allows the mark once, or refuses it. */
export async function decidePass(ctx: AppContext, passId: string, approve: boolean, note?: string | null) {
  if (!mayDecide(ctx)) throw new BusinessRuleError("Only an administrator can allow attendance away from the place.");
  const p = await prisma.geofencePass.findFirst({ where: { id: passId, organizationId: ctx.organization.id }, include: { } });
  if (!p) throw new BusinessRuleError("Request not found.");
  if (p.status !== "PENDING" && p.status !== "BLOCKED") throw new BusinessRuleError("This request was already decided.");
  if (p.passDate < day(ctx)) throw new BusinessRuleError("This request was for an earlier day; correct that day's attendance under Correct attendance instead.");
  const emp = await prisma.employee.findFirst({ where: { id: p.employeeId, organizationId: ctx.organization.id }, select: { firstName: true, lastName: true, membership: { select: { userId: true } } } });
  await prisma.$transaction(async (tx) => {
    const res = await tx.geofencePass.updateMany({ where: { id: p.id, status: { in: ["PENDING", "BLOCKED"] } }, data: { status: approve ? "APPROVED" : "REJECTED", decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: note?.trim() || null } });
    if (res.count !== 1) throw new BusinessRuleError("This request was already decided.");
    await audit(tx, ctx, approve ? "geofence.pass_approved" : "geofence.pass_rejected", "geofence_pass", p.id, { kind: p.kind, employeeId: p.employeeId });
    if (emp?.membership?.userId) {
      await notifyUsers(tx, ctx.organization.id, [emp.membership.userId], {
        type: "attendance.location_pass_decided",
        title: approve ? `Allowed once: ${PASS_KINDS[p.kind as PassKind].toLowerCase()} today` : `Not allowed: ${PASS_KINDS[p.kind as PassKind].toLowerCase()} away from the place`,
        body: approve ? `Mark again now — it is allowed for one ${PASS_KINDS[p.kind as PassKind].toLowerCase()} today only.${note ? ` Note: ${note}` : ""}` : note ?? "Mark from the place, or speak to the administrator.",
        link: "/app/attendance",
      });
    }
  });
  return emp ? nameOf(emp) : "the person";
}

export const grantPassSchema = z.object({ employeeId: z.uuid({ error: "Choose the person" }), kind: z.enum(Object.keys(PASS_KINDS) as [PassKind, ...PassKind[]]), note: zOptionalText(1000) });

/** An administrator allows one mark of a person today in advance (e.g. "working at a new client today"). */
export async function grantPass(ctx: AppContext, v: z.infer<typeof grantPassSchema>) {
  if (!mayDecide(ctx)) throw new BusinessRuleError("Only an administrator can allow attendance away from the place.");
  const emp = await prisma.employee.findFirst({ where: { id: v.employeeId, organizationId: ctx.organization.id, employmentStatus: { not: "EXITED" } }, select: { id: true, firstName: true, lastName: true, membership: { select: { userId: true } } } });
  if (!emp) throw new BusinessRuleError("Person not found.");
  const today = day(ctx);
  await prisma.$transaction(async (tx) => {
    // An open request of the same kind today becomes this permission.
    const open = await tx.geofencePass.findFirst({ where: { organizationId: ctx.organization.id, employeeId: emp.id, passDate: today, kind: v.kind, status: { in: ["BLOCKED", "PENDING"] } }, select: { id: true } });
    const data = { status: "APPROVED", decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: v.note?.trim() || null };
    const row = open ? await tx.geofencePass.update({ where: { id: open.id }, data }) : await tx.geofencePass.create({ data: { organizationId: ctx.organization.id, employeeId: emp.id, passDate: today, kind: v.kind, attempts: 0, ...data } });
    await audit(tx, ctx, "geofence.pass_granted", "geofence_pass", row.id, { kind: v.kind, employeeId: emp.id });
    if (emp.membership?.userId) {
      await notifyUsers(tx, ctx.organization.id, [emp.membership.userId], {
        type: "attendance.location_pass_decided",
        title: `Allowed once: ${PASS_KINDS[v.kind].toLowerCase()} today from anywhere`,
        body: `${ctx.user.name} allowed one ${PASS_KINDS[v.kind].toLowerCase()} today away from the set location.${v.note ? ` Note: ${v.note}` : ""}`,
        link: "/app/attendance",
      });
    }
  });
  return nameOf(emp);
}

/** For the administrators' tab: open requests, and the last 14 days' decisions. */
export async function passesForAdmin(ctx: AppContext) {
  if (!mayDecide(ctx)) throw new BusinessRuleError("Only an administrator can see this.");
  const since = new Date(day(ctx).getTime() - 14 * 86_400_000);
  const rows = await prisma.geofencePass.findMany({
    where: { organizationId: ctx.organization.id, OR: [{ status: "PENDING" }, { status: { in: ["APPROVED", "REJECTED", "USED"] }, passDate: { gte: since } }, { status: "BLOCKED", passDate: day(ctx) }] },
    orderBy: [{ passDate: "desc" }, { updatedAt: "desc" }],
    take: 300,
  });
  const ids = [...new Set([...rows.map((r) => r.employeeId)])];
  const deciders = [...new Set(rows.map((r) => r.decidedById).filter((x): x is string => !!x))];
  const [emps, users] = await Promise.all([
    prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } }),
    prisma.user.findMany({ where: { id: { in: deciders } }, select: { id: true, name: true } }),
  ]);
  const en = new Map(emps.map((e) => [e.id, nameOf(e)]));
  const un = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({ ...r, latitude: r.latitude == null ? null : Number(r.latitude.toString()), longitude: r.longitude == null ? null : Number(r.longitude.toString()), employee: en.get(r.employeeId) ?? "—", decidedBy: r.decidedById ? un.get(r.decidedById) ?? "—" : null }));
}

// ---------------------------------------------------------------- places (Settings, client page)

export const placeSchema = z.object({
  name: z.string({ error: "Name the place" }).trim().min(2, "Name the place (e.g. Head office, Naraina)").max(120),
  address: zOptionalText(500),
  coordinates: z.string({ error: "Enter the location" }).trim().min(3, "Enter the location: use “My current location”, or paste a Google Maps link or “28.65, 77.14”").max(2000),
  radiusM: z.union([z.literal(""), z.coerce.number().int().min(25, "At least 25 m").max(5000, "At most 5 km")]).optional(),
});

function mayManage(ctx: AppContext, clientId: string | null) {
  if (can(ctx, "org.manage")) return true;
  return clientId !== null && can(ctx, "clients.edit");
}

export async function listPlaces(ctx: AppContext, clientId: string | null) {
  const rows = await prisma.geoPlace.findMany({ where: { organizationId: ctx.organization.id, clientId }, orderBy: { createdAt: "asc" } });
  return rows.map((r) => ({ id: r.id, name: r.name, address: r.address, latitude: num(r.latitude), longitude: num(r.longitude), radiusM: r.radiusM }));
}

export async function savePlace(ctx: AppContext, clientId: string | null, v: z.infer<typeof placeSchema>, placeId?: string) {
  if (!mayManage(ctx, clientId)) throw new BusinessRuleError(clientId ? "Only someone who can edit clients can set a client's location." : "Only an administrator can set the office location.");
  if (clientId && !(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] }, select: { id: true } }))) throw new BusinessRuleError("Client not found.");
  const p = parseCoordinates(v.coordinates);
  if (!p) throw new BusinessRuleError("The location could not be read. Use “My current location”, or paste a Google Maps link or coordinates like “28.6519, 77.1407”.");
  const data = { name: v.name, address: v.address?.trim() || null, latitude: p.latitude, longitude: p.longitude, radiusM: typeof v.radiusM === "number" ? v.radiusM : null };
  const org = ctx.organization.id;
  await prisma.$transaction(async (tx) => {
    let id = placeId;
    if (placeId) {
      const res = await tx.geoPlace.updateMany({ where: { id: placeId, organizationId: org, clientId }, data });
      if (!res.count) throw new BusinessRuleError("Place not found.");
    } else {
      if ((await tx.geoPlace.count({ where: { organizationId: org, clientId } })) >= 20) throw new BusinessRuleError("At most 20 locations.");
      id = (await tx.geoPlace.create({ data: { ...data, organizationId: org, clientId, createdById: ctx.user.id } })).id;
    }
    await audit(tx, ctx, placeId ? "geo_place.updated" : "geo_place.added", "geo_place", id!, { clientId, name: v.name, latitude: p.latitude, longitude: p.longitude, radiusM: data.radiusM });
  });
  return p;
}

export async function removePlace(ctx: AppContext, placeId: string) {
  const place = await prisma.geoPlace.findFirst({ where: { id: placeId, organizationId: ctx.organization.id }, select: { id: true, clientId: true, name: true } });
  if (!place) throw new BusinessRuleError("Place not found.");
  if (!mayManage(ctx, place.clientId)) throw new BusinessRuleError("You cannot change this location.");
  await prisma.$transaction(async (tx) => {
    await tx.geoPlace.delete({ where: { id: place.id } });
    await audit(tx, ctx, "geo_place.removed", "geo_place", place.id, { clientId: place.clientId, name: place.name });
  });
  return place.name;
}

/** How many clients have a location set (Settings summary). */
export async function placeCounts(organizationId: string) {
  const [office, clients] = await Promise.all([
    prisma.geoPlace.count({ where: { organizationId, clientId: null } }),
    prisma.geoPlace.groupBy({ by: ["clientId"], where: { organizationId, clientId: { not: null } } }),
  ]);
  return { office, clients: clients.length };
}
