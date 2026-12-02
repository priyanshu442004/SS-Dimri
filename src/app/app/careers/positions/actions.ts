"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { BusinessRuleError, parseForm, safeAction, type ActionState } from "@/lib/actions";
import { actionContext } from "@/lib/session";
import { hasFile } from "@/lib/services/files";
import { createPosition, deletePosition, positionDetail, positionSchema, setPositionStatus, updatePosition } from "@/lib/services/job-openings";

const isId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);
// "layout": the Careers page and every position page.
const done = () => revalidatePath("/app/careers", "layout");

function jdFile(fd: FormData) {
  const files = fd.getAll("jd").filter(hasFile);
  if (files.length > 1) throw new BusinessRuleError("Attach one JD file.");
  return files[0] ?? null;
}

/** Create (id null) or edit an open position; then its page opens. */
export async function savePositionAction(id: string | null, _p: ActionState, fd: FormData): Promise<ActionState> {
  const parsed = parseForm(positionSchema, fd);
  if (!parsed.success) return parsed.state;
  let created: string | null = null;
  const r = await safeAction(async () => {
    if (id !== null && !isId(id)) throw new BusinessRuleError("Position not found.");
    const ctx = await actionContext("careers.manage");
    if (id === null) {
      const p = await createPosition(ctx, parsed.data, jdFile(fd));
      created = p.id;
      done();
      return;
    }
    await updatePosition(ctx, id, parsed.data, jdFile(fd));
    created = id;
    done();
  });
  if (created) redirect(`/app/careers/positions/${created}?saved=${id ? "updated" : parsed.data.publish ? "published" : "draft"}`);
  return r;
}

export async function setPositionStatusAction(id: string, status: "OPEN" | "CLOSED"): Promise<ActionState> {
  return safeAction(async () => {
    if (!isId(id)) throw new BusinessRuleError("Position not found.");
    const ctx = await actionContext("careers.manage");
    const before = await positionDetail(ctx, id);
    const p = await setPositionStatus(ctx, id, status);
    done();
    if (status === "CLOSED") return { ok: true, message: `“${p.title}” is closed. It takes no new resumes; the ones already uploaded stay here to review.` };
    return { ok: true, message: before?.publishedAt ? `“${p.title}” is open again — the team has been told and can upload resumes.` : `“${p.title}” is published — the whole team can see it and upload resumes.` };
  });
}

export async function deletePositionAction(id: string): Promise<ActionState> {
  let removed = false;
  const r = await safeAction(async () => {
    if (!isId(id)) throw new BusinessRuleError("Position not found.");
    const ctx = await actionContext("careers.manage");
    await deletePosition(ctx, id);
    removed = true;
    done();
  });
  if (removed) redirect("/app/careers?tab=positions");
  return r;
}
