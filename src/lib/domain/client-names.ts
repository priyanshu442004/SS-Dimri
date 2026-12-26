// One client, one name (client, 26 Dec 2026: R.K. Vision was written four ways in the timesheet). A client is
// chosen from the list; a name typed or stored earlier is matched to it by its letters and digits only.

export const OFFICE_NAME = "Office / Other";
export const ALL_CLIENTS_NAME = "All my clients";

/** "R.K Vision", "R K Vision" and "Rk Vision" → "rkvision". */
export const clientKey = (name: string | null | undefined) => (name ?? "").toLowerCase().replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, "");

/** Same, without the company form at the end ("… Pvt Ltd", "… LLP"): used only when it points to one client. */
export const looseClientKey = (name: string | null | undefined) =>
  clientKey((name ?? "").toLowerCase().replace(/[.,]/g, " ").replace(/\b(m\/s|messrs|private|pvt|limited|ltd|llp|opc)\b/g, " "));

/** The client a typed name means, or null when none or several match. */
export function matchClient<T extends { id: string; tradeName: string }>(clients: readonly T[], name: string | null | undefined): T | null {
  const key = clientKey(name);
  if (!key) return null;
  const exact = clients.filter((c) => clientKey(c.tradeName) === key);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const loose = looseClientKey(name);
  const near = loose.length >= 4 ? clients.filter((c) => looseClientKey(c.tradeName) === loose) : [];
  return near.length === 1 ? near[0] : null;
}

/** Work that is not one client's: the office's own, or all clients of the person together. Null = a client's name. */
export function notAClient(name: string | null | undefined): string | null {
  const key = clientKey(name);
  if (!key || /^(office|officeother|officework|internal|internalwork|other|others|na|none|nil|self|general)$/.test(key)) return OFFICE_NAME;
  return /^all(my)?(the)?clients?$/.test(key) ? ALL_CLIENTS_NAME : null;
}
