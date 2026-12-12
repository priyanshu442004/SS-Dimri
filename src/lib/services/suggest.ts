import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { searchItems } from "@/lib/domain/search-match";
import type { SuggestKind, Suggestion } from "@/lib/domain/suggest";
import { employeeScope } from "@/lib/hierarchy";
import { can, type Capability } from "@/lib/permissions";
import type { AppContext } from "@/lib/session";
import { canManageCareers } from "./careers";
import { clientScope } from "./clients";
import { taskScope } from "./tasks";
import { clientSearchText, personSearchText } from "./text-search";

// Suggestions shown under the search boxes while typing. Only records the person may open: the same scopes
// as the lists themselves (hidden clients / staff and a Team Lead's line included).

const PER_KIND = 8;
const RECENT_TASKS = 1500;
const RECENT_RESUMES = 3000;

const personSelect = { id: true, firstName: true, lastName: true, permanentEmployeeCode: true, temporaryEmployeeCode: true, designation: { select: { name: true } } } satisfies Prisma.EmployeeSelect;
type PersonRow = Prisma.EmployeeGetPayload<{ select: typeof personSelect }>;
const fullName = (e: { firstName: string; lastName: string | null }) => `${e.firstName} ${e.lastName ?? ""}`.trim();
const personSuggestion = (e: PersonRow): Suggestion => ({ kind: "staff", id: e.id, label: fullName(e), sub: e.permanentEmployeeCode ?? e.temporaryEmployeeCode ?? e.designation?.name ?? null, href: `/app/employees/${e.id}` });

/** The people a list page shows, as suggestions for its own search box. */
export async function staffSuggestions(where: Prisma.EmployeeWhereInput): Promise<Suggestion[]> {
  return (await prisma.employee.findMany({ where, orderBy: [{ firstName: "asc" }, { lastName: "asc" }], select: personSelect })).map(personSuggestion);
}

const FINDERS: Record<SuggestKind, (ctx: AppContext, q: string) => Promise<Suggestion[]>> = {
  async clients(ctx, q) {
    const rows = await prisma.client.findMany({
      where: clientScope(ctx), orderBy: { tradeName: "asc" },
      select: { id: true, tradeName: true, legalName: true, clientCode: true, pan: true, gstRegistrations: { select: { gstin: true } } },
    });
    return searchItems(rows, q, (c) => [clientSearchText(c), c.pan, ...c.gstRegistrations.map((g) => g.gstin)].filter(Boolean).join(" ")).slice(0, PER_KIND)
      .map((c) => ({ kind: "clients", id: c.id, label: c.tradeName, sub: c.clientCode, href: `/app/clients/${c.id}` }));
  },
  async staff(ctx, q) {
    const rows = await prisma.employee.findMany({ where: employeeScope(ctx), orderBy: [{ firstName: "asc" }, { lastName: "asc" }], select: personSelect });
    return searchItems(rows, q, personSearchText).slice(0, PER_KIND).map(personSuggestion);
  },
  async tasks(ctx, q) {
    if (!can(ctx, "tasks.use")) return [];
    const rows = await prisma.task.findMany({ where: taskScope(ctx), orderBy: { updatedAt: "desc" }, take: RECENT_TASKS, select: { id: true, title: true, client: { select: { tradeName: true } } } });
    return searchItems(rows, q, (t) => `${t.title} ${t.client?.tradeName ?? ""}`).slice(0, PER_KIND)
      .map((t) => ({ kind: "tasks", id: t.id, label: t.title, sub: t.client?.tradeName ?? null, href: `/app/tasks/${t.id}` }));
  },
  async resumes(ctx, q) {
    if (!can(ctx, "careers.use")) return [];
    const rows = await prisma.resumeSubmission.findMany({
      where: { organizationId: ctx.organization.id, ...(canManageCareers(ctx) ? {} : { uploadedById: ctx.user.id }) },
      orderBy: { createdAt: "desc" }, take: RECENT_RESUMES, select: { id: true, ref: true, candidateName: true, candidateEmail: true, referrerName: true, position: { select: { title: true } } },
    });
    return searchItems(rows.filter((r) => r.candidateName), q, (r) => `${r.candidateName} ${r.ref} ${r.candidateEmail ?? ""} ${r.referrerName ?? ""} ${r.position?.title ?? ""}`).slice(0, PER_KIND)
      .map((r) => ({ kind: "resumes", id: r.id, label: r.candidateName!, sub: r.position?.title ?? r.ref, value: r.ref }));
  },
  async assets(ctx, q) {
    if (!can(ctx, "assets.manage")) return [];
    const rows = await prisma.officeAsset.findMany({ where: { organizationId: ctx.organization.id }, orderBy: { code: "asc" }, select: { id: true, code: true, description: true, serialNo: true } });
    return searchItems(rows, q, (a) => `${a.description} ${a.code} ${a.serialNo ?? ""}`).slice(0, PER_KIND).map((a) => ({ kind: "assets", id: a.id, label: a.description, sub: a.code, value: a.code }));
  },
};

/** Which page rights open the record itself; without them the suggestion only fills the box. */
const OPENS: Partial<Record<SuggestKind, Capability>> = { clients: "clients.use", staff: "employees.view", tasks: "tasks.use" };

export async function suggest(ctx: AppContext, kinds: SuggestKind[], q: string): Promise<Suggestion[]> {
  const found = (await Promise.all(kinds.map((k) => FINDERS[k](ctx, q)))).flat();
  return found.map((s) => { const right = s.kind && OPENS[s.kind]; return right && !can(ctx, right) ? { ...s, href: undefined } : s; });
}
