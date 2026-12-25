"use client";

import { useState } from "react";
import Link from "next/link";
import { ActionForm, Checkbox, SelectField, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";
import { ClientPlacePicker, type PlaceClient } from "./client-place-picker";
import { RouteFields } from "./route-fields";
import type { RouteForm } from "@/lib/services/request-routing";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type Option = { value: string; label: string };

export function LeaveRequestForm({ action, today, plannedNotice, earliestPlanned, route = null }: { route?: RouteForm | null; action: Act; today: string; plannedNotice: number; earliestPlanned: string }) {
  const [type, setType] = useState("CASUAL");
  const [duration, setDuration] = useState("FULL");
  const [from, setFrom] = useState(today);
  const changeType = (t: string) => { setType(t); if (t === "PLANNED" && from < earliestPlanned) setFrom(earliestPlanned); };
  return (
    <ActionForm action={action}>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="Type" name="leaveType" placeholder={null} value={type} onChange={(e) => changeType(e.target.value)} options={[
          { value: "CASUAL", label: "Casual" }, { value: "SICK", label: "Sick" }, { value: "PLANNED", label: `Planned (${plannedNotice}+ days ahead)` }, { value: "UNPAID", label: "Unpaid" }, { value: "OTHER", label: "Other" },
        ]} />
        <SelectField label="Duration" name="duration" placeholder={null} value={duration} onChange={(e) => setDuration(e.target.value)} options={[
          { value: "FULL", label: "Full day(s)" }, { value: "FIRST", label: "Half day – first half (morning)" }, { value: "SECOND", label: "Half day – second half (afternoon)" },
        ]} />
        <TextField label={duration === "FULL" ? "From" : "Date"} name="fromDate" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} min={type === "PLANNED" ? earliestPlanned : undefined} />
        {duration === "FULL" ? (
          <TextField label="To" name="toDate" type="date" required defaultValue={from} min={from} key={`t-${type}-${from}`} />
        ) : (
          <input type="hidden" name="toDate" value={from} />
        )}
      </div>
      {duration !== "FULL" && <p className="text-xs text-muted">{duration === "FIRST" ? "You come in after lunch: mark in when you reach; arriving for the second half is not counted as late." : "You leave at lunch: leaving then is not counted as leaving early."} A half-day leave is half a day of leave.</p>}
      {type === "PLANNED" && <p className="text-xs text-muted">Planned leave must be requested and approved at least {plannedNotice} days ahead, so the earliest date is {earliestPlanned}.</p>}
      <TextArea label="Reason" name="reason" rows={2} />
      <RouteFields route={route} />
      <SubmitButton>Request leave</SubmitButton>
    </ActionForm>
  );
}

export function LeaveDecisionForm({ action }: { action: Act }) {
  return (
    <ActionForm action={action}>
      <TextField label="Note (optional)" name="note" />
      <div className="flex gap-2">
        <SubmitButton name="decision" value="approve" size="sm">Approve</SubmitButton>
        <SubmitButton name="decision" value="reject" variant="danger" size="sm">Reject</SubmitButton>
      </div>
    </ActionForm>
  );
}

/** Ask to cancel an approved leave that was not taken (tracker S.No. 131). */
export function LeaveCancelRequestForm({ action, route = null }: { action: Act; route?: RouteForm | null }) {
  return (
    <ActionForm action={action}>
      <TextField label="Why is the leave not needed?" name="reason" required placeholder="e.g. Plan changed, came to office" />
      <RouteFields route={route} />
      <SubmitButton size="sm" variant="secondary">Send cancellation</SubmitButton>
    </ActionForm>
  );
}

/** Team Lead / admin decides a leave cancellation; may record days without a mark-in as present. */
export function LeaveCancelDecisionForm({ action, pastDays }: { action: Act; pastDays: boolean }) {
  return (
    <ActionForm action={action}>
      <TextField label="Note (optional)" name="note" />
      {pastDays && <Checkbox name="markPresent" label="Record past working days without a mark-in as Present" defaultChecked />}
      <div className="flex gap-2">
        <SubmitButton name="decision" value="approve" size="sm">Approve cancellation</SubmitButton>
        <SubmitButton name="decision" value="reject" variant="danger" size="sm">Keep the leave</SubmitButton>
      </div>
    </ActionForm>
  );
}

/** Administrator: correct a day's attendance by hand (client, 8 Dec 2026). Times only for a day worked. */
export function CorrectAttendanceForm({ action, employees, defaults, today }: {
  action: Act; employees: Option[]; today: string;
  defaults: { employeeId?: string; date: string; status?: string | null; timeIn?: string; timeOut?: string };
}) {
  const [status, setStatus] = useState(defaults.status === "ABSENT" || defaults.status === "LEAVE" || defaults.status === "HALF_DAY" ? defaults.status : "PRESENT");
  const worked = status === "PRESENT" || status === "HALF_DAY";
  return (
    <ActionForm action={action} key={`${defaults.employeeId ?? ""}|${defaults.date}`}>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="Person" name="employeeId" required options={employees} defaultValue={defaults.employeeId} />
        <TextField label="Date" name="date" type="date" required defaultValue={defaults.date} max={today} />
      </div>
      <SelectField label="Status" name="status" required placeholder={null} value={status} onChange={(e) => setStatus(e.target.value)}
        options={[{ value: "PRESENT", label: "Present" }, { value: "HALF_DAY", label: "Half day" }, { value: "ABSENT", label: "Absent" }, { value: "LEAVE", label: "Leave" }]} />
      {worked && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Mark-in time" name="timeIn" type="time" required defaultValue={defaults.timeIn || ""} />
          <TextField label="Mark-out time" name="timeOut" type="time" defaultValue={defaults.timeOut || ""} hint="Leave empty if they did not mark out" />
        </div>
      )}
      <TextArea label="Reason for the correction" name="reason" rows={2} required placeholder="e.g. Phone not working — reached office at 9:25, confirmed by the Team Lead" />
      <SubmitButton>Save correction</SubmitButton>
    </ActionForm>
  );
}

/** Senior management changes a leave whose date has passed (client, 8 Dec 2026): cancel it, with the reason. */
export function SeniorLeaveCancelForm({ action }: { action: Act }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <TextField label="Reason for the change" name="reason" required placeholder="e.g. came to office that day" />
      <Checkbox name="markPresent" label="Record past working days without a mark-in as Present" defaultChecked />
      <SubmitButton variant="danger" size="sm">Cancel this leave</SubmitButton>
    </ActionForm>
  );
}

const KINDS = [
  { value: "MARK_ATTENDANCE", label: "Please mark my attendance", hint: "Forgot to mark in, or could not (phone, location, network)? Say when you reached and where you are. The senior you choose is told and can mark it; it moves one level up every half hour — only until the absent cut-off (12:00); after that nobody can. If they don't, send it to the admin. Up to 3 days a month count normally; after that each one is a half day." },
  { value: "LATE_ARRIVAL", label: "I'll be late / half day", hint: "Before your reporting time: your reason and when you expect to arrive (for a half day, your second-half arrival time). Mark in with your location when you reach. One late arrival a month informed in advance is a warning only." },
  { value: "ABSENT", label: "I can't come today", hint: "Raises a leave request for the day for your Team Lead to decide. Without a request in the ERP an absence counts double." },
  { value: "EARLY_LEAVE", label: "Leave early", hint: "Your Team Lead's permission to leave before your scheduled time. Leaving before the half-day time still counts as a half day." },
  { value: "OVERTIME", label: "Stay late (overtime)", hint: "Prior permission to stay after 6:45 PM: what task, and why it cannot wait till tomorrow. Only approved overtime is counted, in real minutes." },
  { value: "WEEKLY_OFF", label: "Weekly off on another day", hint: "For clients without a fixed weekly off: take this day as your weekly off (one a week). Once approved the day is a weekly off — not leave, not absent." },
  { value: "OFF_DAY_WORK", label: "Worked on Sunday / holiday", hint: "Mark in and out as usual on the Sunday or holiday, then send this (or send it beforehand). Once approved, the day is paid as an extra day in that month's salary (half a day for a half day)." },
] as const;

/** One form for everything the rules ask to be raised in the ERP; the fields follow the choice. */
export function RequestForm({ action, today, initialKind, defaults, clients = [], officeLabel = "Office", firmStart = "09:30", markInfo, places = ["OFFICE", "CLIENT_OFFICE", "CLIENT_VISIT"], team = "STANDARD", route = null }: {
  route?: RouteForm | null;
  action: Act; today: string; initialKind?: string;
  defaults: { arrival: string; leaving: string; overtimeUntil: string; monthBack?: string; reachedAt?: string };
  clients?: PlaceClient[]; officeLabel?: string; firmStart?: string;
  /** The person's team: the backend team keeps office hours at a client too (2 Dec 2026). */
  team?: string;
  /** Mark-attendance: cut-off today and how many days were already marked on request this month. */
  markInfo?: { cutoff: string; used: number; limit: number; pastCutoff: boolean; markedIn: boolean };
  /** Where the Team Lead lets them work (Team timings); all three when nothing is set. */
  places?: string[];
}) {
  const [kind, setKind] = useState<string>(KINDS.some((k) => k.value === initialKind) ? initialKind! : "LATE_ARRIVAL");
  const [where, setWhere] = useState(places[0] ?? "OFFICE");
  const info = KINDS.find((k) => k.value === kind)!;
  return (
    <ActionForm action={action}>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">What do you want to tell your senior?</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {KINDS.map((k) => (
            <label key={k.value} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${kind === k.value ? "border-ink bg-paper font-medium" : "border-line hover:border-ink/30"}`}>
              <input type="radio" name="kind" value={k.value} checked={kind === k.value} onChange={() => setKind(k.value)} className="accent-ink" />
              {k.label}
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted">{info.hint}</p>
      </fieldset>
      {kind === "MARK_ATTENDANCE" ? (
        <>
          {markInfo && (
            <p className={`rounded-md border px-3 py-2 text-xs ${markInfo.pastCutoff || markInfo.markedIn ? "border-danger/30 bg-danger-bg text-danger" : markInfo.used >= markInfo.limit ? "border-warn/30 bg-warn-bg text-warn" : "border-line bg-paper text-muted"}`}>
              {markInfo.markedIn ? "You are already marked in today." : markInfo.pastCutoff ? `It is past ${markInfo.cutoff}: attendance can no longer be marked for today by anyone.` : <>Today only · must be marked before <strong>{markInfo.cutoff}</strong>. Marked on request this month: <strong>{markInfo.used} of {markInfo.limit}</strong>{markInfo.used >= markInfo.limit ? " — this one would count as a half day." : "."}</>}
            </p>
          )}
          <input type="hidden" name="requestDate" value={today} />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="I reached at" name="atTime" type="time" required defaultValue={defaults.reachedAt ?? defaults.arrival} key="reached" hint="The time you actually reached" />
            <SelectField label="Where are you working today?" name="workLocation" placeholder={null} value={where} onChange={(e) => setWhere(e.target.value)} options={[
              { value: "OFFICE", label: officeLabel }, { value: "CLIENT_OFFICE", label: "Client office" }, { value: "CLIENT_VISIT", label: "Client visit" },
            ].filter((o) => places.includes(o.value))} />
          </div>
          {where !== "OFFICE" && <ClientPlacePicker clients={clients} label={where === "CLIENT_OFFICE" ? "Which client's office?" : "Which client are you visiting?"} firmStart={firmStart} timing={team === "STANDARD" ? "office" : "client"} />}
        </>
      ) : (
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Date" name="requestDate" type="date" required defaultValue={today} min={kind === "WEEKLY_OFF" || kind === "OFF_DAY_WORK" ? defaults.monthBack : today} key={`d-${kind}`} />
        {kind === "LATE_ARRIVAL" && <TextField label="Expected arrival" name="atTime" type="time" required defaultValue={defaults.arrival} key="arr" />}
        {kind === "EARLY_LEAVE" && <TextField label="Leaving at" name="atTime" type="time" required defaultValue={defaults.leaving} key="leave" />}
        {kind === "OVERTIME" && <TextField label="Expected to finish by" name="atTime" type="time" defaultValue={defaults.overtimeUntil} key="ot" />}
      </div>
      )}
      {kind === "OVERTIME" && (
        <>
          <TextArea label="What task will you be doing?" name="task" rows={2} required />
          <TextArea label="Why can it not wait till tomorrow?" name="whyNotTomorrow" rows={2} required />
        </>
      )}
      <TextArea label={kind === "OVERTIME" ? "Anything else" : kind === "OFF_DAY_WORK" ? "What work, for which client" : kind === "MARK_ATTENDANCE" ? "Why could you not mark it yourself?" : "Reason"} name="reason" rows={2} required={kind !== "OVERTIME"} key={`r-${kind}`} defaultValue={kind === "OVERTIME" ? "Urgent work" : undefined} />
      <RouteFields route={route} />
      <SubmitButton>{kind === "MARK_ATTENDANCE" ? "Ask to mark it" : kind === "LATE_ARRIVAL" || kind === "ABSENT" ? "Inform my senior" : "Ask my senior"}</SubmitButton>
    </ActionForm>
  );
}

/** Team Lead's decision. A late intimation is accepted by default and can be marked not genuine. */
export function RequestDecisionForm({ action, late, approveLabel, rejectLabel }: { action: Act; late: boolean; approveLabel?: string; rejectLabel?: string }) {
  return (
    <ActionForm action={action}>
      <TextField label="Note (optional)" name="note" />
      <div className="flex flex-wrap gap-2">
        <SubmitButton name="decision" value="approve" size="sm">{approveLabel ?? (late ? "Accept reason" : "Approve")}</SubmitButton>
        <SubmitButton name="decision" value="reject" variant="danger" size="sm">{rejectLabel ?? (late ? "Not genuine" : "Reject")}</SubmitButton>
      </div>
    </ActionForm>
  );
}

const toHhmm = (min: number) => `${String(Math.floor((((min % 1440) + 1440) % 1440) / 60)).padStart(2, "0")}:${String(((min % 60) + 60) % 60).padStart(2, "0")}`;

type Place = "OFFICE" | "CLIENT_OFFICE" | "CLIENT_VISIT";
type Team = "STANDARD" | "ONSITE" | "MULTI_CLIENT" | "DRIVER";
/** Where each team marks in unless the Team Lead ticks otherwise. */
const TEAM_PLACES: Record<Team, Place[]> = { STANDARD: ["OFFICE"], ONSITE: ["CLIENT_OFFICE"], MULTI_CLIENT: ["OFFICE", "CLIENT_OFFICE", "CLIENT_VISIT"], DRIVER: ["OFFICE"] };

/**
 * Team timings (2 Dec 2026): first the team, which decides the hours; for the outsourcing team also the
 * client and its opening time; then where they may mark in.
 */
type ScheduleDefaults = { employeeId?: string; team?: Team; places?: Place[]; time?: string; site?: string };

export function ScheduleForm({ action, employees, defaults, current = {}, teams, outsourcingMinutes, driver, clientsByEmployee = {}, labels }: {
  action: Act; employees: Option[];
  defaults?: ScheduleDefaults;
  /** Each team member's present settings: picking someone shows what is set for them now. */
  current?: Record<string, ScheduleDefaults>;
  /** The three teams with their hours, e.g. "Backend team" / "Office 09:30–18:30 (9 h)". */
  teams: { value: Team; label: string; hint: string }[];
  /** Length of the outsourcing team's day (minutes). */
  outsourcingMinutes: number;
  /** Drivers: regular duty (minutes) and the firm's usual driver reporting time. Absent = this person may not set drivers. */
  driver?: { minutes: number; usual: string };
  /** Each team member's allocated clients for the client list (tracker S.No. 124: only allocated clients). */
  clientsByEmployee?: Record<string, PlaceClient[]>;
  labels: Record<Place, string>;
}) {
  const [employeeId, setEmployeeId] = useState(defaults?.employeeId ?? "");
  const clients = employeeId ? clientsByEmployee[employeeId] ?? [] : [];
  const who = employees.find((e) => e.value === employeeId)?.label.split(" — ")[0];
  const [team, setTeam] = useState<Team>(defaults?.team ?? "STANDARD");
  const [places, setPlaces] = useState<Place[]>(defaults?.places?.length ? defaults.places : TEAM_PLACES[defaults?.team ?? "STANDARD"]);
  const [time, setTime] = useState(defaults?.time ?? "10:00");
  const [hh, mm] = time.split(":").map(Number);
  const ends = Number.isFinite(hh) ? toHhmm(hh * 60 + (mm || 0) + (team === "DRIVER" && driver ? driver.minutes : outsourcingMinutes)) : null;
  const toggle = (p: Place) => setPlaces((xs) => (xs.includes(p) ? xs.filter((x) => x !== p) : [...xs, p]));
  const pickTeam = (t: Team) => { setTeam(t); setPlaces(TEAM_PLACES[t]); if (t === "DRIVER" && driver) setTime(current[employeeId]?.team === "DRIVER" && current[employeeId]?.time ? current[employeeId]!.time! : driver.usual); };
  return (
    <ActionForm action={action}>
      <SelectField label="Team member" name="employeeId" required options={employees} value={employeeId} onChange={(e) => {
        const id = e.target.value;
        setEmployeeId(id);
        const c = current[id];
        if (c) { setTeam(c.team ?? "STANDARD"); setPlaces(c.places?.length ? c.places : TEAM_PLACES[c.team ?? "STANDARD"]); if (c.time) setTime(c.time); }
      }} />
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">Team</legend>
        <div className="grid gap-2">
          {teams.map((t) => (
            <label key={t.value} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${team === t.value ? "border-ink bg-paper" : "border-line hover:border-ink/30"}`}>
              <input type="radio" name="team" value={t.value} checked={team === t.value} onChange={() => pickTeam(t.value)} className="mt-0.5 accent-ink" />
              <span><span className={team === t.value ? "font-medium" : undefined}>{t.label}</span><span className="block text-xs text-muted">{t.hint}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      {team === "ONSITE" && (
        <div className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <ClientPlacePicker key={employeeId} clients={clients} name="siteName" required label={who ? `Client — ${who}'s allocated clients` : "Client"} defaultValue={current[employeeId]?.site ?? (employeeId === defaults?.employeeId ? defaults?.site : undefined)} scheduleHint
              onPick={(c) => { if (c.opens) setTime(c.opens); }} />
            {!employeeId ? <p className="mt-1 text-xs text-muted">Choose the team member first: their allocated clients are listed.</p>
              : clients.length === 0 && <p className="mt-1 text-xs text-warn">No client is allocated to {who ?? "this person"}. <Link href="/app/allocations" className="font-medium underline">Allocate them on Team allocation</Link> first, or type the client&apos;s name.</p>}
          </div>
          <TextField label="Client's opening time" name="siteReportingTime" type="time" required value={time} onChange={(e) => setTime(e.target.value)} hint={ends ? `Day: ${time}–${ends}` : undefined} />
        </div>
      )}
      {team === "DRIVER" && driver && (
        <div className="rounded-lg border border-line p-3">
          <TextField label="Usual reporting time" name="siteReportingTime" type="time" required value={time} onChange={(e) => setTime(e.target.value)}
            hint={ends ? `Duty ${time}–${ends} (${Math.round((driver.minutes / 60) * 100) / 100} h). Every hour after that is overtime, paid automatically. To change one day only (late-night duty), use “Reporting time for a day” below.` : undefined} />
        </div>
      )}
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">Marks in at</legend>
        <div className="flex flex-wrap gap-2">
          {(["OFFICE", "CLIENT_OFFICE", "CLIENT_VISIT"] as Place[]).map((p) => (
            <label key={p} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors ${places.includes(p) ? "border-ink bg-paper font-medium" : "border-line hover:border-ink/30"}`}>
              <input type="checkbox" name="places[]" value={p} checked={places.includes(p)} onChange={() => toggle(p)} className="accent-ink" />
              {labels[p]}
            </label>
          ))}
        </div>
        {places.length === 0 && <p className="mt-1.5 text-xs text-danger">Tick at least one place.</p>}
      </fieldset>
      <SubmitButton>Save timing</SubmitButton>
    </ActionForm>
  );
}

export function LunchShiftForm({ action, employees, defaultTime }: { action: Act; employees: Option[]; defaultTime: string }) {
  return (
    <ActionForm action={action}>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="Team member (in today)" name="employeeId" required options={employees} />
        <TextField label="Lunch from" name="lunchAt" type="time" required defaultValue={defaultTime} />
      </div>
      <SubmitButton>Move today&apos;s lunch</SubmitButton>
    </ActionForm>
  );
}

/** Driver policy (3 Dec 2026): Admin / Management move one person's reporting time for one day, with the reason. */
export function ReportingOverrideForm({ action, employees, defaultDate }: { action: Act; employees: Option[]; defaultDate: string }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <SelectField label="Person" name="employeeId" required options={employees} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Date" name="workDate" type="date" required defaultValue={defaultDate} />
        <TextField label="New reporting time" name="reportingTime" type="time" required defaultValue="11:00" />
      </div>
      <TextArea label="Reason" name="reason" rows={2} required placeholder="e.g. Late-night duty on 3 Dec — dropped Sir home at 11:30 pm" />
      <SubmitButton>Change reporting time</SubmitButton>
    </ActionForm>
  );
}
