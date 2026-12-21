"use client";

import { createContext, useContext, type ReactNode } from "react";

// View-only logins (client, 21 Dec 2026): the server refuses every change (actionContext in
// src/lib/session.ts). This context only tidies the screen: forms are shown greyed out without
// their save button, and one-click buttons (approve, delete, mark …) are not shown.
const ViewOnlyContext = createContext(false);

export const useViewOnly = () => useContext(ViewOnlyContext);

export function ViewOnlyProvider({ value, children }: { value: boolean; children: ReactNode }) {
  return <ViewOnlyContext.Provider value={value}>{children}</ViewOnlyContext.Provider>;
}
