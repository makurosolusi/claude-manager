import { useState } from "react";
import { DEFAULT_EXPANSION, toggleExpansion, type Expansion } from "@/lib/projects.tree.ts";

const STORE_KEY = "cm.projects.tree.expansion.v1";

function load(): Expansion {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? "null") as Expansion | null;
    return v && (v.base === "default" || v.base === "all" || v.base === "none") && Array.isArray(v.flips) ? v : DEFAULT_EXPANSION;
  } catch (err) {
    console.warn("projects tree: could not read the saved expansion, using the default", err);
    return DEFAULT_EXPANSION;
  }
}

function save(e: Expansion): void {
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(e));
  } catch (err) {
    console.warn("projects tree: could not save the expansion (storage blocked)", err);
  }
}

/** Tree expansion for this browser session. It lives outside the data, so a live refresh never collapses a node. */
export function useExpansion() {
  const [e, setE] = useState<Expansion>(load);
  const set = (next: Expansion) => { setE(next); save(next); };
  return {
    expansion: e,
    toggle: (id: string) => set(toggleExpansion(e, id)),
    expandAll: () => set({ base: "all", flips: [] }),
    collapseAll: () => set({ base: "none", flips: [] }),
  };
}
