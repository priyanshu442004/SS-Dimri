import "server-only";
import { exceedsSingleHolder, isRepresentativeRoleAllowed } from "@/lib/domain/constitution";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { BusinessRuleError, zCheckbox, zIsoDate, zMoney, zOptionalText, zRequiredText } from "@/lib/actions";
import { dateOnly } from "@/lib/dates";
import { clientTransition, type ClientAction, type ClientStatus } from "@/lib/domain/client-workflow";
import { can } from "@/lib/permissions";
import { inLine, seesFirm } from "@/lib/hierarchy";
import { GST_TYPE_KEYS, type GstType } from "@/lib/domain/gst-type";
import { decryptField, encryptField, encryptWithLast4 } from "@/lib/security/encryption";
import { PORTAL_LABELS, type PortalKey } from "@/lib/domain/tracker-registers";
import { mayRevealFor } from "./portal-logins";
import { aadhaarSchema, gstinSchema, intlMobileSchema, mobileSchema, panSchema, tanSchema } from "@/lib/validation/identifiers";
import type { AppContext } from "@/lib/session";
import { createCredentialUser } from "./accounts";
import { audit } from "./audit";
import { clientComplianceFields, parseComplianceSchedule, saveClientCompliances } from "./client-compliances";
import { generateComplianceTasks } from "./compliance-autotasks";
import { nextClientCode } from "./codes";
import { hasFile, storeUpload } from "./files";
import { checkClientUploads, storeClientUploads } from "./client-registration";
import { notifyClientUsers, notifyRoles } from "./notifications";
import { createPasswordLink } from "./password-links";
import { hideFromManualRules } from "./access-restrictions";

/**
 * Which clients a person sees (tracker S.No. 111, hierarchy rule of S.No. 97): the owner and administrators
 * (or "See all clients" given by name) every client; a Team Leader / Manager the clients of their own line —
 * allocated to them or anyone reporting to them (all levels), or with tasks they are on themselves — plus the
 * ones they registered themselves; a team member only the clients allocated to them or with their tasks.
 */
export function clientScope(ctx: AppContext): Prisma.ClientWhereInput {
  const hide = ctx.hiddenClientIds ?? [];
  const grant = ctx.grantedClientIds ?? [];
  const base = clientScopeBase(ctx);
  // Clients ticked for this person by name are theirs to see as well (8 Dec 2026).
  const scope: Prisma.ClientWhereInput = grant.length ? { OR: [base, { organizationId: ctx.organization.id, id: { in: grant } }] } : base;
  return hide.length ? { AND: [scope, { id: { notIn: hide } }] } : scope;
}

function clientScopeBase(ctx: AppContext): Prisma.ClientWhereInput {
  if (seesFirm(ctx, "clients.view_all")) return { organizationId: ctx.organization.id };
  const me = ctx.employee?.id ?? "00000000-0000-0000-0000-000000000000";
  if (can(ctx, "clients.view_all")) {
    const line = inLine(ctx);
    return {
      organizationId: ctx.organization.id,
      OR: [
        { createdById: ctx.user.id },
        {
          status: { in: ["ACTIVE", "ON_HOLD"] },
          OR: [
            { teamAllocations: { some: { status: { in: ["ACTIVE", "PLANNED"] }, OR: [{ employee: line }, { reportsTo: line }, { teamLeader: line }] } } },
            // Tasks count only when the lead is on them in person (12 Dec 2026): a line member's task — e.g. an
            // automatic compliance task for an unallocated client sent to the rule's fallback person — does not
            // put that client in the whole line's client list.
            { tasks: { some: { OR: [{ assignments: { some: { employeeId: me, removedAt: null } } }, { makerEmployeeId: me }, { checkerEmployeeId: me }, { reviewerEmployeeId: me }] } } },
          ],
        },
      ],
    };
  }
  return {
    organizationId: ctx.organization.id,
    status: { in: ["ACTIVE", "ON_HOLD"] },
    OR: [
      // Everyone on the allocation: the team member (maker), the reviewer (Reports to) and the Team Leader.
      { teamAllocations: { some: { status: { in: ["ACTIVE", "PLANNED"] }, OR: [{ employeeId: me }, { reportsToEmployeeId: me }, { teamLeaderEmployeeId: me }] } } },
      { tasks: { some: { OR: [{ assignments: { some: { employeeId: me, removedAt: null } } }, { makerEmployeeId: me }, { checkerEmployeeId: me }] } } },
    ],
  };
}

/**
 * A lead's "My clients" (15 Dec 2026): the clients they are on themselves — on the allocation as team member,
 * reviewer (Reports to) or Team Leader, on a task, registered by them, or ticked for them by name. The rest of
 * their list is "My team's clients". Only splits the list for leads who do not see the whole firm.
 */
export function ownClientsWhere(ctx: AppContext): Prisma.ClientWhereInput {
  const me = ctx.employee?.id ?? "00000000-0000-0000-0000-000000000000";
  const grant = ctx.grantedClientIds ?? [];
  return {
    OR: [
      // "Not null" said as well: "My team's clients" is the opposite of this, and a client without a recorded
      // creator would be on neither list (NOT of an unknown is unknown in SQL).
      { AND: [{ createdById: { not: null } }, { createdById: ctx.user.id }] },
      ...(grant.length ? [{ id: { in: grant } }] : []),
      { teamAllocations: { some: { status: { in: ["ACTIVE", "PLANNED"] }, OR: [{ employeeId: me }, { reportsToEmployeeId: me }, { teamLeaderEmployeeId: me }] } } },
      { tasks: { some: { OR: [{ assignments: { some: { employeeId: me, removedAt: null } } }, { makerEmployeeId: me }, { checkerEmployeeId: me }, { reviewerEmployeeId: me }] } } },
    ],
  };
}

/** Whether this person's client list splits into "My clients" and "My team's clients": a lead short of the whole firm. */
export function splitsClientList(ctx: AppContext): boolean {
  return can(ctx, "clients.view_all") && !seesFirm(ctx, "clients.view_all");
}

export async function getClientForCtx(ctx: AppContext, clientId: string) {
  return prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientId }] } });
}

const gstinList = z
  .string()
  .optional()
  .transform((s) => (s ? s.split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean) : []))
  .pipe(z.array(gstinSchema).max(50));

// ------------------------------------------------------------- quick registration

export const quickRegistrationSchema = z.object({
  tradeName: zRequiredText(200),
  legalName: zOptionalText(200),
  constitutionId: z.uuid().optional(),
  pan: panSchema.optional(),
  gstins: gstinList,
  natureOfClient: z.enum(["ONE_TIME", "RETAINER"]).optional(),
  // Contact Person is mandatory (tracker, 3 Nov 2026): every client has someone to call.
  contactName: z.string({ error: "Enter the contact person's name" }).trim().min(1, "Enter the contact person's name").max(120),
  contactMobile: intlMobileSchema.optional(),
  contactEmail: z.email().optional(),
  "serviceIds[]": z.array(z.uuid()).default([]),
  ...clientComplianceFields,
});

export async function quickRegisterClient(ctx: AppContext, v: z.infer<typeof quickRegistrationSchema>, fd: FormData) {
  const services = await prisma.service.findMany({ where: { id: { in: v["serviceIds[]"] }, organizationId: ctx.organization.id }, select: { id: true } });
  await checkClientUploads(fd);
  const client = await prisma.$transaction(async (tx) => {
    const clientCode = await nextClientCode(tx, ctx.organization.id);
    const client = await tx.client.create({
      data: {
        organizationId: ctx.organization.id,
        clientCode,
        tradeName: v.tradeName,
        legalName: v.legalName,
        constitutionId: v.constitutionId,
        pan: v.pan,
        natureOfClient: v.natureOfClient,
        status: "PENDING_APPROVAL",
        createdById: ctx.user.id,
        submittedAt: new Date(),
        gstRegistrations: { create: [...new Set(v.gstins)].map((gstin) => ({ gstin })) },
        contacts: { create: { name: v.contactName, mobile: v.contactMobile, email: v.contactEmail, isPrimary: true } },
        services: {
          create: services.map((s) => ({ organizationId: ctx.organization.id, serviceId: s.id, engagementNature: v.natureOfClient })),
        },
      },
    });
    await hideFromManualRules(tx, ctx.organization.id, { clientId: client.id });
    await saveClientCompliances(tx, client.id, v["departments[]"], v["complianceItemIds[]"], v.gstRegistrationType ?? "", parseComplianceSchedule(v.complianceSchedule), ctx.user.id);
    await audit(tx, ctx, "client.quick_registered", "client", client.id);
    await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], {
      type: "client.pending_approval",
      title: `New client awaiting approval: ${client.tradeName}`,
      link: `/app/clients/${client.id}`,
    }, ctx.user.id);
    return client;
  });
  await storeClientUploads(ctx, client.id, fd);
  return client;
}

// ------------------------------------------------------------- full details

export const clientDetailsSchema = z.object({
  tradeName: zRequiredText(200),
  legalName: zOptionalText(200),
  address: zOptionalText(1000),
  pan: panSchema.optional(),
  tan: tanSchema.optional(),
  constitutionId: z.uuid().optional(),
  natureOfClient: z.enum(["ONE_TIME", "RETAINER"]).optional(),
  primaryBusinessNatureId: z.uuid().optional(),
  secondaryBusinessNatureId: z.uuid().optional(),
  isMsme: z.enum(["yes", "no"]).optional(),
  msmeRegistrationNumber: zOptionalText(40),
  esiNumber: zOptionalText(40),
  pfNumber: zOptionalText(40),
  GST_STATUS: z.uuid().optional(),
  BILLING_BASIS: z.uuid().optional(),
  PLACE_OF_WORK: z.uuid().optional(),
  TURNOVER: z.uuid().optional(),
  PRIORITY: z.uuid().optional(),
  markComplete: zCheckbox.optional(),
  /** Present when the form showed the department / compliance picker. */
  compliancesShown: zCheckbox.optional(),
  ...clientComplianceFields,
  state: zOptionalText(60),
  dateOfBirth: zIsoDate.optional(),
  itFileNo: zOptionalText(40),
  masterRemark: zOptionalText(1000),
  officeOpensAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time such as 10:00").optional(),
  gstUserId: zOptionalText(120),
  incomeTaxUserId: zOptionalText(120),
  tracesUserId: zOptionalText(120),
  ewayBillUserId: zOptionalText(120),
  /** Typed only to set or change; never shown back. */
  gstPassword: zOptionalText(200),
  incomeTaxPassword: zOptionalText(200),
  tracesPassword: zOptionalText(200),
  ewayBillPassword: zOptionalText(200),
  /** Client group (tracker S.No. 107): an existing group's name, or a new one. Blank = no group. */
  groupName: zOptionalText(120),
});

const BASES = ["GST_STATUS", "BILLING_BASIS", "PLACE_OF_WORK", "TURNOVER", "PRIORITY"] as const;

/** The group with this name (case-insensitive), created if new. */
export async function groupIdFor(tx: Prisma.TransactionClient, organizationId: string, name: string): Promise<string> {
  const clean = name.replace(/\s+/g, " ").trim();
  const found = await tx.clientGroup.findFirst({ where: { organizationId, name: { equals: clean, mode: "insensitive" } }, select: { id: true } });
  if (found) return found.id;
  return (await tx.clientGroup.create({ data: { organizationId, name: clean }, select: { id: true } })).id;
}

export async function saveClientDetails(ctx: AppContext, clientId: string, v: z.infer<typeof clientDetailsSchema>, fd: FormData) {
  const client = await getClientForCtx(ctx, clientId);
  if (!client) throw new BusinessRuleError("Client not found.");
  const schedule = v.compliancesShown ? parseComplianceSchedule(v.complianceSchedule) : undefined;
  const uploads: Record<string, string> = {};
  for (const f of ["profilePicture", "msmeCertificate", "esiCertificate", "pfCertificate"]) {
    const file = fd.get(f);
    if (hasFile(file)) uploads[f] = (await storeUpload(ctx, file, { area: "clients", ownerId: client.id, imagesOnly: f === "profilePicture" })).id;
  }
  let saved: { closed: number; warnings: string[] } = { closed: 0, warnings: [] };
  await prisma.$transaction(async (tx) => {
    const groupId = v.groupName ? await groupIdFor(tx, ctx.organization.id, v.groupName) : null;
    await tx.client.update({
      where: { id: client.id },
      data: {
        tradeName: v.tradeName,
        legalName: v.legalName ?? null,
        address: v.address ?? null,
        pan: v.pan ?? null,
        tan: v.tan ?? null,
        constitutionId: v.constitutionId ?? null,
        natureOfClient: v.natureOfClient ?? null,
        primaryBusinessNatureId: v.primaryBusinessNatureId ?? null,
        secondaryBusinessNatureId: v.secondaryBusinessNatureId ?? null,
        isMsme: v.isMsme === undefined ? null : v.isMsme === "yes",
        msmeRegistrationNumber: v.msmeRegistrationNumber ?? null,
        esiNumber: v.esiNumber ?? null,
        pfNumber: v.pfNumber ?? null,
        state: v.state ?? null,
        dateOfBirth: v.dateOfBirth ? dateOnly(v.dateOfBirth) : null,
        itFileNo: v.itFileNo ?? null,
        masterRemark: v.masterRemark ?? null,
        officeOpensAt: v.officeOpensAt ?? null,
        gstUserId: v.gstUserId ?? null,
        incomeTaxUserId: v.incomeTaxUserId ?? null,
        tracesUserId: v.tracesUserId ?? null,
        ewayBillUserId: v.ewayBillUserId ?? null,
        groupId,
        ...(v.ewayBillPassword ? { ewayBillPasswordEncrypted: encryptField(v.ewayBillPassword) } : {}),
        ...(v.gstPassword ? { gstPasswordEncrypted: encryptField(v.gstPassword) } : {}),
        ...(v.incomeTaxPassword ? { incomeTaxPasswordEncrypted: encryptField(v.incomeTaxPassword) } : {}),
        ...(v.tracesPassword ? { tracesPasswordEncrypted: encryptField(v.tracesPassword) } : {}),
        ...(uploads.profilePicture ? { profilePictureFileId: uploads.profilePicture } : {}),
        ...(uploads.msmeCertificate ? { msmeCertificateFileId: uploads.msmeCertificate } : {}),
        ...(uploads.esiCertificate ? { esiCertificateFileId: uploads.esiCertificate } : {}),
        ...(uploads.pfCertificate ? { pfCertificateFileId: uploads.pfCertificate } : {}),
        ...(v.markComplete ? { detailsCompletedAt: new Date() } : {}),
      },
    });
    for (const basis of BASES) {
      const optionId = v[basis];
      if (optionId) {
        const opt = await tx.classificationOption.findFirst({ where: { id: optionId, basis } });
        if (!opt) throw new BusinessRuleError("Invalid classification.");
        await tx.clientClassification.upsert({
          where: { clientId_basis: { clientId: client.id, basis } },
          update: { optionId },
          create: { clientId: client.id, basis, optionId },
        });
      } else {
        await tx.clientClassification.deleteMany({ where: { clientId: client.id, basis } });
      }
    }
    if (v.compliancesShown) saved = await saveClientCompliances(tx, client.id, v["departments[]"], v["complianceItemIds[]"], v.gstRegistrationType ?? "", schedule, ctx.user.id);
    await audit(tx, ctx, "client.details_updated", "client", client.id);
  }, { timeout: 30_000 });
  // A compliance whose task date has come gets its task now, not at the next run.
  const created = schedule ? (await generateComplianceTasks(ctx.organization.id, { clientId: client.id })).created : 0;
  return { created, ...saved };
}

// ------------------------------------------------------------- status transitions

export const transitionSchema = z.object({
  action: z.enum(["approve", "reject", "hold", "resume", "deactivate", "reactivate", "resubmit"]),
  reason: zOptionalText(1000),
});

export async function transitionClient(ctx: AppContext, clientId: string, action: ClientAction, reason?: string) {
  const client = await getClientForCtx(ctx, clientId);
  if (!client) throw new BusinessRuleError("Client not found.");
  const to = clientTransition(client.status as ClientStatus, action, ctx);
  if (!to) throw new BusinessRuleError("This change is not allowed for the client's current status or your role.");
  if (action === "reject" && !reason) throw new BusinessRuleError("Give a reason for rejection.");
  await prisma.$transaction(async (tx) => {
    // Optimistic concurrency: only transition from the status we validated.
    const res = await tx.client.updateMany({
      where: { id: client.id, status: client.status },
      data: {
        status: to,
        ...(action === "approve" ? { approvedAt: new Date(), approvedById: ctx.user.id } : {}),
        ...(action === "reject" ? { rejectedAt: new Date(), rejectedById: ctx.user.id, rejectionReason: reason } : {}),
        ...(action === "resubmit" ? { submittedAt: new Date() } : {}),
      },
    });
    if (res.count !== 1) throw new BusinessRuleError("The client was changed by someone else. Refresh and try again.");
    await audit(tx, ctx, `client.${action}`, "client", client.id, { from: client.status, to, reason: reason ?? null });
    if (action === "resubmit") {
      await notifyRoles(tx, ctx.organization.id, ["OWNER", "ADMIN"], { type: "client.pending_approval", title: `Client resubmitted: ${client.tradeName}`, link: `/app/clients/${client.id}` }, ctx.user.id);
    }
    // Tell the client's portal users about approval decisions.
    if (action === "approve" || action === "reactivate") {
      await notifyClientUsers(tx, ctx.organization.id, client.id, { type: "client.approved", title: "Your account is active", body: `Welcome to the ${ctx.organization.tradeName} client portal.`, link: "/client" });
    }
    if (action === "reject") {
      await notifyClientUsers(tx, ctx.organization.id, client.id, { type: "client.rejected", title: "Your registration needs attention", body: reason, link: "/account/pending" });
    }
  });
  // An active client's compliance tasks whose date has come are created at once.
  if (to === "ACTIVE") await generateComplianceTasks(ctx.organization.id, { clientId: client.id });
}

// ------------------------------------------------------------- GSTINs, contacts, representatives, services, documents

export const gstinSchemaForm = z.object({
  gstin: gstinSchema,
  /** Branch / place of business, e.g. "Mumbai branch". */
  branchName: zOptionalText(120),
  /** This GSTIN's own registration type when it differs from the client's (e.g. a separate ISD registration). */
  registrationType: z.enum(GST_TYPE_KEYS as [GstType, ...GstType[]]).optional(),
});
export const gstinDetailsSchema = gstinSchemaForm.omit({ gstin: true });
export const contactSchema = z.object({
  name: zRequiredText(120),
  designation: zOptionalText(120),
  mobile: mobileSchema.optional(),
  email: z.email().optional(),
  address: zOptionalText(500),
  isPrimary: zCheckbox.optional(),
});
export const representativeSchema = z.object({
  role: z.enum(["PROPRIETOR", "PARTNER", "DIRECTOR", "TRUSTEE", "KARTA", "MEMBER", "OTHER"]),
  fullName: zRequiredText(120),
  mobile: mobileSchema.optional(),
  email: z.email().optional(),
  address: zOptionalText(500),
  pan: panSchema.optional(),
  aadhaar: aadhaarSchema.optional(),
  /** Directors (ROC tracker, S.No. 220). */
  din: z.string().regex(/^\d{8}$/, "A DIN has 8 digits").optional(), kycFiledOn: zIsoDate.optional(), kycReference: zOptionalText(40),
});
/** Adding services: tick one or more (tracker S.No. 99); the terms below apply to each. */
export const engagementsSchema = z.object({
  "serviceIds[]": z.array(z.uuid()).max(60).default([]),
  /** A nature of service not in the list yet (tracker S.No. 99): one or more names, comma separated. */
  newServiceNames: zOptionalText(300),
  agreedFee: zMoney.optional(),
  engagementNature: z.enum(["ONE_TIME", "RETAINER"]).optional(),
  startDate: zIsoDate.optional(),
  dueDate: zIsoDate.optional(),
  timelineNote: zOptionalText(500),
  description: zOptionalText(1000),
  pocName: zOptionalText(120),
  pocMobile: mobileSchema.optional(),
  pocEmail: z.email().optional(),
  pocAddress: zOptionalText(500),
});
export const engagementSchema = z.object({
  serviceId: z.uuid("Select a service"),
  agreedFee: zMoney.optional(),
  engagementNature: z.enum(["ONE_TIME", "RETAINER"]).optional(),
  startDate: zIsoDate.optional(),
  dueDate: zIsoDate.optional(),
  timelineNote: zOptionalText(500),
  description: zOptionalText(1000),
  pocName: zOptionalText(120),
  pocMobile: mobileSchema.optional(),
  pocEmail: z.email().optional(),
  pocAddress: zOptionalText(500),
});
export const documentSchema = z.object({ title: zOptionalText(200), type: z.enum(["REGISTRATION_CERTIFICATE", "OTHER"]) });

export async function addRepresentative(ctx: AppContext, clientId: string, v: z.infer<typeof representativeSchema>, fd: FormData) {
  const client = await getClientForCtx(ctx, clientId);
  if (!client) throw new BusinessRuleError("Client not found.");
  const constitution = client.constitutionId
    ? await prisma.constitution.findUnique({ where: { id: client.constitutionId }, select: { name: true, representativeRole: true, allowsMultiple: true } })
    : null;
  if (!isRepresentativeRoleAllowed(constitution?.representativeRole, v.role)) {
    throw new BusinessRuleError(`A ${constitution!.name} cannot have a ${v.role.toLowerCase()}. Choose ${constitution!.representativeRole.toLowerCase()}, member or other.`);
  }
  if (constitution) {
    const existing = await prisma.constitutionMember.findMany({ where: { clientId: client.id }, select: { role: true } });
    if (exceedsSingleHolder(constitution, [...existing.map((m) => m.role), v.role])) {
      throw new BusinessRuleError(`A ${constitution.name} has only one ${constitution.representativeRole.toLowerCase()}. Remove the existing one first.`);
    }
  }
  const pic = fd.get("profilePicture");
  const picId = hasFile(pic) ? (await storeUpload(ctx, pic, { area: "clients", ownerId: client.id, imagesOnly: true })).id : undefined;
  const aadhaar = v.aadhaar ? encryptWithLast4(v.aadhaar) : null;
  await prisma.$transaction(async (tx) => {
    const m = await tx.constitutionMember.create({
      data: {
        organizationId: ctx.organization.id,
        clientId: client.id,
        role: v.role,
        fullName: v.fullName,
        mobile: v.mobile,
        email: v.email,
        address: v.address,
        pan: v.pan,
        aadhaarEncrypted: aadhaar?.encrypted,
        aadhaarLast4: aadhaar?.last4,
        ...(v.role === "DIRECTOR" ? { din: v.din, kycFiledOn: v.kycFiledOn ? dateOnly(v.kycFiledOn) : undefined, kycReference: v.kycReference } : {}),
        profilePictureFileId: picId,
      },
    });
    await audit(tx, ctx, "client.representative_added", "constitution_member", m.id);
  });
}

export async function addEngagement(ctx: AppContext, clientId: string, v: z.infer<typeof engagementSchema>) {
  const client = await getClientForCtx(ctx, clientId);
  if (!client) throw new BusinessRuleError("Client not found.");
  const service = await prisma.service.findFirst({ where: { id: v.serviceId, organizationId: ctx.organization.id } });
  if (!service) throw new BusinessRuleError("Service not found.");
  await prisma.clientService.create({
    data: {
      organizationId: ctx.organization.id,
      clientId: client.id,
      serviceId: service.id,
      agreedFee: v.agreedFee,
      engagementNature: v.engagementNature,
      startDate: v.startDate ? dateOnly(v.startDate) : null,
      dueDate: v.dueDate ? dateOnly(v.dueDate) : null,
      retainerStartDate: v.engagementNature === "RETAINER" && v.startDate ? dateOnly(v.startDate) : null,
      timelineNote: v.timelineNote,
      description: v.description,
      pocName: v.pocName,
      pocMobile: v.pocMobile,
      pocEmail: v.pocEmail,
      pocAddress: v.pocAddress,
    },
  });
}

/** Several services at once (tracker S.No. 99). A service the client already has (active) is skipped. */
export async function addEngagements(ctx: AppContext, clientId: string, v: z.infer<typeof engagementsSchema>) {
  const client = await getClientForCtx(ctx, clientId);
  if (!client) throw new BusinessRuleError("Client not found.");
  // New natures of service typed in: matched to an existing one by name, else added to the firm's list
  // (only by those who manage services; others are asked to pick from the list).
  const typed = [...new Set((v.newServiceNames ?? "").split(/[,\n]/).map((x) => x.trim().replace(/\s+/g, " ")).filter((x) => x.length >= 2))].slice(0, 10);
  if (!v["serviceIds[]"].length && !typed.length) throw new BusinessRuleError("Tick at least one service, or type a new one.");
  const ids = new Set(v["serviceIds[]"]);
  if (typed.length) {
    const existing = await prisma.service.findMany({ where: { organizationId: ctx.organization.id }, select: { id: true, name: true, isActive: true } });
    for (const name of typed) {
      const same = existing.find((e) => e.name.toLowerCase() === name.toLowerCase());
      if (same) { ids.add(same.id); continue; }
      if (!can(ctx, "services.manage")) throw new BusinessRuleError(`"${name}" is not in the services list. Ask an administrator to add it (Services & departments), or tick one from the list.`);
      const created = await prisma.$transaction(async (tx) => {
        const sv = await tx.service.create({ data: { organizationId: ctx.organization.id, name: name.slice(0, 120) } });
        await audit(tx, ctx, "service.created", "service", sv.id, { from: "client" });
        return sv;
      });
      ids.add(created.id);
    }
  }
  const services = await prisma.service.findMany({ where: { id: { in: [...ids] }, organizationId: ctx.organization.id }, select: { id: true, name: true } });
  if (!services.length) throw new BusinessRuleError("Service not found.");
  const active = new Set((await prisma.clientService.findMany({ where: { clientId: client.id, status: "ACTIVE", serviceId: { in: services.map((s) => s.id) } }, select: { serviceId: true } })).map((s) => s.serviceId));
  const add = services.filter((s) => !active.has(s.id));
  if (!add.length) throw new BusinessRuleError(services.length === 1 ? `${services[0].name} is already an active service of this client.` : "These services are already active on this client.");
  const terms = {
    agreedFee: v.agreedFee,
    engagementNature: v.engagementNature,
    startDate: v.startDate ? dateOnly(v.startDate) : null,
    dueDate: v.dueDate ? dateOnly(v.dueDate) : null,
    retainerStartDate: v.engagementNature === "RETAINER" && v.startDate ? dateOnly(v.startDate) : null,
    timelineNote: v.timelineNote, description: v.description,
    pocName: v.pocName, pocMobile: v.pocMobile, pocEmail: v.pocEmail, pocAddress: v.pocAddress,
  };
  await prisma.$transaction(async (tx) => {
    await tx.clientService.createMany({ data: add.map((s) => ({ organizationId: ctx.organization.id, clientId: client.id, serviceId: s.id, ...terms })) });
    await audit(tx, ctx, "client.services_added", "client", client.id, { count: add.length });
  });
  return { added: add.map((s) => s.name), skipped: services.filter((s) => active.has(s.id)).map((s) => s.name) };
}

/** Correct a service already on the client: the service itself, its terms and its contact. */
export async function updateEngagement(ctx: AppContext, clientId: string, engagementId: string, v: z.infer<typeof engagementSchema>) {
  const client = await getClientForCtx(ctx, clientId);
  if (!client) throw new BusinessRuleError("Client not found.");
  const row = await prisma.clientService.findFirst({ where: { id: engagementId, clientId: client.id }, select: { id: true, serviceId: true } });
  if (!row) throw new BusinessRuleError("Service not found on this client.");
  if (v.serviceId !== row.serviceId && !(await prisma.service.findFirst({ where: { id: v.serviceId, organizationId: ctx.organization.id }, select: { id: true } }))) {
    throw new BusinessRuleError("Service not found.");
  }
  await prisma.$transaction(async (tx) => {
    await tx.clientService.update({
      where: { id: row.id },
      data: {
        serviceId: v.serviceId,
        agreedFee: v.agreedFee ?? null,
        engagementNature: v.engagementNature ?? null,
        startDate: v.startDate ? dateOnly(v.startDate) : null,
        dueDate: v.dueDate ? dateOnly(v.dueDate) : null,
        retainerStartDate: v.engagementNature === "RETAINER" && v.startDate ? dateOnly(v.startDate) : null,
        timelineNote: v.timelineNote ?? null,
        description: v.description ?? null,
        pocName: v.pocName ?? null,
        pocMobile: v.pocMobile ?? null,
        pocEmail: v.pocEmail ?? null,
        pocAddress: v.pocAddress ?? null,
      },
    });
    await audit(tx, ctx, "client.service_updated", "client", client.id, { engagementId: row.id, serviceChanged: v.serviceId !== row.serviceId });
  });
}

// ------------------------------------------------------------- client portal access

export const portalInviteSchema = z.object({ name: zRequiredText(120), email: z.email("Enter a valid email").transform((v) => v.toLowerCase()) });

/** Create a portal login for a client (e.g. one registered by staff) and return a one-time setup link. */
export async function invitePortalUser(ctx: AppContext, clientId: string, v: z.infer<typeof portalInviteSchema>) {
  const client = await getClientForCtx(ctx, clientId);
  if (!client) throw new BusinessRuleError("Client not found.");
  if (!["ACTIVE", "ON_HOLD", "PENDING_APPROVAL"].includes(client.status)) throw new BusinessRuleError("Portal access can only be given to active or pending clients.");
  if (await prisma.user.findUnique({ where: { email: v.email }, select: { id: true } })) throw new BusinessRuleError("A login with this email already exists.");
  const user = await prisma.$transaction(async (tx) => {
    const u = await createCredentialUser(tx, { name: v.name, email: v.email, password: randomBytes(24).toString("base64url") });
    await tx.organizationMembership.create({ data: { organizationId: ctx.organization.id, userId: u.id, role: "CLIENT", clientId: client.id } });
    await audit(tx, ctx, "client.portal_user_invited", "client", client.id);
    return u;
  });
  return createPasswordLink(user.id, "setup");
}

async function portalMembership(ctx: AppContext, clientId: string, membershipId: string) {
  const m = await prisma.organizationMembership.findFirst({ where: { id: membershipId, organizationId: ctx.organization.id, clientId, role: "CLIENT" } });
  if (!m) throw new BusinessRuleError("Portal user not found.");
  return m;
}

export async function issuePortalResetLink(ctx: AppContext, clientId: string, membershipId: string) {
  const m = await portalMembership(ctx, clientId, membershipId);
  const link = await createPasswordLink(m.userId, "reset");
  await prisma.$transaction((tx) => audit(tx, ctx, "client.portal_reset_link_issued", "client", clientId));
  return link;
}

export async function setPortalUserStatus(ctx: AppContext, clientId: string, membershipId: string, status: "ACTIVE" | "DISABLED") {
  const m = await portalMembership(ctx, clientId, membershipId);
  await prisma.$transaction(async (tx) => {
    await tx.organizationMembership.update({ where: { id: m.id }, data: { status } });
    if (status === "DISABLED") await tx.session.deleteMany({ where: { userId: m.userId } });
    await audit(tx, ctx, `client.portal_user_${status.toLowerCase()}`, "client", clientId);
  });
}

// ---------------------------------------------------------------- portal passwords (2 Dec 2026)

export const PORTALS = PORTAL_LABELS;
export type Portal = PortalKey;
export const isPortal = (p: string): p is Portal => Object.hasOwn(PORTALS, p);

/**
 * A saved portal password, for a member with the "clients.passwords" right (administrators, or anyone an
 * administrator granted it to) who can open this client — and, since 25 Dec 2026 (S.No. 214), for the team
 * allocated to the client. Each view is written to the audit log.
 */
export async function revealClientPassword(ctx: AppContext, clientId: string, portal: Portal) {
  if (!(await mayRevealFor(ctx, [clientId])).has(clientId)) throw new BusinessRuleError("Only the team allocated to this client can see its passwords. Ask an administrator.");
  const c = await prisma.client.findFirst({
    where: { AND: [clientScope(ctx), { id: clientId }] },
    select: { id: true, gstPasswordEncrypted: true, incomeTaxPasswordEncrypted: true, tracesPasswordEncrypted: true, ewayBillPasswordEncrypted: true, portalLogins: { where: { portal }, select: { passwordEncrypted: true } } },
  });
  if (!c) throw new BusinessRuleError("Client not found.");
  const stored = { gst: c.gstPasswordEncrypted, incomeTax: c.incomeTaxPasswordEncrypted, traces: c.tracesPasswordEncrypted, ewayBill: c.ewayBillPasswordEncrypted }[portal as string] ?? c.portalLogins[0]?.passwordEncrypted;
  if (!stored) throw new BusinessRuleError(`No ${PORTALS[portal]} password is saved for this client.`);
  const password = decryptField(stored);
  await prisma.$transaction((tx) => audit(tx, ctx, "client.password_viewed", "client", c.id, { portal }));
  return password;
}
