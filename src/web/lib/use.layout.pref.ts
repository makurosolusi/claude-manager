import { useState } from "react";

export type Layout = "grid" | "list";
const keyOf = (id: string) => `cm-layout:${id}`;

/** Saved layout of view `id`; Grid when unset, unreadable or junk (storage can be blocked). */
export function loadLayout(id: string): Layout {
  try {
    return localStorage.getItem(keyOf(id)) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

/** Saves the layout of view `id`; a blocked storage only costs the preference, so it is reported and otherwise ignored. */
export function saveLayout(id: string, layout: Layout): void {
  try {
    localStorage.setItem(keyOf(id), layout);
  } catch (e) {
    console.warn(`layout pref: could not save ${keyOf(id)}`, e);
  }
}

/** Grid/List choice of view `id`, persisted per browser. */
export function useLayoutPref(id: string): [Layout, (l: Layout) => void] {
  const [layout, setLayout] = useState<Layout>(() => loadLayout(id));
  return [layout, (l) => { setLayout(l); saveLayout(id, l); }];
}
