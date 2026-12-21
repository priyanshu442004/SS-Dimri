"use client";

import { createContext, useActionState, useContext, useEffect, useId, useRef, useState, useTransition, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { unstable_rethrow } from "next/navigation";
import { clsx } from "clsx";
import { Copy, Eye, EyeOff } from "lucide-react";
import { buttonClass } from "@/components/ui";
import { toast } from "@/components/toaster";
import { useViewOnly, ViewOnlyProvider } from "@/components/view-only";
import { VoiceTypingField } from "@/components/voice-typing";
import { joinMobile } from "@/lib/validation/identifiers";
import { t } from "@/lib/i18n";

// Forms post to server actions. Validation runs on the server (Zod); this
// layer only displays the returned field errors and status message.

export type FormState = { ok?: boolean; message?: string; fieldErrors?: Record<string, string[] | undefined>; confirm?: string };
type Action = (prev: FormState, fd: FormData) => Promise<FormState>;

export const ErrorsContext = createContext<FormState["fieldErrors"]>(undefined);
const PendingContext = createContext(false);

/**
 * Submit via onSubmit + a transition instead of the `action` prop: React 19
 * resets uncontrolled fields after every `action` submission, which would wipe
 * what the user typed whenever the server returns a validation error. The
 * clicked button is passed as the FormData submitter so its name/value is sent.
 */
export function useSubmitWithoutReset(formAction: (fd: FormData) => void) {
  const [, startTransition] = useTransition();
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const fd = new FormData(e.currentTarget, submitter);
    startTransition(() => formAction(fd));
  };
}

export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess = false,
  successMessage,
  own = false,
}: {
  action: Action;
  children: ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
  successMessage?: string;
  /** About the person's own login (password): also for a view-only login. */
  own?: boolean;
}) {
  const viewOnly = useViewOnly() && !own;
  // A failed call (server error, or an action from an older deployment) becomes an
  // error message on the form instead of the full-page error screen; typed values stay.
  const [state, formAction, pending] = useActionState(async (prev: FormState, fd: FormData): Promise<FormState> => {
    try {
      let result = await action(prev, fd);
      // The server asks for a yes first (e.g. "already allocated to … — continue?"): ask, then send again.
      if (result.confirm) {
        if (!window.confirm(result.confirm)) return { ok: false, message: "Not saved." };
        fd.set("confirmed", "on");
        result = await action(prev, fd);
      }
      // Announce now as well: a successful save often re-renders the page without this form
      // (e.g. a plan becomes "sent"), and the effect below would then never run. Toasts with the
      // same text are merged, so a form that stays on the page does not show it twice.
      announce(result, successMessage);
      return result;
    } catch (e) {
      unstable_rethrow(e); // redirects after success
      return { ok: false, message: "Could not submit the form. Please try again, or reload the page if it keeps happening." };
    }
  }, {});
  const ref = useRef<HTMLFormElement>(null);
  const onSubmit = useSubmitWithoutReset(formAction);
  // A message carrying a one-time link must not disappear: it stays in the form with a copy button.
  const link = state.ok && state.message && LINK_RE.test(state.message) ? state.message : null;
  // Every other result (success or failure) is announced as a toast; field errors stay inline.
  useEffect(() => {
    if (state.ok && resetOnSuccess) ref.current?.reset();
    announce(state, successMessage);
  }, [state, resetOnSuccess, successMessage]);
  // View-only login: the details can be read, not changed (SubmitButton shows nothing).
  if (viewOnly) return <fieldset disabled data-view-only-form className={clsx("min-w-0 space-y-4", className)}>{children}</fieldset>;
  return (
    <ViewOnlyProvider value={false}>
    <form ref={ref} onSubmit={onSubmit} className={clsx("space-y-4", className)} noValidate>
      <PendingContext.Provider value={pending}>
        <ErrorsContext.Provider value={state.fieldErrors}>{children}</ErrorsContext.Provider>
      </PendingContext.Provider>
      {link && <LinkPanel message={link} />}
    </form>
    </ViewOnlyProvider>
  );
}

const LINK_RE = /https?:\/\/\S+/;

function announce(state: FormState, successMessage?: string) {
  const message = state.message ?? (state.ok ? successMessage : undefined);
  if (state.ok && message && LINK_RE.test(message)) toast("Secure link created. Copy it from the box below and share it privately.", "success");
  else if (message) toast(message, state.ok === false ? "error" : "success");
  else if (state.ok === false && state.fieldErrors) toast("Please check the highlighted fields.", "error");
}

/** Persistent box for a message containing a one-time link, with a copy button. */
function LinkPanel({ message }: { message: string }) {
  const url = LINK_RE.exec(message)?.[0] ?? "";
  return (
    <div role="status" className="app-rise rounded-xl border border-ok/30 bg-ok-bg p-3 text-sm text-ok">
      <p className="break-all">{message}</p>
      <button
        type="button"
        onClick={() => navigator.clipboard.writeText(url).then(() => toast("Link copied to the clipboard.", "info"), () => toast("Couldn't copy automatically. Select the link and copy it.", "warning"))}
        className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-ok/40 bg-surface px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-ink/40 active:scale-95"
      >
        <Copy className="size-3.5" aria-hidden /> Copy link
      </button>
    </div>
  );
}

export function SubmitButton({
  children,
  variant = "primary",
  confirm,
  name,
  value,
  size = "md",
}: {
  children: ReactNode;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  confirm?: string;
  name?: string;
  value?: string;
  size?: "sm" | "md";
}) {
  const pending = useContext(PendingContext);
  if (useViewOnly()) return null;
  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={pending}
      aria-busy={pending}
      className={buttonClass(variant, size)}
      onClick={(e) => {
        if (confirm && !window.confirm(t(confirm))) e.preventDefault();
      }}
    >
      {/* Both states keep the same elements (only hidden/shown), so browser extensions or page
          translation that rewrite the button's text cannot break React's update and crash the page. */}
      <span aria-hidden className={clsx("size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent", !pending && "hidden")} />
      <span className={clsx(!pending && "hidden")}>Saving…</span>
      <span className={clsx("inline-flex items-center gap-2", pending && "hidden")}>{children}</span>
    </button>
  );
}

/** Class of the standard text input; for custom inputs that must match the form fields. */
export const inputCls =
  "block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted/70 transition-[border-color,box-shadow] duration-200 hover:border-ink/25 focus:border-ink focus:outline-none focus:ring-4 focus:ring-marigold-soft aria-[invalid=true]:border-danger aria-[invalid=true]:focus:ring-danger-bg";

export function useFieldError(name: string) {
  const errors = useContext(ErrorsContext);
  return errors?.[name]?.[0];
}

type FieldBase = { label: string; name: string; hint?: string; required?: boolean; className?: string };

/** onInput handler for identifiers (PAN, GSTIN, TAN…): upper-cases as the user types, keeping the caret. */
export function upperCaseInput(e: FormEvent<HTMLInputElement>) {
  const el = e.currentTarget;
  const upper = el.value.toUpperCase();
  if (upper === el.value) return;
  const { selectionStart, selectionEnd } = el;
  el.value = upper;
  el.setSelectionRange(selectionStart, selectionEnd);
}

/** Common dialling codes; India first. */
const COUNTRY_CODES = [
  ["+91", "India"], ["+1", "USA / Canada"], ["+44", "United Kingdom"], ["+971", "UAE"], ["+966", "Saudi Arabia"],
  ["+974", "Qatar"], ["+965", "Kuwait"], ["+968", "Oman"], ["+973", "Bahrain"], ["+65", "Singapore"],
  ["+60", "Malaysia"], ["+61", "Australia"], ["+64", "New Zealand"], ["+49", "Germany"], ["+33", "France"],
  ["+31", "Netherlands"], ["+41", "Switzerland"], ["+39", "Italy"], ["+34", "Spain"], ["+353", "Ireland"],
  ["+81", "Japan"], ["+82", "South Korea"], ["+86", "China"], ["+852", "Hong Kong"], ["+66", "Thailand"],
  ["+62", "Indonesia"], ["+63", "Philippines"], ["+84", "Vietnam"], ["+977", "Nepal"], ["+975", "Bhutan"],
  ["+880", "Bangladesh"], ["+94", "Sri Lanka"], ["+960", "Maldives"], ["+27", "South Africa"], ["+254", "Kenya"],
  ["+234", "Nigeria"], ["+7", "Russia / Kazakhstan"], ["+55", "Brazil"], ["+52", "Mexico"],
] as const;

/**
 * Mobile number with a country-code selector. Only digits can be typed; an Indian
 * (+91) number must be 10 digits. Posts one value under `name`: the 10 digits for
 * India, or +<code><number> otherwise (validate with intlMobileSchema).
 */
export function PhoneField({ label, name, hint, required, className }: FieldBase) {
  const error = useFieldError(name);
  const id = `${name}-${useId()}`;
  const [code, setCode] = useState("+91");
  const [digits, setDigits] = useState("");
  const india = code === "+91";
  const max = india ? 10 : 15 - (code.length - 1);
  const incomplete = india && digits.length > 0 && digits.length < 10;
  const shownHint = incomplete ? `${10 - digits.length} more digit${digits.length === 9 ? "" : "s"} needed` : hint ?? (india ? "10-digit mobile number" : "Number without the country code");
  return (
    <FieldShell {...{ label, id, hint: shownHint, required, className, error }}>
      <div className="flex gap-2">
        <input type="hidden" name={name} value={joinMobile(code, digits) ?? ""} />
        <select
          aria-label="Country code"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            if (e.target.value === "+91") setDigits((d) => d.slice(0, 10));
          }}
          className={clsx(inputCls.replace("w-full", "w-32"), "shrink-0 pr-8")}
        >
          {COUNTRY_CODES.map(([c, country]) => <option key={c} value={c}>{c} {country}</option>)}
        </select>
        <input
          id={id}
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          value={digits}
          maxLength={max}
          onChange={(e) => setDigits(e.target.value.replace(/\D/g, "").slice(0, max))}
          aria-invalid={!!error || incomplete}
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
          aria-required={required}
          className={clsx(inputCls, "min-w-0 flex-1")}
        />
      </div>
    </FieldShell>
  );
}

export function FieldShell({ label, id, hint, required, className, children, error }: Omit<FieldBase, "name"> & { id: string; children: ReactNode; error?: string }) {
  return (
    <div className={clsx("min-w-0", className)}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-ink">
        {label}
        {required && <span className="text-danger" aria-hidden> *</span>}
      </label>
      {children}
      {hint && !error && <p id={`${id}-hint`} className="mt-1 text-xs text-muted">{hint}</p>}
      {error && <p id={`${id}-error`} className="app-rise mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}

/** Password input with a show/hide (eye) toggle. Pass the same props as a plain input. */
export function PasswordInput({ className, ...props }: Omit<ComponentProps<"input">, "type">) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input {...props} type={show ? "text" : "password"} className={clsx(className ?? inputCls, "pr-11")} />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? "Hide password" : "Show password"}
        aria-pressed={show}
        title={show ? "Hide password" : "Show password"}
        className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-lg text-muted transition-colors hover:text-ink focus-visible:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-marigold-soft active:scale-90"
      >
        {show ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      </button>
    </div>
  );
}

export function TextField({ label, name, hint, required, className, type, voice, ...props }: FieldBase & Omit<ComponentProps<"input">, "name"> & { /** A mic inside the field for voice typing. */ voice?: boolean }) {
  const error = useFieldError(name);
  const id = `${name}-${useId()}`;
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const inputProps = { id, name, "aria-invalid": !!error, "aria-describedby": describedBy, "aria-required": required, className: inputCls, ...props };
  return (
    <FieldShell {...{ label, id, hint, required, className, error }}>
      {type === "password" ? <PasswordInput {...inputProps} />
        : voice ? <VoiceTypingField label={label}>{(cls) => <input type={type} {...inputProps} className={clsx(inputCls, cls)} />}</VoiceTypingField>
        : <input type={type} {...inputProps} />}
    </FieldShell>
  );
}

export function TextArea({ label, name, hint, required, className, rows = 3, voice, ...props }: FieldBase & Omit<ComponentProps<"textarea">, "name"> & { /** A mic inside the field for voice typing. */ voice?: boolean }) {
  const error = useFieldError(name);
  const id = `${name}-${useId()}`;
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  const area = (cls?: string) => <textarea id={id} name={name} rows={rows} aria-invalid={!!error} aria-describedby={describedBy} aria-required={required} className={clsx(inputCls, cls)} {...props} />;
  return (
    <FieldShell {...{ label, id, hint, required, className, error }}>
      {voice ? <VoiceTypingField label={label} multiline>{area}</VoiceTypingField> : area()}
    </FieldShell>
  );
}

export function SelectField({
  label,
  name,
  hint,
  required,
  className,
  options,
  placeholder = "Select…",
  ...props
}: FieldBase & Omit<ComponentProps<"select">, "name"> & { options: { value: string; label: string }[]; placeholder?: string | null }) {
  const error = useFieldError(name);
  const id = `${name}-${useId()}`;
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <FieldShell {...{ label, id, hint, required, className, error }}>
      <select id={id} name={name} aria-invalid={!!error} aria-describedby={describedBy} aria-required={required} className={inputCls} {...props}>
        {placeholder !== null && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export function Checkbox({ label, name, defaultChecked, value }: { label: string; name: string; defaultChecked?: boolean; value?: string }) {
  return (
    <label className="flex items-start gap-2 text-sm text-ink">
      <input type="checkbox" name={name} value={value} defaultChecked={defaultChecked} className="mt-0.5 size-4 accent-ink" />
      <span>{label}</span>
    </label>
  );
}

export function FormError({ name }: { name: string }) {
  const error = useFieldError(name);
  return error ? <p className="text-xs text-danger">{error}</p> : null;
}
