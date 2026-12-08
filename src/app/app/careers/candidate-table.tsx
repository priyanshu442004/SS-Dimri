import Link from "next/link";
import type { CSSProperties } from "react";
import { BriefcaseBusiness, Loader2, MapPin } from "lucide-react";
import { formatDateTime } from "@/lib/dates";
import { Avatar, Table, Td, Th } from "@/components/ui";
import { RowLink } from "@/components/row-link";
import { asProfile, experienceLine, linkedInHref, topEducation, type ResumeProfile } from "@/lib/careers/profile-shape";
import { MailBadge, ReplyCell, StatusBadge } from "./candidate";

// The candidates table (client feedback 7 Dec 2026): what AI read from each resume comes first —
// profile, education, key skills, experience, projects, certificates, location, LinkedIn — then the
// review and email status, and "Referred by" / "Uploaded by" at the end. Rows stay one line high
// (long text is cut, the full text is on hover); a click anywhere on a row opens the candidate.

export type CandidateRow = {
  id: string; ref: string; candidateName: string; candidateEmail: string; candidatePhone: string | null;
  referredBy: string; referrerName: string; referrerPhone: string | null; status: string;
  mailStatus: string; mailedAt: Date | null; createdAt: Date; replyCount: number; lastReplyAt: Date | null;
  currentCtc: string | null; expectedCtc: string | null; noticePeriod: string | null; interviewSlots: string | null; currentLocation: string | null;
  profile: unknown; profileStatus: string | null;
  uploadedBy: { name: string } | null;
  position?: { id: string; title: string; status: string } | null;
};

export const candidateHref = (id: string) => `/app/careers/candidates/${id}`;

const cut = "block truncate";
const none = <span className="text-muted/70">—</span>;

function Pending({ status }: { status: string | null }) {
  if (status === "PENDING") return <span className="inline-flex items-center gap-1 text-xs text-muted"><Loader2 className="size-3 animate-spin" aria-hidden />AI is reading the resume…</span>;
  if (status === "NONE") return <span className="text-xs text-muted">No text in the file</span>;
  if (status === "FAILED") return <span className="text-xs text-muted">Not read — open to try again</span>;
  return <span className="text-xs text-muted">Not read yet</span>;
}

export function Skills({ skills, max = 3 }: { skills: string[]; max?: number }) {
  if (!skills.length) return none;
  return (
    <span className="flex flex-nowrap items-center gap-1" title={skills.join(", ")}>
      {skills.slice(0, max).map((s) => <span key={s} className="max-w-[7.5rem] truncate rounded-md bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-ink">{s}</span>)}
      {skills.length > max && <span className="shrink-0 text-[11px] text-muted">+{skills.length - max}</span>}
    </span>
  );
}

function Listed({ items }: { items: string[] }) {
  if (!items.length) return none;
  return <span className={cut} title={items.join("\n")}>{items[0]}{items.length > 1 && <span className="text-muted"> +{items.length - 1}</span>}</span>;
}

export function LinkedInLink({ url, compact = false }: { url: string | null | undefined; compact?: boolean }) {
  const href = linkedInHref(url);
  if (!href) return compact ? none : null;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" title={href} className="inline-flex items-center gap-1 text-xs font-medium text-[#0a66c2] hover:underline">
      <span aria-hidden className="grid size-3.5 place-items-center rounded-[3px] bg-[#0a66c2] text-[8px] font-bold leading-none text-white">in</span>{compact ? "Profile" : "LinkedIn profile"}
    </a>
  );
}

const locationOf = (p: ResumeProfile | null, r: CandidateRow) => r.currentLocation ?? p?.location ?? null;

export function CandidateTable({ rows, tz, admin, showPosition = false, now }: { rows: CandidateRow[]; tz: string; admin: boolean; showPosition?: boolean; now: number }) {
  return (
    <>
      {/* Phones: one card per candidate. */}
      <ul className="space-y-2 md:hidden">
        {rows.map((r, i) => {
          const p = asProfile(r.profile);
          return (
            <li key={r.id} className="app-rise" style={{ "--d": `${Math.min(i, 12) * 25}ms` } as CSSProperties}>
              <Link href={candidateHref(r.id)} className="block rounded-xl border border-line bg-surface p-3 active:scale-[.99]">
                <div className="flex items-start gap-2.5">
                  <Avatar name={r.candidateName} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center justify-between gap-2"><span className="truncate font-medium text-ink">{r.candidateName}</span>{admin && <StatusBadge status={r.status} />}</p>
                    <p className="line-clamp-2 text-xs text-ink/80">{p?.summary ?? <Pending status={r.profileStatus} />}</p>
                    {p && <div className="mt-1.5"><Skills skills={p.skills} /></div>}
                    <p className="mt-1.5 text-[11px] text-muted">{[experienceLine(p ?? emptyProfile)?.split(" · ")[0], locationOf(p, r)].filter(Boolean).join(" · ")}{showPosition && r.position ? ` · ${r.position.title}` : ""}</p>
                  </div>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="hidden md:block">
        <Table minWidth={1900} paginate={false}>
          <thead>
            <tr>
              <Th className="w-56">Candidate</Th><Th className="w-72">Profile</Th><Th className="w-48">Education</Th><Th className="w-60">Key skills</Th>
              <Th className="w-52">Experience</Th><Th className="w-40">Projects</Th><Th className="w-40">Certificates</Th><Th className="w-32">Location</Th><Th className="w-24">LinkedIn</Th>
              {admin && <Th className="w-32">Status</Th>}<Th className="w-36">Email & reply</Th><Th className="w-40">Referred by</Th><Th className="w-36">Uploaded by</Th>
            </tr>
          </thead>
          <tbody className="text-xs">
            {rows.map((r, i) => {
              const p = asProfile(r.profile);
              const loc = locationOf(p, r);
              return (
                <RowLink key={r.id} href={candidateHref(r.id)} label={`Open ${r.candidateName}`} className="app-rise" style={{ "--d": `${Math.min(i, 12) * 20}ms` } as CSSProperties}>
                  <Td className="min-w-52 max-w-56 py-2">
                    <span className="flex items-center gap-2">
                      <Avatar name={r.candidateName} size="sm" />
                      <span className="min-w-0">
                        <Link href={candidateHref(r.id)} className={`${cut} text-sm font-medium text-ink hover:underline`}>{r.candidateName}</Link>
                        <span className={`${cut} text-[11px] text-muted`} title={r.candidateEmail}>{r.candidateEmail}</span>
                        {showPosition && r.position && <Link href={`/app/careers/positions/${r.position.id}`} className={`${cut} text-[11px] text-brand-700 hover:underline`}><BriefcaseBusiness className="mr-0.5 inline size-3" aria-hidden />{r.position.title}</Link>}
                        <span className="block text-[10.5px] text-muted">{formatDateTime(r.createdAt, tz)}</span>
                      </span>
                    </span>
                  </Td>
                  <Td className="min-w-64 max-w-72 py-2">{p ? (p.summary ? <span className="line-clamp-2 text-ink" title={p.summary}>{p.summary}</span> : none) : <Pending status={r.profileStatus} />}</Td>
                  <Td className="min-w-44 max-w-52 py-2">{p ? (topEducation(p) ? <span className={cut} title={p.education.map((e) => [e.degree, e.institute, e.year].filter(Boolean).join(" · ")).join("\n")}>{topEducation(p)}</span> : none) : none}</Td>
                  <Td className="min-w-56 max-w-64 py-2">{p ? <Skills skills={p.skills} /> : none}</Td>
                  <Td className="min-w-48 max-w-56 py-2">{p && experienceLine(p) ? <span className={cut} title={p.experience.map((e) => [e.role, e.company, e.period].filter(Boolean).join(" · ")).join("\n")}>{experienceLine(p)}</span> : none}</Td>
                  <Td className="min-w-36 max-w-44 py-2">{p ? <Listed items={p.projects.map((x) => x.name)} /> : none}</Td>
                  <Td className="min-w-36 max-w-44 py-2">{p ? <Listed items={p.certificates} /> : none}</Td>
                  <Td className="min-w-28 max-w-36 py-2">{loc ? <span className={cut} title={loc}><MapPin className="mr-0.5 inline size-3 text-muted" aria-hidden />{loc}</span> : none}</Td>
                  <Td className="py-2"><LinkedInLink url={p?.linkedin} compact /></Td>
                  {admin && <Td className="py-2"><StatusBadge status={r.status} /></Td>}
                  <Td className="py-2"><div className="space-y-1"><MailBadge status={r.mailStatus} tz={tz} />{admin && <ReplyCell r={r} now={now} />}</div></Td>
                  <Td className="min-w-36 max-w-44 py-2"><span className={cut}>{r.referrerName}</span><span className={`${cut} text-[11px] text-muted`}>{r.referredBy === "SELF" ? "Team member (self)" : `Shared by someone else${r.referrerPhone ? ` · ${r.referrerPhone}` : ""}`}</span></Td>
                  <Td className="min-w-32 max-w-40 py-2"><span className={cut}>{r.uploadedBy?.name ?? "—"}</span></Td>
                </RowLink>
              );
            })}
          </tbody>
        </Table>
      </div>
    </>
  );
}

const emptyProfile: ResumeProfile = { name: null, address: null, totalExperienceYears: null, currentCompany: null, currentCtc: null, expectedCtc: null, noticePeriod: null, summary: null, education: [], skills: [], totalExperience: null, experience: [], projects: [], certificates: [], location: null, linkedin: null };
