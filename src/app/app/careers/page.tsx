import { SearchBox } from "@/components/suggest-input";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BriefcaseBusiness, CircleAlert, FileText, FileUser, Inbox, MailWarning, Plus, Tag } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { can } from "@/lib/permissions";
import { ActionButton } from "@/components/action-button";
import { DownloadButton, EmptyState, LinkButton, Notice, PageHeader, Pagination, Stat, TabNav } from "@/components/ui";
import { CAREER_STATUSES, PAGE_SIZE, canManageCareers, careerStats, careersVersion, listResumes, parseResumeFilters, type ResumeFilters } from "@/lib/services/careers";
import { careersStaffRights } from "@/lib/services/careers-access";
import { mailboxStatus } from "@/lib/careers/mailbox";
import { resendFailedAction, saveCareersRightsAction } from "./actions";
import { CareersLive } from "./live";
import { CandidateTable, candidateHref } from "./candidate-table";
import { StaffRightsForm } from "./staff-rights";
import { listPositions } from "@/lib/services/job-openings";
import { PositionsList } from "./positions/positions-list";

export const metadata: Metadata = { title: "Careers" };

const selectCls = "h-10 rounded-lg border border-line bg-surface px-2 text-sm";


// Careers (client request 28 Nov 2026; flow reworked 2 Dec 2026). Everything starts from a position:
//   administrators (careers.manage) create positions — saved as a draft or published at once — then
//   close them when filled and open them again if needed; a position without resumes can be removed;
//   everyone opens a published position and uploads candidates' resumes there (a resume is always for a
//   position); the candidate is emailed and their reply arrives on its own (see live.tsx);
//   administrators review each position's candidates on its page, or every resume in "All resumes";
//   team members see their own uploads under "My uploads".
export default async function CareersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCapability("careers.use");
  const sp = await searchParams;
  const admin = canManageCareers(ctx);
  // Old links opened a resume in a side panel (?view=…): it has its own page now.
  if (typeof sp.view === "string" && /^[0-9a-f-]{36}$/i.test(sp.view)) redirect(candidateHref(sp.view));
  const exportAllowed = can(ctx, "careers.export");
  const positions = await listPositions(ctx);
  const open = positions.filter((p) => p.status === "OPEN");
  const defaultTab = "positions";
  const tab: "positions" | "all" | "mine" | "access" = sp.tab === "mine" ? "mine" : sp.tab === "all" && admin ? "all" : sp.tab === "access" && admin ? "access" : sp.tab === "positions" ? "positions"
    // A filtered register opens on All resumes.
    : admin && (sp.position || sp.q || sp.status || sp.mail || sp.replied) ? "all" : defaultTab;
  const f = parseResumeFilters(sp);
  const tz = ctx.organization.timezone;

  const [list, version, stats, box, unplaced, staffRights] = await Promise.all([
    tab === "positions" || tab === "access" ? { rows: [], total: 0 } : listResumes(ctx, f, { all: tab === "all" }),
    careersVersion(ctx),
    admin ? careerStats(ctx) : null,
    admin ? mailboxStatus() : null,
    admin ? prisma.resumeSubmission.count({ where: { organizationId: ctx.organization.id, positionId: null } }) : 0,
    tab === "access" ? careersStaffRights(ctx) : null,
  ]);

  const qs = (patch: Record<string, string | number | null>) => {
    const p = new URLSearchParams();
    const base: Record<string, string> = { tab: tab === defaultTab ? "" : tab, q: f.q, status: f.status, mail: f.mail, replied: f.replied, position: f.position, page: f.page > 1 ? String(f.page) : "" };
    for (const [k, v] of Object.entries({ ...base, ...patch })) if (v !== null && v !== "") p.set(k, String(v));
    const s = p.toString();
    return `/app/careers${s ? `?${s}` : ""}`;
  };
  const filterPositions = positions.map((p) => ({ id: p.id, label: `${p.title}${p.status === "OPEN" ? "" : p.status === "DRAFT" ? " (draft)" : " (closed)"}` }));
  const filtered = !!(f.q || f.status || f.mail || f.replied || f.position);

  return (
    <>
      <PageHeader icon={<FileUser />} title="Careers"
        description={admin
          ? "Create a position and publish it; the team opens it and uploads candidates' resumes there. Each candidate is emailed at once, and their reply — CTC, notice period, interview slots, location — appears on its own."
          : "Open a position to see its details and upload a candidate's resume for it. The candidate is emailed straight away, asking for their CTC, notice period, interview slots and location."}
        actions={<>
          <CareersLive initialVersion={version} admin={admin} />
          {admin && tab === "positions" && <LinkButton href="/app/careers/positions/new"><Plus className="size-4" aria-hidden /> New position</LinkButton>}
          {exportAllowed && (tab === "all" || tab === "mine") && list.total > 0 && <DownloadButton href={`/app/careers/export${qs({ page: null }).replace("/app/careers", "")}`}>Export to Excel</DownloadButton>}
        </>} />

      {admin && box && !box.configured && (
        <div className="mb-4"><Notice tone="warn">Candidates&apos; replies cannot be read: the careers mailbox is not set up on the server (IMAP settings, or the SMTP account it reuses). Emails still go out.</Notice></div>
      )}

      <div className="min-w-0 space-y-4">
        <TabNav current={tab} tabs={admin ? [
          { key: "positions", label: "Positions", href: "/app/careers", count: open.length },
          { key: "all", label: "All resumes", href: "/app/careers?tab=all", count: stats?.total },
          { key: "mine", label: "Uploaded by me", href: "/app/careers?tab=mine" },
          { key: "access", label: "Staff permissions", href: "/app/careers?tab=access" },
        ] : [
          { key: "positions", label: "Open positions", href: "/app/careers", count: open.length },
          { key: "mine", label: "My uploads", href: "/app/careers?tab=mine" },
        ]} />

        {tab === "access" && staffRights ? <StaffRightsForm action={saveCareersRightsAction} rows={staffRights} /> : tab === "positions" ? <PositionsList rows={positions} admin={admin} tz={tz} /> : <>

        {admin && stats && tab === "all" && (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Resumes (last 30 days)" value={stats.month} hint={`${stats.total} in all`} icon={<FileText />} />
            <Stat label="Candidates who replied" value={stats.replied} tone="ok" icon={<Inbox />} href={qs({ replied: f.replied === "yes" ? null : "yes", page: null })} active={f.replied === "yes"} />
            <Stat label="Not reviewed yet" value={stats.fresh} tone="info" icon={<Tag />} href={qs({ status: f.status === "NEW" ? null : "NEW", page: null })} active={f.status === "NEW"} />
            <Stat label="Email problems" value={stats.failed} tone={stats.failed ? "danger" : "neutral"} icon={<MailWarning />} href={qs({ mail: f.mail === "FAILED" ? null : "FAILED", page: null })} active={f.mail === "FAILED"}
              hint={stats.failed ? "Not sent or bounced" : "Every email went out"} />
          </div>
        )}

        {admin && tab === "all" && stats && stats.failed > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-bg px-3.5 py-2.5 text-sm text-danger">
            <span className="flex items-center gap-2"><CircleAlert className="size-4 shrink-0" aria-hidden /> {stats.failed} candidate{stats.failed === 1 ? "" : "s"} did not get the email (not sent, or the address bounced).</span>
            <ActionButton action={resendFailedAction} variant="secondary">Send unsent emails again</ActionButton>
          </div>
        )}

        {admin && tab === "all" && unplaced > 0 && f.position !== "none" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-paper px-3.5 py-2.5 text-sm text-ink">
            <span className="flex items-center gap-2"><BriefcaseBusiness className="size-4 shrink-0 text-muted" aria-hidden /> {unplaced} older resume{unplaced === 1 ? " is" : "s are"} not under a position. Open one and choose its position.</span>
            <Link href={qs({ position: "none", page: null })} className="text-sm font-medium text-brand-700 hover:underline">Show them</Link>
          </div>
        )}

        <Filters f={f} admin={tab === "all"} tab={tab} positions={filterPositions} showNone={unplaced > 0 || f.position === "none"} />

        {list.rows.length === 0 ? (
          <EmptyState kind="documents" title={filtered ? "No resume matches" : tab === "all" ? "No resumes yet" : "You have not uploaded a resume yet"}
            action={!filtered && open.length ? <LinkButton href="/app/careers" variant="secondary"><BriefcaseBusiness className="size-4" aria-hidden /> See open positions</LinkButton> : undefined}>
            {filtered ? "Try other filters." : open.length ? "Resumes are uploaded from a position: open one, upload the candidate's resume there, and it shows here." : "Resumes are uploaded from an open position. There is none open right now."}
          </EmptyState>
        ) : tab === "all" ? (<>
          <Pagination top page={f.page} pageSize={PAGE_SIZE} total={list.total} hrefFor={(p) => qs({ page: p })} />
          <CandidateTable rows={list.rows} tz={tz} admin showPosition now={new Date().getTime()} />
        </>) : (<>
          <Pagination top page={f.page} pageSize={PAGE_SIZE} total={list.total} hrefFor={(p) => qs({ page: p })} />
          <CandidateTable rows={list.rows} tz={tz} admin={admin} showPosition now={new Date().getTime()} />
        </>)}
        <Pagination page={f.page} pageSize={PAGE_SIZE} total={list.total} hrefFor={(p) => qs({ page: p })} />
        </>}
      </div>

    </>
  );
}

function Filters({ f, admin, tab, positions, showNone }: { f: ResumeFilters; admin: boolean; tab: string; positions: { id: string; label: string }[]; showNone: boolean }) {
  return (
    <form className="flex flex-wrap items-end gap-2" role="search">
      <input type="hidden" name="tab" value={tab} />
      <SearchBox key={f.q} defaultValue={f.q} placeholder={admin ? "Name, email, phone, referrer, position, uploader, ref" : "Name, email, phone, referrer, position"} ariaLabel="Search resumes" kinds={["resumes"]} className="w-full sm:w-72" />
      {positions.length > 0 && (
        <select name="position" defaultValue={f.position} aria-label="Position" className={`${selectCls} max-w-[16rem]`}>
          <option value="">Any position</option>
          {positions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          {showNone && <option value="none">Not under a position (older resumes)</option>}
        </select>
      )}
      {admin && (
        <select name="status" defaultValue={f.status} aria-label="Status" className={selectCls}>
          <option value="">Any status</option>
          {Object.entries(CAREER_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      )}
      <select name="mail" defaultValue={f.mail} aria-label="Email" className={selectCls}>
        <option value="">Any email status</option>
        <option value="SENT">Sent</option><option value="FAILED">Not sent</option><option value="BOUNCED">Bounced</option><option value="SKIPPED">Already emailed</option>
      </select>
      {admin && (
        <select name="replied" defaultValue={f.replied} aria-label="Reply" className={selectCls}>
          <option value="">Replied or not</option><option value="yes">Replied</option><option value="no">No reply yet</option>
        </select>
      )}
      <button className="h-10 rounded-lg border border-line bg-surface px-4 text-sm transition-colors hover:bg-subtle">Apply</button>
      {(f.q || f.status || f.mail || f.replied || f.position) && <Link href={`/app/careers?tab=${tab}`} className="h-10 px-2 text-sm leading-10 text-muted hover:text-ink">Clear</Link>}
    </form>
  );
}
