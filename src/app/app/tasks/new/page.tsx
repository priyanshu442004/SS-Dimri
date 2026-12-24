import { can } from "@/lib/permissions";
import { requireCapability } from "@/lib/session";
import { dateTimeLocalInTz } from "@/lib/dates";
import { taskEmployeeOptions, visibleClientOptions } from "@/lib/services/lookups";
import { Card, PageHeader } from "@/components/ui";
import { TaskForm } from "./task-form";
import { ListPlus } from "lucide-react";
import { prisma } from "@/lib/db";
import { ordersFor } from "@/lib/services/task-order";
import type { WorkLoad } from "./order-fields";

export default async function NewTaskPage({ searchParams }: PageProps<"/app/tasks/new">) {
  const ctx = await requireCapability("tasks.create");
  const sp = await searchParams;
  const [employees, clients, items, workTypes] = await Promise.all([
    taskEmployeeOptions(ctx), visibleClientOptions(ctx),
    prisma.complianceItem.findMany({ orderBy: { sortOrder: "asc" }, select: { department: true, name: true } }),
    prisma.workType.findMany({ where: { organizationId: ctx.organization.id, isActive: true }, orderBy: { sortOrder: "asc" }, select: { name: true } }),
  ]);
  // Standard tasks (tracker S.No. 95): the compliance master by department, then the firm's types of work.
  const groups = new Map<string, string[]>();
  for (const i of items) groups.set(i.department, [...(groups.get(i.department) ?? []), i.name]);
  const standardTasks = [...[...groups.entries()].map(([group, list]) => ({ group, items: [...new Set(list)] })), { group: "Accounts & other work", items: [...new Set(workTypes.map((w) => w.name))] }].filter((g) => g.items.length);
  // A lead sees what the chosen people already have, in order (P1, P2 …).
  const lead = can(ctx, "tasks.review");
  const orders = lead ? await ordersFor(ctx.organization.id, employees.map((e) => e.value)) : new Map();
  const load: WorkLoad = Object.fromEntries(employees.filter((e) => orders.has(e.value)).map((e) => {
    const list = orders.get(e.value)!;
    return [e.value, { name: e.label.split(" — ")[0], count: list.length, tasks: list.slice(0, 4).map((t: { title: string }) => t.title) }];
  }));
  const person = typeof sp.person === "string" && employees.some((e) => e.value === sp.person) ? sp.person : "";
  // A task made from a client observation or from a line of the Client Pending Report (tracker S.No. 210).
  const text = (k: string, max: number) => (typeof sp[k] === "string" ? (sp[k] as string).trim().slice(0, max) : "");
  const observation = text("observation", 36);
  // The pending report knows the client by name only.
  const clientName = text("clientName", 200).toLowerCase();
  const client = text("client", 36) || (clientName ? clients.find((c) => c.label.split(" — ")[0].trim().toLowerCase() === clientName || c.label.trim().toLowerCase() === clientName)?.value ?? "" : "");
  return (
    <>
      <PageHeader icon={<ListPlus />} title="New task" back={{ href: "/app/tasks", label: "Tasks" }} description="Quick create: a title or a voice note, and an assignee, are enough. Add details, images or documents as needed." />
      <Card className="max-w-4xl">
        <TaskForm employees={employees} clients={clients} defaultClient={client} defaultTitle={text("title", 200)} defaultDetails={text("details", 2000)} observation={/^[0-9a-f-]{36}$/i.test(observation) ? observation : ""} now={dateTimeLocalInTz(new Date(), ctx.organization.timezone)} timezone={ctx.organization.timezone} canShare={lead} defaultPerson={person} load={load} standardTasks={standardTasks} />
      </Card>
    </>
  );
}
