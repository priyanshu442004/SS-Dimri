import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { getContext } from "@/lib/session";
import { createDownloadUrl } from "@/lib/storage/s3";
import { clientScope } from "@/lib/services/clients";
import { lineIds, seesFirm } from "@/lib/hierarchy";
import { taskScope } from "@/lib/services/tasks";

// Authorized file access: checks the caller's organization and their right to
// the record that owns the file, then redirects to a 5-minute pre-signed URL.
export async function GET(req: Request, { params }: RouteContext<"/api/files/[id]">) {
  const ctx = await getContext();
  if (!ctx) return new NextResponse("Not found", { status: 404 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse("Not found", { status: 404 });

  const file = await prisma.storedFile.findFirst({
    where: { id, organizationId: ctx.organization.id, deletedAt: null },
    include: {
      employeeProfilePicture: { select: { id: true } },
      employeeAadhaarDocument: { select: { id: true } },
      employeePanDocument: { select: { id: true } },
      employeeDocument: { select: { employeeId: true } },
      employeeBankBook: { select: { employeeId: true } },
      employeeQualification: { select: { employeeId: true } },
      employeeExperience: { select: { employeeId: true } },
      employeeMemo: { select: { employeeId: true } },
      employeeLetter: { select: { employeeId: true } },
      attendanceTimeInPhoto: { select: { employeeId: true } },
      attendanceTimeOutPhoto: { select: { employeeId: true } },
      attendanceRequestProofs: { select: { employeeId: true, approverEmployeeId: true, decidedById: true } },
      workerDayInPhoto: { select: { id: true } },
      workerDayOutPhoto: { select: { id: true } },
      taskAttachment: { select: { task: { select: { id: true, makerEmployeeId: true, checkerEmployeeId: true, createdById: true, assignments: { select: { employeeId: true } } } } } },
      clientDocument: { select: { clientId: true } },
      clientProfilePicture: { select: { id: true } },
      clientMsmeCertificate: { select: { id: true } },
      clientEsiCertificate: { select: { id: true } },
      clientPfCertificate: { select: { id: true } },
      followUp: { select: { clientVisible: true, pendingItem: { select: { clientId: true, clientVisible: true } } } },
      clientDueInvoice: { select: { clientId: true, client: { select: { debtor: { select: { ownerEmployeeId: true } } } } } },
      conveyanceBill: { select: { employeeId: true } },
      resumeSubmission: { select: { uploadedById: true } },
      jobOpeningJd: { select: { status: true } },
    },
  });
  if (!file) return new NextResponse("Not found", { status: 404 });

  const me = ctx.employee?.id;
  const employeeOwner =
    file.employeeProfilePicture?.id ?? file.employeeAadhaarDocument?.id ?? file.employeePanDocument?.id ??
    file.employeeDocument?.employeeId ?? file.employeeBankBook?.employeeId ?? file.employeeQualification?.employeeId ??
    file.employeeExperience?.employeeId ?? file.employeeMemo?.employeeId ?? file.employeeLetter?.employeeId;
  const attendanceOwner = file.attendanceTimeInPhoto?.employeeId ?? file.attendanceTimeOutPhoto?.employeeId;

  const clientOwner =
    file.clientDocument?.clientId ?? file.clientProfilePicture?.id ?? file.clientMsmeCertificate?.id ?? file.clientEsiCertificate?.id ??
    file.clientPfCertificate?.id ?? file.clientDueInvoice?.clientId ?? (file.followUp?.clientVisible && file.followUp.pendingItem?.clientVisible ? file.followUp.pendingItem.clientId : null);

  let allowed: boolean;
  if (ctx.access.state === "locked") {
    // Locked while awaiting approval: staff may still open their own onboarding documents; clients nothing.
    allowed = ctx.role !== "CLIENT" && !!employeeOwner && employeeOwner === me;
  } else if (ctx.role === "CLIENT") {
    // Clients: only files that belong to their own business.
    allowed = !!ctx.client && clientOwner === ctx.client.id;
  } else if (employeeOwner) {
    // Personal identity / HR documents: the employee themself or HR administrators.
    allowed = employeeOwner === me || can(ctx, "employees.manage") || can(ctx, "employees.approve");
  } else if (attendanceOwner) {
    // The person, the team view, those who check photo attendance, and whoever took the photo for them.
    // A Senior / Team Lead only for people in their own line (client, 4 Dec 2026).
    allowed = attendanceOwner === me || seesFirm(ctx, "attendance.view_all") || can(ctx, "attendance.review_photos") || file.uploadedById === ctx.user.id ||
      (can(ctx, "attendance.view_all") && (await lineIds(ctx)).includes(attendanceOwner));
  } else if (file.attendanceRequestProofs.length) {
    // Proof of a client holiday (25 Dec 2026): the person, the senior it was sent to, whoever decided it, and administrators.
    const p = file.attendanceRequestProofs;
    allowed = file.uploadedById === ctx.user.id || can(ctx, "org.manage") || p.some((r) => (!!me && (r.employeeId === me || r.approverEmployeeId === me)) || r.decidedById === ctx.user.id);
  } else if (file.workerDayInPhoto || file.workerDayOutPhoto) {
    // Daily workers' photos: those who manage the workers or see the team, and the person who took it.
    allowed = can(ctx, "attendance.workers") || can(ctx, "attendance.view_all") || file.uploadedById === ctx.user.id;
  } else if (file.resumeSubmission) {
    // A resume (Careers): whoever uploaded it, and those who see all resumes.
    allowed = file.resumeSubmission.uploadedById === ctx.user.id || can(ctx, "careers.manage");
  } else if (file.jobOpeningJd) {
    // The JD of an open position (Careers): the whole team once it is published; drafts and closed ones, administrators.
    allowed = can(ctx, "careers.manage") || (file.jobOpeningJd.status !== "DRAFT" && can(ctx, "careers.use"));
  } else if (file.conveyanceBill) {
    // A conveyance bill: the person who claimed it and those who approve claims.
    allowed = file.conveyanceBill.employeeId === me || can(ctx, "payroll.manage");
  } else if (file.clientDueInvoice) {
    // An invoice copy: those with the Fees & dues right for the clients they see, and whoever follows up the payment.
    allowed = (!!me && file.clientDueInvoice.client.debtor?.ownerEmployeeId === me) ||
      (can(ctx, "dues.manage") && !!(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: file.clientDueInvoice.clientId }] }, select: { id: true } })));
  } else if (file.taskAttachment) {
    const task = file.taskAttachment.task;
    allowed = (can(ctx, "tasks.view_all") && !!(await prisma.task.findFirst({ where: { AND: [taskScope(ctx), { id: task.id }] }, select: { id: true } }))) || task.createdById === ctx.user.id || task.makerEmployeeId === me || task.checkerEmployeeId === me || task.assignments.some((a) => a.employeeId === me);
  } else if (clientOwner) {
    // Client documents: whoever may open the client — all clients for leads, the allocated team for
    // everyone else (tracker S.No. 72: view and download the RC and other documents, no editing).
    allowed = seesFirm(ctx, "clients.view_all") || (can(ctx, "clients.use") && !!(await prisma.client.findFirst({ where: { AND: [clientScope(ctx), { id: clientOwner }] }, select: { id: true } })));
  } else {
    // Organization documents: internal staff with client access.
    allowed = can(ctx, "clients.view_all");
  }
  if (!allowed) return new NextResponse("Not found", { status: 404 });

  // `?inline=1` opens a PDF or image in the browser (assistant "Open"); anything else always downloads.
  const inline = new URL(req.url).searchParams.get("inline") === "1" && (file.mimeType === "application/pdf" || /^image\/(png|jpeg|webp|gif)$/.test(file.mimeType));
  const url = await createDownloadUrl(file.objectKey, file.originalFileName, { inline });
  return NextResponse.redirect(url, { headers: { "Cache-Control": "no-store" } });
}
