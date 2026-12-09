// Shapes the widgets of the Daily Performance Report hand to the page (plain JSON, client-safe).

export type Status = "GOOD" | "WATCH" | "BAD" | "TREND";

/** The rows behind a KPI or a chart, opened by clicking it. */
export type Detail = { title: string; note?: string; columns: string[]; rows: (string | number)[][] };

export type Kpi = {
  key: string;
  label: string;
  /** Big figure, e.g. "68%", "2.6 hrs", "₹1,500", "—". */
  value: string;
  /** Small text after the figure, e.g. "of 9 hrs available". */
  sub: string;
  status: Status;
  /** Change against the comparison period; null = no comparison possible. */
  delta: { text: string; dir: "up" | "down" | "flat"; good: boolean | null; prev: string } | null;
  detail?: Detail;
};

export type Series = { name: string; color: string; values: number[]; light?: boolean };

export type Chart =
  | { type: "columns"; categories: string[]; series: Series[]; ticks?: number[]; labels?: number; refLines?: { value: number; label: string }[]; unit?: string; max?: number }
  | { type: "stackedColumns"; categories: string[]; stacks: Series[]; ticks?: number[] }
  | { type: "hbars"; categories: string[]; values: number[]; ticks?: number[]; color: string; unit?: string }
  | { type: "stackedHbars"; categories: string[]; stacks: Series[]; ticks?: number[] }
  | { type: "donut"; slices: { label: string; value: number; color: string; deltaPts: number | null }[]; center: string; centerSub: string; percentCenter?: boolean }
  | { type: "funnel"; stages: { label: string; value: number; prev: number }[]; color: string }
  | { type: "gauge"; value: number | null; limits: [number, number] }
  | { type: "line"; points: { label: string; value: number | null }[]; color: string; unit?: string; max?: number }
  | { type: "heat"; rows: string[]; cols: string[]; values: (number | null)[][]; unit?: string; mode: "scale" | "missing" }
  | { type: "table"; columns: string[]; rows: { cells: (string | number)[]; tones: (Status | null)[] }[] }
  | { type: "empty"; text: string };

export type ChartWidget = {
  title: string;
  /** Legend shown at the top right: "Today / Yesterday" or "vs Yesterday 71%". */
  legend: { cur: string; prev: string; color: string } | { text: string } | null;
  chart: Chart;
  detail?: Detail;
};

export const STATUS_COLORS: Record<Status, { fg: string; bg: string }> = {
  GOOD: { fg: "#1e7b4f", bg: "#dff3e7" },
  WATCH: { fg: "#a45f00", bg: "#fdf0d4" },
  BAD: { fg: "#b42318", bg: "#fde4e1" },
  TREND: { fg: "#4b5563", bg: "#eceef1" },
};

/** One colour per dimension, as in the client's wireframe. */
export const DIM_COLORS = {
  "1": { main: "#2c4f8f", light: "#c9d4e8", band: "#e8edf6", bar: "#2c4f8f" },
  "2": { main: "#0f7f74", light: "#b9e0d9", band: "#e1f1ee", bar: "#0f7f74" },
  "3": { main: "#d9740f", light: "#f6d2ac", band: "#fbe9d8", bar: "#d9740f" },
  "4": { main: "#6b4a9b", light: "#d5c8e8", band: "#ece6f4", bar: "#6b4a9b" },
} as const;
