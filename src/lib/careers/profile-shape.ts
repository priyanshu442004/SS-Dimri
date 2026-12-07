import { z } from "zod";

// The candidate profile read from a resume (client feedback 7 Dec 2026): a one-line summary,
// education, key skills, experience, projects, certificates, location and LinkedIn profile.
// Shared by the server (extraction, saving) and the pages (columns, candidate view). Pure: no I/O.

const s = (max: number) => z.string().trim().max(max);
const opt = (max: number) => s(max).nullable().optional().transform((v) => (v ? v : null));

export const profileSchema = z.object({
  summary: opt(300),
  education: z.array(z.object({ degree: s(160), institute: opt(160), year: opt(40), score: opt(40) })).max(8).default([]),
  skills: z.array(s(60)).max(30).default([]),
  totalExperience: opt(60),
  experience: z.array(z.object({ role: s(120), company: opt(160), period: opt(60), summary: opt(400) })).max(12).default([]),
  projects: z.array(z.object({ name: s(160), summary: opt(400) })).max(10).default([]),
  certificates: z.array(s(200)).max(15).default([]),
  location: opt(120),
  linkedin: opt(200),
});
export type ResumeProfile = z.infer<typeof profileSchema>;

/** A stored profile (JSON column) back as a profile; null when missing or not in the expected form. */
export function asProfile(raw: unknown): ResumeProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const p = profileSchema.safeParse(raw);
  return p.success ? p.data : null;
}

const LINKEDIN = /(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/(?:in|pub)\/[A-Za-z0-9\-_%.]+\/?/i;

/** The candidate's LinkedIn profile from the resume's links or text, as a full https URL. */
export function findLinkedIn(text: string, links: readonly string[] = []): string | null {
  for (const source of [...links, text]) {
    const m = source.match(LINKEDIN);
    if (m) {
      const url = m[0].replace(/[.,;)]+$/, "").replace(/\/$/, "");
      if (/^https?:\/\//i.test(url)) return url.replace(/^http:/i, "https:");
      return `https://${/^linkedin\.com/i.test(url) ? `www.${url}` : url}`;
    }
  }
  return null;
}

/** A safe link to show: only linkedin.com addresses over https. */
export function linkedInHref(v: string | null | undefined): string | null {
  if (!v) return null;
  const url = v.trim();
  const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  try {
    const u = new URL(full);
    return u.protocol === "https:" || u.protocol === "http:" ? (/(^|\.)linkedin\.com$/i.test(u.hostname) ? `https://${u.hostname}${u.pathname}` : null) : null;
  } catch {
    return null;
  }
}

/** The highest qualification, for the Education column ("B.Com · Delhi University · 2021"). */
export function topEducation(p: ResumeProfile): string | null {
  const e = p.education[0];
  return e ? [e.degree, e.institute, e.year].filter(Boolean).join(" · ") : null;
}

/** The Experience column: total and the latest role ("3 yrs · Accountant, ABC & Co"). */
export function experienceLine(p: ResumeProfile): string | null {
  const latest = p.experience[0];
  const role = latest ? [latest.role, latest.company].filter(Boolean).join(", ") : null;
  if (!p.totalExperience && !role) return null;
  return [p.totalExperience, role].filter(Boolean).join(" · ");
}

export const PROFILE_STATUS = { PENDING: "Reading…", DONE: "Read", FAILED: "Could not read", NONE: "No text in the file" } as const;

/** The AI profile as Excel columns (exports), in the order of the candidates table. */
export const PROFILE_HEADERS = ["Profile summary", "Education", "Key skills", "Experience", "Projects", "Certificates", "Location (resume)", "LinkedIn"] as const;
export function profileCells(raw: unknown): string[] {
  const p = asProfile(raw);
  if (!p) return PROFILE_HEADERS.map(() => "");
  return [
    p.summary ?? "",
    p.education.map((e) => [e.degree, e.institute, e.year, e.score].filter(Boolean).join(", ")).join("; "),
    p.skills.join(", "),
    [p.totalExperience, ...p.experience.map((e) => [e.role, e.company, e.period].filter(Boolean).join(", "))].filter(Boolean).join("; "),
    p.projects.map((x) => x.name).join("; "),
    p.certificates.join("; "),
    p.location ?? "",
    linkedInHref(p.linkedin) ?? "",
  ];
}
