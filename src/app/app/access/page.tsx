import { filterItems } from "@/lib/domain/search-match";
import { SearchBox } from "@/components/suggest-input";
import type { Metadata } from "next";
import Link from "next/link";
import { clsx } from "clsx";
import { EyeOff, ShieldCheck, UserRound, Users, UsersRound } from "lucide-react";
import { requireCapability } from "@/lib/session";
import { formatDateTime } from "@/lib/dates";
import { Notice, PageHeader } from "@/components/ui";
import { parseScope } from "@/lib/domain/access-restrictions";
import { accessRule, accessScopes, type Scope } from "@/lib/services/access-restrictions";
import { saveAccessRuleAction } from "./actions";
import { AccessForm } from "./access-form";

export const metadata: Metadata = { title: "Client & team access" };

// Client & team access (client feedback 7 Dec 2026): pick a role, a team or one person, then untick the
// staff members and clients they must not see. Since 8 Dec: Select All / Select Manually per list. Everyone keeps seeing themselves; owners and
// administrators always see everything. What is hidden disappears from lists, pickers, reports and exports.
export default async function AccessPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("access.manage");
  const sp = await searchParams;
  const { roles, teams, people } = await accessScopes(ctx);
  const picked = parseScope(sp.kind, sp.key) ?? { kind: "ROLE" as const, key: "STAFF" };
  const all = [...roles, ...teams, ...people];
  const current = all.find((s) => s.kind === picked.kind && s.key === picked.key) ?? roles[2];
  const rule = await accessRule(ctx, current.kind, current.key);
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const active = all.filter((s) => s.hiddenEmployees || s.hiddenClients);

  return (
    <>
      <PageHeader icon={<ShieldCheck />} title="Client & team access" back={{ href: "/app/employees", label: "Employees" }}
        description="Choose who the rule is for — everyone of a role, a whole team, or one person — then, under Select Clients and Select Staff, choose Select All or Select Manually and tick the ones they may see. Owners and administrators always see everything; nobody is hidden from themselves." />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <nav aria-label="Who the access rule is for" className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <ScopeGroup title="By role" icon={<UsersRound />} scopes={roles} current={current} />
          {teams.length > 0 && <ScopeGroup title="By team" icon={<Users />} scopes={teams} current={current} />}
          <div className="rounded-xl border border-line bg-surface">
            <h2 className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted [&_svg]:size-3.5"><UserRound />By person</h2>
            <form className="border-b border-line p-2" role="search">
              <input type="hidden" name="kind" value={current.kind} /><input type="hidden" name="key" value={current.key} />
              <SearchBox key={q} defaultValue={q} placeholder="Find a person" ariaLabel="Find a person" options={people.map((p) => ({ id: p.key, label: p.label }))} className="w-full" inputClassName="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm" />
            </form>
            <ul className="max-h-72 overflow-y-auto p-1">
              {filterItems(people, q, (p) => p.label).map((s) => <ScopeLink key={s.key} s={s} current={current} />)}
            </ul>
          </div>
        </nav>

        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted">{current.kind === "ROLE" ? "Everyone with the role" : current.kind === "DEPARTMENT" ? "Everyone in the team" : "One person"}</p>
              <h2 className="font-editorial text-2xl text-ink">{current.label}</h2>
              <p className="text-xs text-muted">{current.detail}{rule.updatedAt ? ` · last changed ${formatDateTime(rule.updatedAt, ctx.organization.timezone)}` : ""}</p>
            </div>
          </div>
          {current.kind !== "MEMBER" && <Notice tone="info">A person gets every rule that fits them: their role&apos;s, their team&apos;s and their own. Something hidden by any of them stays hidden.</Notice>}
          <AccessForm key={`${current.kind}:${current.key}`} action={saveAccessRuleAction} kind={current.kind} scopeKey={current.key}
            employees={rule.employees} clients={rule.clients} hiddenEmployeeIds={rule.hiddenEmployeeIds} hiddenClientIds={rule.hiddenClientIds} manualEmployees={rule.manualEmployees} manualClients={rule.manualClients} />

          {active.length > 0 && (
            <section className="rounded-xl border border-line bg-surface">
              <h2 className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm font-semibold text-ink"><EyeOff className="size-4 text-muted" aria-hidden />Rules in force</h2>
              <ul className="divide-y divide-line text-sm">
                {active.map((s) => (
                  <li key={`${s.kind}:${s.key}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                    <Link href={href(s)} className="font-medium text-brand-700 hover:underline">{s.label}</Link>
                    <span className="text-xs text-muted">{s.kind === "ROLE" ? "Role" : s.kind === "DEPARTMENT" ? "Team" : "Person"} · {s.hiddenEmployees} staff, {s.hiddenClients} clients hidden</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

const href = (s: Scope) => `/app/access?kind=${s.kind}&key=${s.key}`;

function ScopeLink({ s, current }: { s: Scope; current: Scope }) {
  const on = s.kind === current.kind && s.key === current.key;
  const hidden = s.hiddenEmployees + s.hiddenClients;
  return (
    <li>
      <Link href={href(s)} aria-current={on ? "page" : undefined}
        className={clsx("flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm", on ? "bg-brand-700 text-white" : "text-ink hover:bg-subtle")}>
        <span className="min-w-0"><span className="block truncate">{s.label}</span><span className={clsx("block truncate text-[11px]", on ? "text-white/75" : "text-muted")}>{s.detail}</span></span>
        {hidden > 0 && <span className={clsx("shrink-0 rounded-full px-1.5 text-[10.5px] font-medium", on ? "bg-white/20 text-white" : "bg-warn-bg text-warn")} title={`${s.hiddenEmployees} staff, ${s.hiddenClients} clients hidden`}>{hidden} hidden</span>}
      </Link>
    </li>
  );
}

function ScopeGroup({ title, icon, scopes, current }: { title: string; icon: React.ReactNode; scopes: Scope[]; current: Scope }) {
  return (
    <div className="rounded-xl border border-line bg-surface">
      <h2 className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted [&_svg]:size-3.5">{icon}{title}</h2>
      <ul className="p-1">{scopes.map((s) => <ScopeLink key={s.key} s={s} current={current} />)}</ul>
    </div>
  );
}
