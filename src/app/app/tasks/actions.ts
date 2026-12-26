"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { parseForm, safeAction, zCheckbox, zOptionalText, type ActionState } from "@/lib/actions";
import { prisma } from "@/lib/db";
import { actionContext } from "@/lib/session";
import {
  addAttachment,
  addReminders,
  addRemark,
  cancelReminder,
  createTask,
  giveWaitingTasks,
  notAllocatedWhere,
  performTaskAction,
  setAssignees,
  setClientSharing,
  setTaskStage,
  taskSchema,
  editTask,
  taskEditSchema,
} from "@/lib/services/tasks";
import { decideEscalation, decideEscalationSchema, escalateSchema, escalateTask, withdrawEscalation } from "@/lib/services/task-escalations";
import { LAST } from "@/lib/domain/task-order";
import { moveTask } from "@/lib/services/task-order";
import { linkObservationTask } from "@/lib/services/observations";
import { hasFile } from "@/lib/services/files";
import { setFlash } from "@/lib/flash";

/** More tasks for the same people, entered on the same form: each becomes its own task, next in the order (21 Dec 2026). */
const moreTasksSchema = z.array(z.object({
  title: z.string().trim().min(1).max(200),
  priority: z.enum(["URGENT", "HIGH", "MEDIUM", "LOW"]),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).or(z.literal("")),
})).max(20, "At most 20 more tasks at a time");

function moreTasks(fd: FormData): z.infer<typeof moreTasksSchema> | null {
  const raw = fd.get("moreTasks");
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = moreTasksSchema.safeParse((JSON.parse(raw) as { title?: string }[]).filter((t) => t.title?.trim()));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function createTaskAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(taskSchema, fd);
  if (!parsed.success) return parsed.state;
  const more = moreTasks(fd);
  if (!more) return { ok: false, message: "Check the additional tasks: each needs a name (up to 200 letters), at most 20 at a time." };
  // Order of work: P1, P2 … chosen by a lead for the first task; the next ones follow it.
  const order = /^\d{1,4}$/.test(String(fd.get("order") ?? "")) ? Number(fd.get("order")) || null : null;
  const ids: string[] = [];
  const clients = [...new Set([...parsed.data["clientIds[]"], ...(parsed.data.clientId ? [parsed.data.clientId] : [])])];
  const observation = /^[0-9a-f-]{36}$/i.test(String(fd.get("observationId") ?? "")) ? String(fd.get("observationId")) : null;
  const r = await safeAction(async () => {
    const ctx = await actionContext("tasks.create");
    // One task per client, each with the same details, people, reminders and attachments, so each
    // client's work, portal and timesheet stay separate.
    const place = () => (order === null ? null : order >= LAST ? LAST : order + ids.length);
    for (const clientId of clients.length ? clients : [undefined]) {
      ids.push((await createTask(ctx, { ...parsed.data, clientId, ...(clients.length > 1 ? { clientServiceId: undefined } : {}) }, fd, place())).id);
    }
    if (observation) await linkObservationTask(ctx, observation, ids[0]);
    // The additional tasks share the people, clients, maker and checker; notes and files belong to the first.
    for (const t of more) {
      for (const clientId of clients.length ? clients : [undefined]) {
        const v = { ...parsed.data, clientId, clientServiceId: undefined, title: t.title, description: undefined, priority: t.priority === "URGENT" ? "HIGH" as const : t.priority, isAsap: t.priority === "URGENT", dueAt: t.dueAt || undefined, writingForRemark: undefined, writingFromRemark: undefined, "remindAt[]": [] };
        ids.push((await createTask(ctx, v, new FormData(), place())).id);
      }
    }
  });
  if (r.ok === false) {
    if (ids.length) {
      await setFlash(`${ids.length} of ${(clients.length || 1) * (more.length + 1)} tasks were created before an error: ${r.message ?? "please check"}`);
      redirect("/app/tasks");
    }
    return r;
  }
  if (ids.length > 1) {
    await setFlash(more.length ? `${ids.length} tasks created${clients.length > 1 ? ", one for each client" : ""}, in the order you gave them.` : `${ids.length} tasks created, one for each client.`);
    redirect("/app/tasks");
  }
  await setFlash("Task created.");
  redirect(`/app/tasks/${ids[0]}`);
}

const actionSchema = z.object({
  action: z.enum(["start", "hold", "wait_client", "wait_team", "submit", "approve", "request_changes", "cancel", "reopen"]),
  comment: zOptionalText(2000),
  // Approve: the ARN / Ack. / Token / SRN and the day; cancel: why (client, 26 Dec 2026).
  reference: zOptionalText(100),
  filedOn: zOptionalText(10),
  cancelReason: zOptionalText(24),
});

export async function taskTransitionAction(taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(actionSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.update_assigned");
    const logged = await performTaskAction(ctx, taskId, parsed.data.action, parsed.data.comment, parsed.data);
    revalidatePath("/app/trackers");
    revalidatePath("/app/compliances");
    revalidatePath("/app/tasks", "layout");
    revalidatePath("/app/timesheet");
    if (parsed.data.action === "approve") return { ok: true, message: "Approved." };
    if (parsed.data.action === "cancel") return { ok: true, message: "Cancelled. The reason is kept on the task, and it will not be created again." };
    if (parsed.data.action === "request_changes") return { ok: true, message: "Sent back with your remark." };
    return { ok: true, message: logged ? `Sent for review. ${Math.floor(logged / 60)}h ${String(logged % 60).padStart(2, "0")}m added to your timesheet.` : parsed.data.action === "submit" ? "Sent for review." : "Task updated." };
  });
}

const reviewSchema = z.object({
  action: z.enum(["approve", "request_changes", "cancel"]),
  items: z.array(z.object({ id: z.uuid(), reference: z.string().max(100).optional(), filedOn: z.string().max(10).optional() })).min(1, "Tick the tasks first").max(200, "At most 200 tasks at a time"),
  comment: z.string().max(2000).optional(),
});

/**
 * One or many tasks from the review list: approve (a return with its number), send back with a remark, or not
 * applicable. Each task stands on its own: one that cannot be approved stays in the list and says why.
 */
export async function reviewTasksAction(input: z.input<typeof reviewSchema>): Promise<ActionState & { failed?: string[] }> {
  const parsed = reviewSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the list." };
  const { action, items } = parsed.data;
  const comment = parsed.data.comment?.trim() || undefined;
  if (action !== "approve" && !comment) return { ok: false, message: action === "cancel" ? "Write why it is not applicable." : "Write what needs to change." };
  const failed: string[] = [];
  let done = 0;
  const r = await safeAction(async () => {
    const ctx = await actionContext("tasks.update_assigned");
    const queue = [...items];
    const worker = async () => {
      for (let i = queue.shift(); i; i = queue.shift()) {
        const item = i;
        const one = await safeAction(async () => {
          await performTaskAction(ctx, item.id, action, comment, action === "approve" ? { reference: item.reference, filedOn: item.filedOn } : { cancelReason: "NOT_APPLICABLE" });
        });
        if (one.ok === false) failed.push(`${(await titleOf(ctx.organization.id, item.id)) ?? "A task"}: ${one.message ?? "not saved"}`);
        else done += 1;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
    refreshWork();
    revalidatePath("/app/trackers");
    revalidatePath("/app/compliances");
  });
  if (r.ok === false) return r;
  const did = action === "approve" ? "approved" : action === "cancel" ? "marked not applicable" : "sent back";
  if (items.length === 1) return failed.length ? { ok: false, message: failed[0].replace(/^.*?: (?=Enter |Choose |Write |The |This |You |Only )/, "") } : { ok: true, message: action === "approve" ? "Approved." : action === "cancel" ? "Marked not applicable." : "Sent back with your remark." };
  return { ok: done > 0, message: failed.length ? `${done} of ${items.length} ${did}. ${failed.length} not done: see the reasons above the list.` : `${done} tasks ${did}.`, failed };
}

const titleOf = async (organizationId: string, id: string) => {
  const t = await prisma.task.findFirst({ where: { id, organizationId }, select: { title: true } });
  return t?.title ?? null;
};

const giveSchema = z.object({ clientIds: z.array(z.uuid()).min(1).max(500), employeeId: z.uuid() });

/** The waiting tasks of the ticked clients, to one person. */
export async function giveWaitingTasksAction(input: z.input<typeof giveSchema>): Promise<ActionState> {
  const parsed = giveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Tick the clients and choose a person." };
  return safeAction(async () => {
    const ctx = await actionContext("tasks.review");
    const tasks = await prisma.task.findMany({ where: { AND: [notAllocatedWhere(ctx), { clientId: { in: parsed.data.clientIds } }] }, select: { id: true } });
    const r = await giveWaitingTasks(ctx, tasks.map((t) => t.id), parsed.data.employeeId);
    refreshWork();
    return { ok: true, message: `${r.given} task${r.given === 1 ? "" : "s"} given to ${r.name}.` };
  });
}

export async function editTaskAction(taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(taskEditSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.create");
    const n = await editTask(ctx, taskId, parsed.data);
    revalidatePath(`/app/tasks/${taskId}`);
    return { ok: true, message: n ? "Task updated. The people on it were told." : "Nothing was changed." };
  });
}

const remarkSchema = z.object({ note: z.string().min(1, "Write a remark, or record a voice note").max(2000), clientVisible: zCheckbox.optional() });

export async function addRemarkAction(taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(remarkSchema, fd);
  const file = fd.get("attachment");
  const voiceNotes = fd.getAll("voiceNotes").filter(hasFile);
  if (!parsed.success && !hasFile(file) && !voiceNotes.length) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.update_assigned");
    if (parsed.success) await addRemark(ctx, taskId, parsed.data.note, !!parsed.data.clientVisible);
    if (hasFile(file)) await addAttachment(ctx, taskId, file);
    for (const v of voiceNotes) await addAttachment(ctx, taskId, v);
    revalidatePath(`/app/tasks/${taskId}`);
    return { ok: true, message: "Added." };
  });
}

const assignSchema = z.object({
  "assigneeIds[]": z.array(z.uuid()).default([]),
  makerEmployeeId: z.uuid().optional(),
  checkerEmployeeId: z.uuid().optional(),
});

export async function setAssigneesAction(taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(assignSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.create");
    await setAssignees(ctx, taskId, parsed.data["assigneeIds[]"], parsed.data.makerEmployeeId, parsed.data.checkerEmployeeId);
    revalidatePath(`/app/tasks/${taskId}`);
    return { ok: true, message: "Assignment updated." };
  });
}

const reminderSchema = z.object({
  "remindAt[]": z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter date and time")).min(1, "Choose at least one date and time"),
  audience: z.enum(["me", "team"]).default("team"),
  note: zOptionalText(300),
});

export async function addReminderAction(taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(reminderSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.update_assigned");
    await addReminders(ctx, taskId, parsed.data["remindAt[]"], parsed.data.audience, parsed.data.note);
    revalidatePath(`/app/tasks/${taskId}`);
    return { ok: true, message: parsed.data["remindAt[]"].length > 1 ? "Reminders set." : "Reminder set." };
  });
}

export async function cancelReminderAction(taskId: string, reminderId: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.update_assigned");
    await cancelReminder(ctx, taskId, reminderId);
    revalidatePath(`/app/tasks/${taskId}`);
    return { ok: true, message: "Reminder removed." };
  });
}

const sharingSchema = z.object({ clientVisible: zCheckbox.optional(), requestReview: zCheckbox.optional() });

export async function setClientSharingAction(taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(sharingSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.review");
    await setClientSharing(ctx, taskId, { clientVisible: !!parsed.data.clientVisible, requestReview: !!parsed.data.requestReview });
    revalidatePath(`/app/tasks/${taskId}`);
    return { ok: true, message: "Client sharing updated." };
  });
}

const stageSchema = z.object({ stageNo: z.coerce.number().int().min(0).max(30), note: zOptionalText(1000), reference: zOptionalText(100), filedOn: zOptionalText(10) });

/** Work step reached on a compliance / notice task, with the evidence noted (compliance rules, Dec 2026). */
export async function setTaskStageAction(taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(stageSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    await setTaskStage(ctx, taskId, parsed.data.stageNo, parsed.data.note, parsed.data);
    revalidatePath(`/app/tasks/${taskId}`);
    revalidatePath("/app/compliances");
    revalidatePath("/app/timesheet");
    revalidatePath("/app/trackers");
    return { ok: true, message: "Step updated." };
  });
}

// ------------------------------------------------- order of work and escalation (client, 21 Dec 2026)

function refreshWork(taskId?: string) {
  revalidatePath("/app/tasks", "layout");
  revalidatePath("/app/timesheet");
  revalidatePath("/app/notifications");
  if (taskId) revalidatePath(`/app/tasks/${taskId}`);
}

/** Move a task to a place in the person's order of work (1 = do first). */
export async function moveTaskAction(employeeId: string, taskId: string, to: number): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use"); // a Team Lead for their line, an administrator for everyone: checked in the service
    const r = await moveTask(ctx, employeeId, taskId, Math.max(1, Math.trunc(Number(to)) || 1));
    refreshWork();
    return { ok: true, message: `Now P${r.place} for ${r.name}.` };
  });
}

export async function escalateTaskAction(taskId: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(escalateSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    const to = await escalateTask(ctx, taskId, parsed.data);
    refreshWork(taskId);
    return { ok: true, message: `Sent to ${to ?? "your Team Lead"} with your reason. You will be told what is decided; until then the task stays with you.` };
  });
}

export async function withdrawEscalationAction(id: string): Promise<ActionState> {
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    await withdrawEscalation(ctx, id);
    refreshWork();
    return { ok: true, message: "Taken back. The task stays with you." };
  });
}

export async function decideEscalationAction(id: string, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(decideEscalationSchema, fd);
  if (!parsed.success) return parsed.state;
  return safeAction(async () => {
    const ctx = await actionContext("tasks.use");
    const message = await decideEscalation(ctx, id, parsed.data);
    refreshWork();
    return { ok: true, message };
  });
}
