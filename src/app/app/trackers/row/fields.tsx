import { SelectField, TextArea, TextField } from "@/components/form";
import type { Field, Values } from "@/lib/domain/tracker-registers";

/** The fields of a tracker line, in their groups; posted as "v.<key>". */
export function RegisterFields({ fields, values, used = {} }: { fields: Field[]; values: Values; used?: Record<string, string[]> }) {
  const groups = [...new Set(fields.map((f) => f.group))];
  return groups.map((g) => (
    <fieldset key={g} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <legend className="mb-2 text-sm font-semibold">{g}</legend>
      {fields.filter((f) => f.group === g).map((f) => {
        const p = { key: f.key, label: f.label, name: `v.${f.key}`, hint: f.hint, defaultValue: values[f.key] === null || values[f.key] === undefined ? "" : String(values[f.key]) };
        const { key, ...x } = p;
        if (f.type === "select") return <SelectField key={key} {...x} options={f.options ?? []} />;
        if (f.type === "yesno") return <SelectField key={key} {...x} options={[{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }]} placeholder="—" />;
        if (f.type === "longtext") return <TextArea key={key} {...x} rows={2} className="sm:col-span-2 lg:col-span-3" />;
        if (f.type === "date") return <TextField key={key} {...x} type="date" />;
        if (f.type === "money" || f.type === "number") return <TextField key={key} {...x} type="number" min={0} step={f.type === "money" ? "0.01" : "1"} inputMode="decimal" />;
        return <span key={key}><TextField {...x} list={used[f.key]?.length ? `used-${f.key}` : undefined} />{used[f.key]?.length ? <datalist id={`used-${f.key}`}>{used[f.key].map((v) => <option key={v} value={v} />)}</datalist> : null}</span>;
      })}
    </fieldset>
  ));
}
