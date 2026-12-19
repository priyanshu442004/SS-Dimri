"use client";

import type { ComponentProps } from "react";

/** A filter select that applies itself on change (no "Apply" click needed). */
export function AutoSubmitSelect(props: ComponentProps<"select">) {
  return <select {...props} onChange={(e) => { props.onChange?.(e); e.currentTarget.form?.requestSubmit(); }} />;
}
