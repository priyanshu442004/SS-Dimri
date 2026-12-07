// Multi-value filters in a page's URL (?dept=a&dept=b, or "a,b"): the MultiSelect filter dropdown.

/** All values of a query parameter, trimmed, de-duplicated, at most `max`, each kept only if `valid`. */
export function listParam(v: string | string[] | undefined, valid: (s: string) => boolean = () => true, max = 200): string[] {
  const raw = (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).flatMap((s) => s.split(","));
  const out: string[] = [];
  for (const s of raw) {
    const t = s.trim();
    if (t && valid(t) && !out.includes(t)) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

export const UUID_RE = /^[0-9a-f-]{36}$/i;
export const isUuid = (s: string) => UUID_RE.test(s);

/** Adds every value of a multi-value filter to the query. */
export function appendList(p: URLSearchParams, key: string, values: readonly string[]) {
  for (const v of values) p.append(key, v);
}

/** A URL's query as a page's searchParams would give it (repeated keys become arrays). */
export function queryRecord(url: string | URL): Record<string, string | string[]> {
  const sp = new URL(url).searchParams;
  const out: Record<string, string | string[]> = {};
  for (const k of new Set(sp.keys())) {
    const all = sp.getAll(k);
    out[k] = all.length > 1 ? all : all[0];
  }
  return out;
}
