import { AlarmClock, PhoneCall, Wallet } from "lucide-react";
import { Stat } from "@/components/ui";
import { debtorTiles, inr } from "@/lib/services/debtors";
import type { AppContext } from "@/lib/session";

/** Dashboard: outstanding, follow-ups due today and missed promises (tracker S.No. 206).  */
export async function DebtorTiles({ ctx }: { ctx: AppContext }) {
  const t = await debtorTiles(ctx).catch(() => null);
  // Whoever manages the fees always has the tiles, also before the first invoice; a follow-up owner while someone owes.
  if (!t || (!t.clients && !t.manage)) return null;
  const who = t.manage ? "" : " · yours to follow up";
  return (
    <section aria-label="Debtors" className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Stat label="Outstanding from clients" value={inr(t.outstanding)} hint={!t.clients ? "Nothing outstanding · add invoices here" : `${t.clients} ${t.clients === 1 ? "client" : "clients"}${t.over90 ? ` · ${inr(t.over90)} over 90 days` : ""}${who}`} href="/app/dues" icon={<Wallet />} tone={t.outstanding ? "warn" : "neutral"} />
      <Stat label="Payment follow-ups due today" value={t.due} hint={t.mine ? `${t.mine} yours, in your morning plan` : t.due ? "Log the client's answer to close" : "None today"} href="/app/dues?show=due" icon={<PhoneCall />} tone={t.due ? "warn" : "neutral"} />
      <Stat label="Payment promises missed" value={t.missed} hint={t.missed ? "The promised date has passed" : "None"} href="/app/dues?show=missed" icon={<AlarmClock />} tone={t.missed ? "danger" : "neutral"} />
    </section>
  );
}
