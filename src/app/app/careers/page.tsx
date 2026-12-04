import type { Metadata } from "next";
import Link from "next/link";
import type { CSSProperties } from "react";
import { clsx } from "clsx";
import { ArrowUpRight, BriefcaseBusiness, CircleAlert, FileText, FileUser, Inbox, MailWarning, Plus, Tag } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireCapability } from "@/lib/session";
import { formatDateTime } from "@/lib/dates";
import { ActionButton } from "@/components/action-button";
import { Avatar, DownloadButton, EmptyState, LinkButton, Notice, PageHeader, Pagination, Stat, TabNav, Table, Td, Th } from "@/components/ui";
import { CAREER_STATUSES, PAGE_SIZE, canManageCareers, careerStats, careersVersion, listResumes, parseResumeFilters, resumeDetail, type ResumeFilters } from "@/lib/services/careers";
import { mailboxStatus } from "@/lib/careers/mailbox";
import { resendFailedAction } from "./actions";
import { CareersLive } from "./live";
import { Detail, MailBadge, ReplyCell, StatusBadge } from "./candidate";
import { listPositions } from "@/lib/services/job-openings";
import { PositionsList } from "./positions/positions-list";

export const metadata: Metadata = { title: "Careers" };

const selectCls = "h-10 rounded-lg border border-line bg-surface px-2 text-sm";

type Row = Awaited<ReturnType<typeof listResumes>>["rows"][number];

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
  const positions = await listPositions(ctx);
  const open = positions.filter((p) => p.status === "OPEN");
  const defaultTab = "positions";
  const tab: "positions" | "all" | "mine" = sp.tab === "mine" ? "mine" : sp.tab === "all" && admin ? "all" : sp.tab === "positions" ? "positions"
    // A link to a resume (?view=…) or a filtered register opens on All resumes.
    : admin && (sp.view || sp.position || sp.q || sp.status || sp.mail || sp.replied) ? "all" : defaultTab;
  const f = parseResumeFilters(sp);
  const tz = ctx.organization.timezone;

  const [list, version, stats, box, unplaced] = await Promise.all([
    tab === "positions" ? { rows: [], total: 0 } : listResumes(ctx, f, { all: tab === "all" }),
    careersVersion(ctx),
    admin ? careerStats(ctx) : null,
    admin ? mailboxStatus() : null,
    admin ? prisma.resumeSubmission.count({ where: { organizationId: ctx.organization.id, positionId: null } }) : 0,
  ]);
  const viewId = admin && typeof sp.view === "string" && /^[0-9a-f-]{36}$/i.test(sp.view) ? sp.view : null;
  const detail = viewId ? await resumeDetail(ctx, viewId) : null;

  const qs = (patch: Record<string, string | number | null>) => {
    const p = new URLSearchParams();
    const base: Record<string, string> = { tab: tab === defaultTab ? "" : tab, q: f.q, status: f.status, mail: f.mail, replied: f.replied, position: f.position, page: f.page > 1 ? String(f.page) : "" };
    for (const [k, v] of Object.entries({ ...base, ...patch })) if (v !== null && v !== "") p.set(k, String(v));
    const s = p.toString();
    return `/app/careers${s ? `?${s}` : ""}`;
  };
  const closeHref = qs({ view: null });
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
          {admin && tab === "all" && <DownloadButton href={`/app/careers/export${qs({ page: null, tab: null }).replace("/app/careers", "")}`}>Export to Excel</DownloadButton>}
        </>} />

      {admin && box && !box.configured && (
        <div className="mb-4"><Notice tone="warn">Candidates&apos; replies cannot be read: the careers mailbox is not set up on the server (IMAP settings, or the SMTP account it reuses). Emails still go out.</Notice></div>
      )}

      <div className="min-w-0 space-y-4">
        <TabNav current={tab} tabs={admin ? [
          { key: "positions", label: "Positions", href: "/app/careers", count: open.length },
          { key: "all", label: "All resumes", href: "/app/careers?tab=all", count: stats?.total },
          { key: "mine", label: "Uploaded by me", href: "/app/careers?tab=mine" },
        ] : [
          { key: "positions", label: "Open positions", href: "/app/careers", count: open.length },
          { key: "mine", label: "My uploads", href: "/app/careers?tab=mine" },
        ]} />

        {tab === "positions" ? <PositionsList rows={positions} admin={admin} tz={tz} /> : <>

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
          <AllTable rows={list.rows} tz={tz} openHref={(id) => qs({ view: id })} openId={viewId} now={new Date().getTime()} />
        </>) : (<>
          <Pagination top page={f.page} pageSize={PAGE_SIZE} total={list.total} hrefFor={(p) => qs({ page: p })} />
          <MineList rows={list.rows} tz={tz} admin={admin} openHref={(id) => qs({ view: id })} />
        </>)}
        <Pagination page={f.page} pageSize={PAGE_SIZE} total={list.total} hrefFor={(p) => qs({ page: p })} />
        </>}
      </div>

      {detail && <Detail d={detail} tz={tz} closeHref={closeHref} positions={positions} />}
    </>
  );
}

function Filters({ f, admin, tab, positions, showNone }: { f: ResumeFilters; admin: boolean; tab: string; positions: { id: string; label: string }[]; showNone: boolean }) {
  return (
    <form className="flex flex-wrap items-end gap-2" role="search">
      <input type="hidden" name="tab" value={tab} />
      <input name="q" defaultValue={f.q} placeholder={admin ? "Name, email, phone, referrer, position, uploader, ref" : "Name, email, phone, referrer, position"} aria-label="Search resumes" className={`${selectCls} w-full sm:w-72`} />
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


function Referral({ r }: { r: Row }) {
  return r.referredBy === "SELF"
    ? <span>{r.referrerName}<span className="block text-[11px] text-muted">Team member (self)</span></span>
    : <span>{r.referrerName}<span className="block text-[11px] text-muted">Shared by someone else{r.referrerPhone ? <> · <span className="font-mono">{r.referrerPhone}</span></> : null}</span></span>;
}

/** The open position a resume was uploaded for (or "General"). */
function PositionTag({ p }: { p: Row["position"] }) {
  return p
    ? <span className="mt-1 inline-flex max-w-full items-center gap-1 rounded-md bg-brand-50 px-1.5 py-0.5 text-[11px] font-medium text-brand-700"><BriefcaseBusiness className="size-3 shrink-0" aria-hidden /><span className="truncate">{p.title}</span></span>
    : <span className="mt-1 inline-block text-[11px] text-muted">Not under a position</span>;
}


function AllTable({ rows, tz, openHref, openId, now }: { rows: Row[]; tz: string; openHref: (id: string) => string; openId: string | null; now: number }) {
  return (
    <>
    {/* Phones: one card per resume. */}
    <ul className="space-y-2.5 md:hidden">
      {rows.map((r, i) => (
        <li key={r.id} className="app-rise" style={{ "--d": `${Math.min(i, 12) * 25}ms` } as CSSProperties}>
          <Link href={openHref(r.id)} scroll={false} className="block rounded-xl border border-line bg-surface p-3.5 shadow-[0_1px_2px_rgb(15_29_51/.04)] active:scale-[.99]">
            <div className="flex items-start gap-2.5">
              <Avatar name={r.candidateName} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="flex items-center justify-between gap-2"><span className="truncate font-medium text-ink">{r.candidateName}</span><StatusBadge status={r.status} /></p>
                <p className="break-all text-xs text-muted">{r.candidateEmail}</p>
                <PositionTag p={r.position} />
                <p className="mt-1 text-[11px] text-muted">{formatDateTime(r.createdAt, tz)} · {r.referredBy === "SELF" ? `${r.referrerName} (self)` : `shared by ${r.referrerName}`}</p>
                <div className="mt-2 flex flex-wrap items-start gap-3"><MailBadge status={r.mailStatus} tz={tz} /><ReplyCell r={r} now={now} /></div>
              </div>
            </div>
          </Link>
        </li>
      ))}
    </ul>
    <div className="hidden md:block">
    <Table minWidth={860} paginate={false}>
      <thead><tr><Th>Uploaded</Th><Th>Candidate & position</Th><Th>Referred / uploaded by</Th><Th>Email & reply</Th><Th>Status</Th></tr></thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.id} className={clsx("app-rise", r.id === openId && "bg-paper")} style={{ "--d": `${Math.min(i, 12) * 25}ms` } as CSSProperties}>
            <Td className="whitespace-nowrap text-xs">{formatDateTime(r.createdAt, tz)}<span className="block font-mono text-[11px] text-muted">{r.ref}</span></Td>
            <Td>
              <Link href={openHref(r.id)} scroll={false} className="group flex items-center gap-2.5">
                <Avatar name={r.candidateName} size="sm" />
                <span className="min-w-0">
                  <span className="block font-medium text-ink group-hover:underline">{r.candidateName}</span>
                  <span className="block break-all text-xs text-muted">{r.candidateEmail}</span>
                  {r.candidatePhone && <span className="block font-mono text-[11px] text-muted">{r.candidatePhone}</span>}
                </span>
              </Link>
              <PositionTag p={r.position} />
            </Td>
            <Td className="text-sm">
              <Referral r={r} />
              <span className="mt-1 block text-[11px] text-muted">Uploaded by <span className="text-ink">{r.uploadedBy?.name ?? "—"}</span></span>
            </Td>
            <Td><div className="space-y-1.5"><MailBadge status={r.mailStatus} at={r.mailedAt} tz={tz} /><ReplyCell r={r} now={now} /></div></Td>
            <Td>
              <div className="flex flex-col items-start gap-1.5">
                <StatusBadge status={r.status} />
                <Link href={openHref(r.id)} scroll={false} className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-medium text-brand-700 hover:underline">Open <ArrowUpRight className="size-3.5" aria-hidden /></Link>
              </div>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
    </div>
    </>
  );
}

/** A team member's own uploads: what they sent, to which address, and whether the email went. */
function MineList({ rows, tz, admin, openHref }: { rows: Row[]; tz: string; admin: boolean; openHref: (id: string) => string }) {
  return (
    <ul className="space-y-2.5">
      {rows.map((r, i) => (
        <li key={r.id} className="app-rise rounded-xl border border-line bg-surface p-3.5 shadow-[0_1px_2px_rgb(15_29_51/.04)] transition-[border-color,box-shadow] duration-300 hover:border-ink/20 hover:shadow-[0_14px_30px_-24px_rgb(15_29_51/.5)]" style={{ "--d": `${Math.min(i, 12) * 30}ms` } as CSSProperties}>
          <div className="flex flex-wrap items-start gap-3">
            <Avatar name={r.candidateName} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-ink">{r.candidateName}</span>
                <span className="font-mono text-[11px] text-muted">{r.ref}</span>
              </div>
              <p className="mt-0.5 break-all text-xs text-muted">Email to <span className="text-ink">{r.mailTo ?? r.candidateEmail}</span></p>
              <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-4">
                <div><dt className="text-muted">Position</dt><dd className="text-ink">{r.position ? <><Link href={`/app/careers/positions/${r.position.id}`} className="text-brand-700 hover:underline">{r.position.title}</Link>{r.position.status === "CLOSED" ? <span className="text-muted"> (closed)</span> : null}</> : "—"}</dd></div>
                <div><dt className="text-muted">Uploaded</dt><dd className="text-ink">{formatDateTime(r.createdAt, tz)}</dd></div>
                <div><dt className="text-muted">Referred by</dt><dd className="text-ink">{r.referrerName}{r.referredBy === "SELF" ? " (self)" : r.referrerPhone ? ` · ${r.referrerPhone}` : ""}</dd></div>
                <div><dt className="text-muted">Resume</dt><dd>{r.file && !r.file.deletedAt ? <a href={`/api/files/${r.file.id}`} target="_blank" rel="noreferrer" className="text-brand-700 hover:underline">{r.file.originalFileName}</a> : "—"}</dd></div>
              </dl>
            </div>
            <div className="flex flex-col items-end gap-2">
              <MailBadge status={r.mailStatus} at={r.mailedAt} tz={tz} />
              {admin && <Link href={openHref(r.id)} scroll={false} className="text-xs font-medium text-brand-700 hover:underline">Open</Link>}
            </div>
          </div>
          {r.mailStatus === "FAILED" && <p className="mt-2 rounded-md bg-danger-bg px-2 py-1 text-xs text-danger">The email could not be sent yet. An administrator can send it again — you don&apos;t need to upload it again.</p>}
          {r.mailStatus === "BOUNCED" && <p className="mt-2 rounded-md bg-danger-bg px-2 py-1 text-xs text-danger">The candidate&apos;s mail server returned the email: the address may be wrong. Tell an administrator the correct address.</p>}
        </li>
      ))}
    </ul>
  );
}

