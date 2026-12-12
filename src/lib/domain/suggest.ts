// Suggestions of the search boxes: what can be asked for, and one suggestion.

export const SUGGEST_KINDS = ["clients", "staff", "tasks", "resumes", "assets"] as const;
export type SuggestKind = (typeof SUGGEST_KINDS)[number];
export const isSuggestKind = (s: string): s is SuggestKind => (SUGGEST_KINDS as readonly string[]).includes(s);

export type Suggestion = {
  label: string;
  /** Shown at the right and searched too: a code, a designation. */
  sub?: string | null;
  /** Put in the box when chosen (default: the label). */
  value?: string;
  id?: string;
  kind?: SuggestKind;
  href?: string;
};
