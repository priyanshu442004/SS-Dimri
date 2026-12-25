"use client";

import { useId, useState, type ChangeEvent } from "react";
import { ActionForm, SelectField, SubmitButton, TextArea, TextField, type FormState } from "@/components/form";
import { TABLE_FILE_ACCEPT } from "@/lib/table-file-accept";

type Act = (p: FormState, fd: FormData) => Promise<FormState>;
type D = Record<string, string>;

function FileInput({ label, name, accept = "application/pdf,image/*" }: { label: string; name: string; accept?: string }) {
  const id = `${name}-${useId()}`;
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">{label}</label>
      <input id={id} name={name} type="file" accept={accept} className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm" />
    </div>
  );
}

export function OrganizationForm({ action, d, usedLicences }: { action: Act; d: D; usedLicences: number }) {
  return (
    <ActionForm action={action}>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Trade name" name="tradeName" required defaultValue={d.tradeName} />
        <TextField label="Legal name" name="legalName" defaultValue={d.legalName} />
        <TextArea label="Address" name="address" rows={2} defaultValue={d.address} className="sm:col-span-2" />
        <TextField label="PAN" name="pan" defaultValue={d.pan} />
        <TextField label="TAN" name="tan" defaultValue={d.tan} />
        <TextField label="GSTIN" name="gstin" defaultValue={d.gstin} />
        <FileInput label="Profile picture / logo" name="profilePicture" accept="image/*" />
        <TextField label="Contact person" name="contactPersonName" defaultValue={d.contactPersonName} />
        <TextField label="Contact mobile" name="contactMobile" defaultValue={d.contactMobile} />
        <TextField label="Contact email" name="contactEmail" type="email" defaultValue={d.contactEmail} />
        <TextField label="Phone" name="contactPhone" defaultValue={d.contactPhone} />
        <SelectField label="Access" name="accessMode" placeholder={null} defaultValue={d.accessMode} options={[{ value: "MULTI_USER", label: "Multi-user" }, { value: "SINGLE_USER", label: "Single user" }]} />
        <TextField label="User licences (sub-users)" name="licensedUserLimit" type="number" min={1} defaultValue={d.licensedUserLimit} hint={`${usedLicences} in use`} />
        <TextField label="Number of employees" name="declaredEmployeeCount" type="number" min={0} defaultValue={d.declaredEmployeeCount} />
        <TextField label="Number of clients" name="declaredClientCount" type="number" min={0} defaultValue={d.declaredClientCount} />
        <TextField label="Probation / trial period (days)" name="defaultProbationDays" type="number" min={0} defaultValue={d.defaultProbationDays} />
      </div>
      <SubmitButton>Save</SubmitButton>
    </ActionForm>
  );
}

export function CertificateForm({ action, d, replacing }: { action: Act; d: D; replacing: boolean }) {
  return (
    <ActionForm action={action}>
      <TextField label="Certificate name" name="certificateName" defaultValue={d.certificateName} />
      <TextField label="Certificate number" name="certificateNumber" defaultValue={d.certificateNumber} />
      <div className="grid grid-cols-2 gap-2">
        <TextField label="Issued on" name="issuedOn" type="date" defaultValue={d.issuedOn} />
        <TextField label="Expires on" name="expiresOn" type="date" defaultValue={d.expiresOn} />
      </div>
      <FileInput label={replacing ? "Replace file (optional)" : "Certificate file"} name="file" />
      <SubmitButton variant="secondary">{replacing ? "Update certificate" : "Upload certificate"}</SubmitButton>
    </ActionForm>
  );
}

export function LeavePolicyDocForm({ action }: { action: Act }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <TextField label="Title" name="title" placeholder="Leave & Timing Policy" />
      <TextField label="Effective from" name="effectiveFrom" type="date" />
      <FileInput label="Document" name="file" accept="application/pdf,image/*,.docx" />
      <SubmitButton variant="secondary">Upload</SubmitButton>
    </ActionForm>
  );
}

export function PolicyForm({ action, d }: { action: Act; d: D }) {
  const t = (label: string, name: string, hint?: string) => <TextField key={name} label={label} name={name} type="time" defaultValue={d[name]} hint={hint} />;
  const n = (label: string, name: string, hint?: string, step?: string) => <TextField key={name} label={label} name={name} type="number" step={step} defaultValue={d[name]} hint={hint} />;
  return (
    <ActionForm action={action}>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Office timings (rules 5 and 7)</legend>
        <TextField label="Office name" name="officeName" defaultValue={d.officeName} hint="Shown as the first work location, e.g. Naraina Office" />
        {t("Office start", "officeStart")}{t("Grace until", "reportingGraceUntil", "Up to 15 minutes late: no deduction")}
        {t("Office end", "officeEnd")}{t("Lunch from", "lunchStart")}{t("Lunch to", "lunchEnd", "Never more than this; a Team Lead may move it")}
        <TextField label="Outsourcing team day (hours)" name="onsiteRequiredHours" type="number" step="0.25" min={1} max={16} defaultValue={d.onsiteRequiredMinutes ? String(Number(d.onsiteRequiredMinutes) / 60) : "9"} hint="From the client's opening time" />
        <TextField label="Multi-client visit team: day at a client (hours)" name="multiClientSiteHours" type="number" step="0.25" min={1} max={16} defaultValue={d.multiClientSiteMinutes ? String(Number(d.multiClientSiteMinutes) / 60) : "8.5"} hint="When they mark in or out at a client. At the office: office hours" />
        <SelectField label="Photo (selfie) at mark-in / out" name="attendancePhoto" placeholder={null} defaultValue={d.attendancePhoto || "OPTIONAL"} options={[
          { value: "OFF", label: "Disabled — no photo" }, { value: "OPTIONAL", label: "Enabled — optional" }, { value: "REQUIRED", label: "Enabled — required" },
        ]} hint="Photos taken by a Team Lead for someone else are always required" />
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Reporting and late arrival (rules 3 and 6)</legend>
        {t("Marked absent if not in by", "autoAbsentAt", "The ERP marks the day Absent; it cannot become Present")}
        {n("Late days (15 min – 1 h) per half day", "lateArrivalsPerHalfDay", "3 in a month = half a day's salary")}
        {n("Late by more than (minutes) = half day", "veryLateAfterMinutes", "60 = over an hour late is a half day")}
        {n("Late arrivals excused a month", "lateGracePerMonth", "With a genuine reason, informed in the ERP beforehand")}
        {n("Days a month attendance may be marked on request", "requestMarksPerMonth", "“Please mark my attendance” (forgot / could not mark). Each day after this counts as a half day")}
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Leaving early, staying late and overtime (rules 8 and 9)</legend>
        {t("Half day if leaving before", "halfDayIfLeavingBefore")}
        {t("Overtime counts after", "leavingGraceUntil", "Prior approval needed; actual minutes from the next minute")}
        {n("Overtime minutes paid as one day", "overtimeMinutesPerDay", "Pay = day rate × overtime minutes ÷ this (for an office-length day; a shorter day in proportion)")}
        {t("Remind to mark out at", "markOutReminderAt", "Anyone still marked in gets a reminder")}
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Leave (rule 10)</legend>
        {n("Paid leaves per month (with intimation)", "paidLeavesPerMonth", undefined, "0.5")}
        {n("Planned leave notice (days)", "plannedLeaveNoticeDays", "Request and approval this many days ahead")}
        {n("Days added for a month without leave", "noLeaveBonusDays", undefined, "0.5")}
        {n("Days counted for an absence without a request", "unrequestedAbsenceDays", "2 = double absent", "0.5")}
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Morning plan and EOD report (rule 2)</legend>
        {t("First check of the day: morning plan", "planCheckAt", "Member and Team Lead are reminded at this time")}
        {t("Second check: progress update after lunch", "progressCheckAt", "Member and Team Lead are reminded at this time")}
        {t("Morning plan is late after", "morningPlanBy")}
        {n("Fine for an EOD not filed (₹)", "eodPenaltyRupees", "Filed the same day, or next morning within 1 hour of marking in = no fine")}
        {n("Fine for a Team Lead not escalating (₹)", "leadPenaltyRupees")}
        {n("EOD not filed: move one level up after (minutes)", "eodEscalateMinutes", "Office minutes. First the immediate senior, then their senior, up to the administrators")}
        {n("Request not decided: move one level up after (minutes)", "requestEscalateMinutes", "Office minutes, for leave, late, overtime, client holiday … (240 = 4 hours)")}
        {t("Remind the approver of plans not approved by", "planApprovalRemindAt", "Once a day; listed in Exception reports → Morning plan approval")}
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Attendance location (geofence)</legend>
        <SelectField label="Outside the range of the place chosen" name="geofenceMode" placeholder={null} defaultValue={d.geofenceMode || "ENFORCE"} options={[
          { value: "ENFORCE", label: "Do not allow attendance" }, { value: "FLAG", label: "Allow, but flag it in the reports" }, { value: "OFF", label: "Off (no location check)" },
        ]} hint="Checked for mark in / out and client check-in / out, only at places whose location is set" />
        {n("Range (metres)", "geofenceRadiusM", "Default for every place; a place may have its own range")}
        <SelectField label="A client / place with no location set" name="geofenceUnknown" placeholder={null} defaultValue={d.geofenceUnknown || "ALLOW"} options={[
          { value: "ALLOW", label: "Allow (nothing to check against)" }, { value: "BLOCK", label: "Do not allow: needs the admin's one-time permission" },
        ]} hint="Only when the setting above is “Do not allow”" />
        <p className="self-end text-xs text-muted sm:col-span-2">A refused person can ask for a one-time permission; administrators decide under Attendance → Location permissions. Office location(s): Settings → <a href="/app/settings?tab=locations" className="font-medium text-brand-700 underline">Attendance locations</a>. A client&apos;s location(s): on the client&apos;s page.</p>
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Drivers: duty and overtime</legend>
        {t("Drivers' usual reporting time", "driverReportingTime", "A driver's own time can be set in Attendance → Team timings; one day's time in “Reporting time for a day”")}
        <TextField label="Regular duty (hours)" name="driverDutyHours" type="number" step="0.5" min={4} max={16} defaultValue={d.driverDutyMinutes ? String(Number(d.driverDutyMinutes) / 60) : "10"} hint="Overtime starts after this many hours from check-in" />
        {n("Overtime rate (₹ per hour)", "driverOvertimeRate", "Paid automatically from check-in / check-out; no request needed", "1")}
        <SelectField label="Count overtime in" name="driverOvertimeStepMinutes" placeholder={null} defaultValue={d.driverOvertimeStepMinutes || "30"} options={[
          { value: "60", label: "Completed hours only" }, { value: "30", label: "Completed half hours" }, { value: "15", label: "Completed quarter hours" }, { value: "1", label: "Exact minutes" },
        ]} hint="Part of an hour: e.g. 1 h 40 min counts 1.5 h with half hours" />
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Advance policy (checked before a request goes for approval)</legend>
        {n("Minimum service (months)", "advanceMinServiceMonths", "0 = anyone may ask")}
        {n("Maximum, as times the monthly salary", "advanceMaxTimesSalary", "1 = up to one month's salary; blank = no limit", "0.5")}
        {n("Maximum amount (₹)", "advanceMaxAmount", "Blank = no fixed limit")}
        {n("Most monthly instalments", "advanceMaxInstalments", "Amount ÷ monthly deduction may not need more months than this; 0 = no limit")}
        {n("Monthly deduction at most (% of salary)", "advanceMaxEmiPercent", "0 = no limit")}
        <SelectField label="Only one open advance at a time" name="advanceOneOpenOnly" placeholder={null} defaultValue={d.advanceOneOpenOnly === "on" ? "yes" : "no"} options={[
          { value: "yes", label: "Yes — finish the open advance first" }, { value: "no", label: "No" },
        ]} />
      </fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-semibold">Conveyance and salary</legend>
        {n("Conveyance rate per km (₹, own vehicle)", "conveyanceRatePerKm", "SSDA conveyance sheet: ₹4.50 a km", "0.05")}
        {n("Salary paid on (day of next month)", "salaryPayDay", "Shown on the salary slip, e.g. 10 = paid on the 10th")}
      </fieldset>
      <SubmitButton>Save policy</SubmitButton>
    </ActionForm>
  );
}

/** Upload the firm's holiday list (Excel "ERP Import" sheet, or CSV); replaces the list from a date. */
export function HolidayUploadForm({ action, today }: { action: Act; today: string }) {
  const id = useId();
  return (
    <ActionForm action={action}>
      <div>
        <label htmlFor={id} className="mb-1 block text-sm font-medium">Holiday list (Excel or CSV)</label>
        <input id={id} name="file" type="file" required accept={TABLE_FILE_ACCEPT} className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm" />
        <p className="mt-1 text-xs text-muted">Columns: Date | Holiday Name | Day | Year | Holiday Type | Remark (only Date and Holiday Name are needed). Holiday Type “Working” = the office is open on that festival.</p>
      </div>
      <TextField label="New list applies from" name="effectiveFrom" type="date" required defaultValue={today}
        hint="The file replaces the holidays of the years in it, from this date on. Earlier dates and other years stay, so past attendance and salary do not change." />
      <SubmitButton variant="secondary" confirm="Replace the holidays of the years in this file (from this date on)? Fixed yearly holidays stay.">Upload holiday list</SubmitButton>
    </ActionForm>
  );
}

export function HolidayForm({ action }: { action: Act }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <div className="flex flex-wrap items-end gap-2">
        <TextField label="Date" name="holidayDate" type="date" required />
        <div className="min-w-0 flex-1"><TextField label="Holiday" name="name" required placeholder="e.g. Diwali" /></div>
        <SubmitButton variant="secondary">Add</SubmitButton>
      </div>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="everyYear" className="mt-0.5 accent-brand-700" /> <span>Every year on this date <span className="text-xs text-muted">(carries forward by itself, e.g. 26 January, 25 December)</span></span></label>
    </ActionForm>
  );
}

export function ListItemForm({ action, withSeniority }: { action: Act; withSeniority?: boolean }) {
  return (
    <ActionForm action={action} resetOnSuccess>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1"><TextField label="Name" name="name" required /></div>
        {withSeniority && (
          <SelectField label="Seniority" name="seniorityLevel" placeholder="Not set" options={[
            { value: "JUNIOR", label: "Junior" }, { value: "MID_LEVEL", label: "Mid-level" }, { value: "SENIOR", label: "Senior" },
          ]} />
        )}
        <SubmitButton variant="secondary">Add</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function PreferencesForm({ action, basis, graceDays, penalty }: { action: Act; basis: string; graceDays: string; penalty: string }) {
  return (
    <ActionForm action={action}>
      <TextField label="Timesheet penalty per breach (₹)" name="timesheetPenaltyRupees" type="number" min={0} max={100000} required defaultValue={penalty} hint="Used for the estimate of days without a timesheet in the reports. EOD fines are set in the Leave & timing policy. Enter 0 to switch it off." />
      <SelectField
        label="Count pending days on"
        name="pendingDaysBasis"
        required
        defaultValue={basis}
        options={[{ value: "CALENDAR", label: "Calendar days (every day counts)" }, { value: "BUSINESS", label: "Business days (Sundays excluded)" }]}
        hint="Used by the pending tracker, communication timesheet and client reports. Office holidays (Leave & timing policy) are used by attendance and payroll."
      />
      <TextField
        label="Client access while awaiting approval (days)"
        name="approvalGraceDays"
        type="number"
        min={0}
        max={90}
        required
        defaultValue={graceDays}
        hint="Newly registered businesses can use the client portal for this many days (from registration) before you approve them. 0 = no access until approved. Staff never get access before approval."
      />
      <SubmitButton>Save preferences</SubmitButton>
    </ActionForm>
  );
}

/**
 * Letterhead printed on salary slips (tracker S.No. 114): name, tagline, office address, office phone,
 * website and logo, with a live preview. The logo is resized in the browser and saved as a small image.
 */
export function LetterheadForm({ action, d }: { action: Act; d: D }) {
  const [v, setV] = useState({ name: d.letterheadName, tagline: d.letterheadTagline, address: d.letterheadAddress, phone: d.letterheadPhone, website: d.letterheadWebsite });
  const [logo, setLogo] = useState(d.letterheadLogo);
  const [error, setError] = useState("");
  const field = (k: keyof typeof v) => ({ value: v[k], onChange: (e: ChangeEvent<HTMLInputElement>) => setV((x) => ({ ...x, [k]: e.target.value })) });
  async function pick(file: File | undefined) {
    setError("");
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return setError("Choose a PNG or JPEG image.");
    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      await new Promise((ok, fail) => { img.onload = ok; img.onerror = fail; img.src = url; });
      const scale = Math.min(1, 360 / img.naturalWidth, 240 / img.naturalHeight);
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * scale));
      c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const data = c.toDataURL("image/png");
      if (data.length > 500_000) return setError("The logo is too large even after resizing. Choose a simpler image.");
      setLogo(data);
    } catch {
      setError("The image could not be read. Choose another file.");
    }
  }
  const lines = [v.address && (/^office\s*:/i.test(v.address) ? v.address : `Office: ${v.address}`), [v.phone && `Phone: ${v.phone}`, v.website && `Web: ${v.website}`].filter(Boolean).join("   |   ")].filter(Boolean);
  return (
    <ActionForm action={action}>
      <input type="hidden" name="letterheadLogo" value={logo} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Name on the letterhead" name="letterheadName" placeholder={d.tradeName} hint="Blank = the trade name" {...field("name")} />
        <TextField label="Tagline" name="letterheadTagline" placeholder="e.g. Financial & Tax Consultants" {...field("tagline")} />
        <TextField label="Office address (one line)" name="letterheadAddress" className="sm:col-span-2" placeholder="e.g. B-191, 2nd Floor, Naraina Indl. Area, Ph.-1, Delhi-28" {...field("address")} />
        <TextField label="Office phone" name="letterheadPhone" placeholder="e.g. 011-47094120" hint="The office number only — no personal mobile" {...field("phone")} />
        <TextField label="Website" name="letterheadWebsite" placeholder="e.g. www.ssdimri.com" {...field("website")} />
        <div className="sm:col-span-2">
          <label className="mb-1 block text-sm font-medium" htmlFor="letterhead-logo">Logo</label>
          <div className="flex flex-wrap items-center gap-3">
            <input id="letterhead-logo" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pick(e.target.files?.[0])} className="block text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm" />
            {logo && <button type="button" onClick={() => setLogo("")} className="text-sm text-danger hover:underline">Remove logo</button>}
          </div>
          {error && <p className="mt-1 text-sm text-danger">{error}</p>}
        </div>
      </div>
      <div aria-label="Preview" className="rounded-lg border border-line bg-white p-4 text-[#1f2937]">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Preview — top of the salary slip</p>
        <div className="flex items-end justify-between gap-4 border-b-[3px] border-[#1f3a5f] pb-2">
          <div className="flex min-w-0 items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- inline data: image, not optimisable */}
            {logo && <img src={logo} alt="" className="h-14 w-20 shrink-0 object-contain" />}
            <div className="min-w-0">
              <p className="text-lg font-bold leading-tight text-[#1f3a5f]">{v.name || d.tradeName}</p>
              {v.tagline && <p className="text-xs font-bold text-slate-700">{v.tagline}</p>}
              {lines.map((l) => <p key={l} className="text-[11px] text-slate-500">{l}</p>)}
            </div>
          </div>
          <div className="shrink-0 text-right"><p className="text-sm font-bold tracking-wide text-[#1f3a5f]">SALARY SLIP</p><p className="text-[11px] text-slate-500">For the month of …</p></div>
        </div>
      </div>
      <SubmitButton>Save letterhead</SubmitButton>
    </ActionForm>
  );
}
