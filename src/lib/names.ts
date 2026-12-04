// Names are saved in one form (client, 4 Dec 2026): however they are typed — ALL CAPS or all small —
// every word is small with its first letter capital: "RAHUL KUMAR" / "rahul kumar" → "Rahul Kumar".
// Applied to every person and client name the ERP stores (see NAME_FIELDS), on every create and update
// (lib/db.ts), and to the names already saved (scripts/format-names.ts).

/** Legal-entity short forms that stay in capitals inside a name ("Sharma HUF", "Dimri & Co LLP"). */
const KEEP_CAPS = new Set(["llp", "huf", "opc"]);

/** "rAHUL o'brien-SINGH" → "Rahul O'Brien-Singh". Also capitalises after . ( / & and -; spaces are tidied. */
export function properName(value: string): string {
  const s = value.replace(/\s+/g, " ").trim();
  if (!s) return s;
  return s
    .toLowerCase()
    .replace(/(^|[\s\-'’.(/&])(\p{Ll})/gu, (_, p: string, c: string) => p + c.toUpperCase())
    .replace(/\p{L}+/gu, (w) => (KEEP_CAPS.has(w.toLowerCase()) ? w.toUpperCase() : w));
}

/** Model → the fields holding a person's or a client's name. Organization (the firm's own name) is left as typed. */
export const NAME_FIELDS: Record<string, readonly string[]> = {
  Employee: ["firstName", "lastName", "fatherName", "motherName", "emergencyContactName"],
  EmployeeReference: ["name"],
  EmployeeBankAccount: ["accountHolderName"],
  User: ["name"],
  Client: ["tradeName", "legalName"],
  ClientContact: ["name"],
  ClientService: ["pocName"],
  Service: ["pocName"],
  ConstitutionMember: ["fullName"],
  ResumeSubmission: ["candidateName", "referrerName"],
  DailyWorker: ["name"],
  Organization: ["contactPersonName"],
  // Copies of a client's name kept on work records (reports group by them, so they follow the same form).
  TimesheetEntry: ["clientNameText"],
  DailyPlanItem: ["clientName"],
  TrackerLine: ["clientName"],
};

/** (model, relation field) → related model, for nested writes such as client.create({ data: { contacts: { create } } }). */
export type RelationMap = (model: string, field: string) => string | undefined;

const fmt = (v: unknown): unknown => {
  if (typeof v === "string") return properName(v);
  if (v && typeof v === "object" && "set" in v && typeof (v as { set: unknown }).set === "string") return { ...v, set: properName((v as { set: string }).set) };
  return v;
};

const NESTED_DATA_KEYS = ["create", "update", "upsert", "createMany", "updateMany", "connectOrCreate"] as const;

/** Returns `data` with the model's name fields formatted, following nested writes. Never mutates the input. */
export function formatNames(model: string, data: unknown, rel: RelationMap, depth = 0): unknown {
  if (depth > 6 || !data || typeof data !== "object") return data;
  if (Array.isArray(data)) return data.map((d) => formatNames(model, d, rel, depth));
  const fields = NAME_FIELDS[model] ?? [];
  const out: Record<string, unknown> = { ...(data as Record<string, unknown>) };
  for (const [k, v] of Object.entries(out)) {
    if (fields.includes(k)) {
      out[k] = fmt(v);
      continue;
    }
    const child = v && typeof v === "object" && !(v instanceof Date) ? rel(model, k) : undefined;
    if (child) out[k] = formatNested(child, v, rel, depth + 1);
  }
  return out;
}

/** The value of a relation field inside `data`: { create, update, upsert, createMany, connectOrCreate, … }. */
function formatNested(model: string, v: unknown, rel: RelationMap, depth: number): unknown {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const o: Record<string, unknown> = { ...(v as Record<string, unknown>) };
  for (const key of NESTED_DATA_KEYS) {
    if (!(key in o)) continue;
    const x = o[key];
    const each = (item: unknown): unknown => {
      if (!item || typeof item !== "object") return item;
      const it = item as Record<string, unknown>;
      if (key === "create") return formatNames(model, it, rel, depth);
      if (key === "createMany") return { ...it, data: formatNames(model, it.data, rel, depth) };
      if (key === "connectOrCreate") return { ...it, create: formatNames(model, it.create, rel, depth) };
      if (key === "upsert") return { ...it, create: formatNames(model, it.create, rel, depth), update: formatNames(model, it.update, rel, depth) };
      // update / updateMany: either the data itself (to-one) or { where, data } (to-many)
      return "data" in it ? { ...it, data: formatNames(model, it.data, rel, depth) } : formatNames(model, it, rel, depth);
    };
    o[key] = Array.isArray(x) ? x.map(each) : each(x);
  }
  return o;
}

/** Formats the arguments of a create / update / upsert / createMany / updateMany call on `model`. */
export function formatNameArgs(model: string, operation: string, args: Record<string, unknown>, rel: RelationMap): Record<string, unknown> {
  switch (operation) {
    case "create": case "update": case "updateMany": case "createMany": case "createManyAndReturn": case "updateManyAndReturn":
      return "data" in args ? { ...args, data: formatNames(model, args.data, rel) } : args;
    case "upsert":
      return { ...args, create: formatNames(model, args.create, rel), update: formatNames(model, args.update, rel) };
    default:
      return args;
  }
}
