import { can, isAttendanceOnly, type Capability, type Member } from "@/lib/permissions";
import { AI_PRODUCTS } from "@/lib/ai-products";

export type NavItem = { href: string; label: string; icon: string; section: string };

const ITEMS: (NavItem & { cap?: Capability })[] = [
  { href: "/app", label: "Dashboard", icon: "home", section: "Overview", cap: "dashboard.use" },
  { href: "/app/reporting", label: "AI reporting", icon: "chart", section: "Overview", cap: "assistant.use" },
  { href: "/app/assistant", label: "AI assistant", icon: "sparkles", section: "Overview", cap: "assistant.chat" },
  { href: "/app/notifications", label: "Notifications", icon: "bell", section: "Overview" },
  { href: "/app/compliances/due", label: "Compliance due dates", icon: "calendar", section: "Overview", cap: "compliance.use" },
  { href: "/app/reminders", label: "Reminders", icon: "calendar", section: "Overview", cap: "compliance.use" },
  // Workflow automation (the AI products): the demo login only (see AI_PRODUCTS_EMAILS).
  ...AI_PRODUCTS.map((p) => ({ href: `/app/ai-products/${p.slug}`, label: p.short, icon: p.icon, section: "Workflow automation", cap: "ai_products.use" as const })),
  { href: "/app/clients", label: "Clients", icon: "building", section: "Clients", cap: "clients.use" },
  { href: "/app/observations", label: "Client observations", icon: "message", section: "Clients", cap: "observations.use" },
  { href: "/app/reports/clients", label: "Client reports", icon: "chart", section: "Clients", cap: "reports.client" },
  { href: "/app/dues", label: "Debtors & fees", icon: "wallet", section: "Clients", cap: "dues.manage" },
  // Trackers menu (tracker S.No. 133): returns & compliances step by step, and the utility bills (inside it since 21 Dec 2026).
  { href: "/app/trackers", label: "Trackers", icon: "list", section: "Trackers", cap: "tasks.use" },
  { href: "/app/allocations", label: "Team allocation", icon: "users", section: "Work", cap: "allocations.use" },
  // Tracker S.No. 105, 106, 128: bulk allocation, transfer of clients and temporary handover, one click away.
  { href: "/app/allocations/bulk", label: "Bulk allocate / transfer", icon: "users", section: "Work", cap: "allocations.manage" },
  { href: "/app/allocations/report", label: "Allocation reports", icon: "chart", section: "Work", cap: "allocations.view_all" },
  { href: "/app/tasks", label: "Tasks", icon: "list", section: "Work", cap: "tasks.use" },
  { href: "/app/timesheet", label: "Timesheet", icon: "clock", section: "Work", cap: "timesheet.fill_own" },
  // Exception reports (8 Dec 2026): Team Leads and administrators only (extra.lead).
  { href: "/app/exceptions", label: "Exception reports", icon: "alert", section: "Work", cap: "timesheet.fill_own" },
  { href: "/app/pending", label: "Pending tracker", icon: "flag", section: "Work", cap: "pending.manage_own" },
  { href: "/app/attendance", label: "Attendance", icon: "calendar", section: "People", cap: "attendance.mark_own" },
  { href: "/app/payroll", label: "Payroll", icon: "wallet", section: "People", cap: "payroll.view_own" },
  { href: "/app/rules", label: "Office rules", icon: "book", section: "People", cap: "attendance.mark_own" },
  { href: "/app/resignation", label: "Resignation", icon: "file", section: "People", cap: "attendance.mark_own" },
  { href: "/app/assets", label: "Assets", icon: "package", section: "People", cap: "app.use" },
  { href: "/app/employees", label: "Employees", icon: "id", section: "People", cap: "employees.view" },
  { href: "/app/access", label: "Client & team access", icon: "shield", section: "People", cap: "access.manage" },
  { href: "/app/careers", label: "Careers", icon: "career", section: "People", cap: "careers.use" },
  { href: "/app/services", label: "Services & departments", icon: "briefcase", section: "Setup", cap: "services.manage" },
  { href: "/app/compliances", label: "Compliance", icon: "book", section: "Setup", cap: "compliance.use" },
  { href: "/app/data-checks", label: "Set-up checks", icon: "alert", section: "Setup", cap: "org.manage" },
  { href: "/app/settings", label: "Settings", icon: "settings", section: "Setup", cap: "org.manage" },
];

/** Sidebar words start with a capital (client, 4 Dec 2026): "Fees & dues" → "Fees & Dues". "AI", "GST" stay as they are. */
export const titleWords = (s: string) => s.replace(/(^|[\s/(-])(\p{Ll})/gu, (_, p: string, c: string) => p + c.toUpperCase());

export function navFor(member: Member, awaitingApproval: boolean, hasEmployee: boolean, extra: { bills?: boolean; lead?: boolean; debtors?: boolean } = {}): NavItem[] {
  return navItems(member, awaitingApproval, hasEmployee, extra).map((i) => ({ ...i, label: titleWords(i.label), section: titleWords(i.section) }));
}

function navItems(member: Member, awaitingApproval: boolean, hasEmployee: boolean, extra: { bills?: boolean; lead?: boolean; debtors?: boolean }): NavItem[] {
  if (awaitingApproval) return [{ href: "/app/onboarding", label: "My onboarding", icon: "id", section: "Getting started" }];
  // Caretaker, driver: attendance (and their salary), their profile and the office rules, nothing else (25 Dec 2026).
  if (isAttendanceOnly(member)) {
    const own = ITEMS.filter((i) => ["/app/attendance", "/app/payroll", "/app/rules"].includes(i.href) && (!i.cap || can(member, i.cap)));
    return [...own, { href: "/app/profile", label: "My profile", icon: "id", section: "People" }];
  }
  // Debtors: also for anyone who follows up a client's payment. Trackers holds the utility bills: also for anyone who is Maker, Checker or Owner of a bill.
  const items = ITEMS.filter((i) => (i.href !== "/app/exceptions" || extra.lead) && (!i.cap || can(member, i.cap) || (i.href === "/app/trackers" && extra.bills) || (i.href === "/app/dues" && extra.debtors)));
  const after = items.findIndex((i) => i.href === "/app/notifications") + 1;
  items.splice(after, 0, { href: "/app/profile", label: "My profile", icon: "id", section: "Overview" });
  if (hasEmployee) items.splice(after + 1, 0, { href: "/app/onboarding", label: "My employee record", icon: "file", section: "Overview" });
  return items;
}
