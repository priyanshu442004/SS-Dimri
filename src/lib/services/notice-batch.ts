import "server-only";
import { prisma } from "@/lib/db";
import { notifyEmployees, notifyRoles } from "./notifications";

// Notices of one sweep, collected per person and sent as one when there are several (client, 12 Dec 2026:
// a filing season creates hundreds of compliance tasks at once — nobody should get hundreds of notices).

type Note = { type: string; title: string; body?: string; link: string };
const ADMINS = "@admins";

export class NoticeBatch {
  private byTarget = new Map<string, { type: string; notes: Note[] }[]>();

  /** `employeeId`, or null for the owner / administrators. */
  add(employeeId: string | null, note: Note) {
    const k = employeeId ?? ADMINS;
    const list = this.byTarget.get(k) ?? [];
    const group = list.find((g) => g.type === note.type);
    if (group) group.notes.push(note);
    else list.push({ type: note.type, notes: [note] });
    this.byTarget.set(k, list);
  }

  /** One notice per person and kind: the original when alone, else "N …" with the titles listed. */
  async send(organizationId: string, summary: (type: string, n: number) => { title: string; link: string }) {
    if (!this.byTarget.size) return;
    await prisma.$transaction(async (tx) => {
      for (const [target, groups] of this.byTarget) {
        for (const g of groups) {
          const s = summary(g.type, g.notes.length);
          const note = g.notes.length === 1 ? g.notes[0] : { type: g.type, title: s.title, body: listOf(g.notes.map((n) => n.title)), link: s.link };
          if (target === ADMINS) await notifyRoles(tx, organizationId, ["OWNER", "ADMIN"], note);
          else await notifyEmployees(tx, organizationId, [target], note);
        }
      }
    }, { timeout: 30_000 });
    this.byTarget.clear();
  }
}

const MAX_LISTED = 12;
function listOf(titles: string[]) {
  return titles.slice(0, MAX_LISTED).join(" · ") + (titles.length > MAX_LISTED ? ` · and ${titles.length - MAX_LISTED} more` : "");
}
