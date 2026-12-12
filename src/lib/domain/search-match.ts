// One matching rule for every search box (client, 12 Dec 2026: suggestions must come while typing, for
// similar spellings too, without typing the whole name). Pure: used in the browser and on the server.
//
// A text matches when EVERY word typed matches some word of it, in any order:
//   - as the start of a word, or anywhere inside it ("kush" → "Nisha Kushwaha");
//   - ignoring spaces, dots and case ("ssdimri" → "S S Dimri & Associates", "nisha kushwaha" → both names);
//   - with a small spelling mistake: 1 letter for words of 4+, 2 for words of 8+ ("kushwha", "tradres").

export const MIN_FUZZY_LENGTH = 4;
const LONG_WORD = 8;

/** Lower case, accents removed, anything but letters and digits as one space. */
export function normalizeText(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Letters to add, drop, change or swap to get from `a` to `b`; stops counting above `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      row[j] = d;
      best = Math.min(best, d);
    }
    if (best > max) return max + 1;
    before = prev;
    prev = row;
  }
  return prev[b.length];
}

const SCORE = { wordStart: 10, inside: 6, similar: 2, joined: 5, textStart: 8 } as const;

function wordScore(word: string, words: string[], similar: boolean): number {
  let best = 0;
  for (const w of words) {
    if (w.startsWith(word)) return SCORE.wordStart + (w === word ? 2 : 0);
    if (w.includes(word)) best = Math.max(best, SCORE.inside);
  }
  // Numbers (codes, GSTIN, mobile) must match as typed: one digit off is another record.
  if (best || !similar || word.length < MIN_FUZZY_LENGTH || /\d/.test(word)) return best;
  const max = word.length >= LONG_WORD ? 2 : 1;
  for (const w of words) {
    if (w.length < MIN_FUZZY_LENGTH - 1) continue;
    // Against the whole word, and against its beginning while the word is still being typed.
    for (const len of new Set([w.length, word.length - 1, word.length, word.length + 1])) {
      if (len >= MIN_FUZZY_LENGTH - 1 && len <= w.length && editDistance(word, w.slice(0, len), max) <= max) return SCORE.similar;
    }
  }
  return 0;
}

/** 0 = no match; higher = closer. An empty query matches everything. `similar` = allow small spelling mistakes. */
export function matchScore(text: string, query: string, similar = true): number {
  const q = normalizeText(query);
  if (!q) return 1;
  const t = normalizeText(text);
  if (!t) return 0;
  const words = t.split(" ");
  let score = 0;
  let all = true;
  for (const word of q.split(" ")) {
    const s = wordScore(word, words, similar);
    if (!s) { all = false; break; }
    score += s;
  }
  if (all) return score + (t.startsWith(q) ? SCORE.textStart : 0);
  const joined = q.replaceAll(" ", "");
  return joined.length >= 3 && t.replaceAll(" ", "").includes(joined) ? SCORE.joined : 0;
}

export const matchesText = (text: string, query: string) => matchScore(text, query) > 0;

/** For choosing one: the items that match, closest first; those only similar in spelling come last. */
export function searchItems<T>(items: readonly T[], query: string, text: (item: T) => string): T[] {
  if (!normalizeText(query)) return [...items];
  return items
    .map((item, i) => ({ item, i, score: matchScore(text(item), query) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.item);
}

/**
 * For filtering a list (tick lists, result pages): the items that match as typed, in their own order; similar
 * spellings only when nothing matches as typed — so "Select all" never ticks a look-alike.
 */
export function filterItems<T>(items: readonly T[], query: string, text: (item: T) => string): T[] {
  if (!normalizeText(query)) return [...items];
  const typed = items.filter((i) => matchScore(text(i), query, false) > 0);
  return typed.length ? typed : items.filter((i) => matchScore(text(i), query) > 0);
}

/** The parts of `label` to show in bold: where the typed words are found as typed. */
export function highlightParts(label: string, query: string): { text: string; hit: boolean }[] {
  const words = normalizeText(query).split(" ").filter(Boolean).sort((a, b) => b.length - a.length);
  if (!words.length) return [{ text: label, hit: false }];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
  return label.split(re).filter(Boolean).map((text) => ({ text, hit: words.includes(text.toLowerCase()) }));
}
