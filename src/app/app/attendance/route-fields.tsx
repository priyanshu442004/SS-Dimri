"use client";

import { useState } from "react";
import { MapPin } from "lucide-react";
import { SelectField } from "@/components/form";
import type { RouteForm } from "@/lib/services/request-routing";

/**
 * The three fields every request has (tracker S.No. 233): where the person sits now (filled by the ERP), the client
 * the request is for, and the one senior who decides it. The senior follows the client until another is chosen.
 */
export function RouteFields({ route, client = true, clientId, idPrefix = "" }: { route: RouteForm | null; client?: boolean; /** Client chosen elsewhere on the form. */ clientId?: string; idPrefix?: string }) {
  const [own, setOwn] = useState(route?.defaultClientId ?? "");
  const [picked, setPicked] = useState<string | null>(null);
  if (!route) return null;
  const forClient = clientId ?? own;
  const suggested = (forClient && route.clients.find((c) => c.value === forClient)?.senior) || route.defaultSenior;
  const senior = picked ?? suggested;
  return (
    <fieldset className="space-y-3 rounded-lg border border-line bg-paper p-3">
      <legend className="px-1 text-sm font-medium">Who decides this</legend>
      {client && (
        <p className="flex items-center gap-1.5 text-sm"><MapPin aria-hidden className="size-4 text-muted" /> <span className="text-muted">Sitting at:</span> <strong>{route.sitting ?? "Not checked in at a client"}</strong></p>
      )}
      <div className={client && route.clients.length > 0 ? "grid gap-3 sm:grid-cols-2" : "grid gap-3"}>
        {client && route.clients.length > 0 && (
          <SelectField label="Work for client" name="workClientId" placeholder="No particular client" value={own} onChange={(e) => { setOwn(e.target.value); setPicked(null); }} options={route.clients.map((c) => ({ value: c.value, label: c.label }))} />
        )}
        {route.seniors.length > 0 ? (
          <SelectField label="Send request to" name="approverId" placeholder={null} value={senior} onChange={(e) => setPicked(e.target.value)} options={route.seniors} hint="Only this person sees it. Not decided in time, it moves one level up." key={`${idPrefix}senior`} />
        ) : <p className="self-end text-xs text-muted">No senior is set above you, so this goes to the administrators.</p>}
      </div>
    </fieldset>
  );
}
