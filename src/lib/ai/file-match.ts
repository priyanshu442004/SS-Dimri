// Matching search words to a file's title / name (client files for the assistant, 2 Dec 2026). Pure, so
// it is unit tested: "ITR 2024" must find "ITR set FY 2024-25" and "ITR Set FY 2023-24", not "FY 2025-26".

/** Words that carry no meaning in a file request ("get me the files of …"). */
const STOP = new Set([
  "a", "an", "the", "of", "for", "from", "to", "in", "on", "and", "or", "me", "my", "please", "pls", "plz", "get", "give", "show", "send", "share",
  "find", "download", "link", "links", "file", "files", "document", "documents", "doc", "docs", "copy", "year", "years", "client", "clients", "with",
  "all", "any", "which", "what", "is", "are", "do", "does", "have", "has", "can", "you", "uploaded", "upload", "latest", "last", "fy", "ay",
  "financial", "assessment", "ka", "ki", "ke", "ko", "do", "dikhao", "bhejo", "chahiye", "wala", "wali", "saal",
]);

/** Search text → words to match (lower case). Same-meaning words are folded to one ("income tax return" → "itr"). */
export function searchWords(search: string): string[] {
  const t = ` ${search.toLowerCase()} `
    .replace(/income[\s-]*tax[\s-]*returns?/g, " itr ")
    .replace(/\bgst\s*(registration\s*)?(certificate|rc)\b/g, " gst rc ")
    .replace(/\b(aadhaar|aadhar|adhar)\b/g, " aadhaar ")
    .replace(/\backnowledg(e)?ments?\b/g, " ack ");
  return [...new Set(t.split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w)))];
}

/** "2024" → its forms in file names: 2024, 2023-24, 2024-25, 23-24, 24-25 (a year can mean either side of a FY). */
function yearHit(text: string, word: string): boolean {
  const full = /^(19|20)\d{2}$/.test(word) ? Number(word) : /^\d{2}$/.test(word) ? 2000 + Number(word) : null;
  if (full === null) return false;
  const yy = (n: number) => String(n % 100).padStart(2, "0");
  if (/^(19|20)\d{2}$/.test(word) && text.includes(word)) return true;
  // "FY 2023-24", "FY 23-24", "2023-2024", "2024-25", "24-25"
  const pairs = [[full - 1, full], [full, full + 1]];
  return pairs.some(([a, b]) => new RegExp(`(^|\\D)(${a}|${yy(a)})\\s*[-/–]\\s*(${b}|${yy(b)})(\\D|$)`).test(text));
}

const SAME: Record<string, string[]> = {
  aadhaar: ["aadhaar", "aadhar", "adhar"],
  pan: ["pan"],
  itr: ["itr", "income tax return"],
  ack: ["ack", "acknowledgement", "acknowledgment"],
  certificate: ["certificate", "cert", "rc"],
  computation: ["computation", "compurtation", "comp"],
  photo: ["photo", "pic", "image", "photograph"],
};

/** How well a file's text matches the words: count of words found, and whether every word was. */
export function fileMatch(text: string, words: string[]): { score: number; allMatched: boolean; matched: string[] } {
  const t = text.toLowerCase();
  const matched = words.filter((w) => {
    if (/^\d+$/.test(w)) return yearHit(t, w) || (w.length > 4 && t.includes(w));
    const forms = SAME[w] ?? [w];
    // Short words (pan, itr, gst) must start a word: "pan" is not the "pan" in "company".
    return forms.some((f) => (f.length <= 3 ? new RegExp(`(^|[^a-z])${f}`).test(t) : t.includes(f)));
  });
  return { score: matched.length, allMatched: words.length > 0 && matched.length === words.length, matched };
}
