import { useState, useSyncExternalStore } from "react";

/** localStorage key for the sidebar preference. */
export const SIDEBAR_KEY = "cm-sidebar";
export type SidebarPref = "expanded" | "collapsed";

/** Viewport where the sidebar may expand; below it the 56px rail is the only size. */
const WIDE = "(min-width: 1280px)";

/** Stored preference; "expanded" when unset, invalid, or storage is unavailable. */
export function readSidebar(): SidebarPref {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === "collapsed" ? "collapsed" : "expanded";
  } catch {
    // Storage blocked (private mode, sandboxed iframe): fall back to the default.
    return "expanded";
  }
}

/** Persists the preference when storage allows. */
export function writeSidebar(pref: SidebarPref): void {
  try {
    localStorage.setItem(SIDEBAR_KEY, pref);
  } catch {
    // Storage blocked: the choice still applies for this page view, it just won't survive a reload.
  }
}

const subscribeWide = (fn: () => void) => {
  const mq = matchMedia(WIDE);
  mq.addEventListener("change", fn);
  return () => mq.removeEventListener("change", fn);
};

/** Sidebar state: `rail` is the effective 56px mode (collapsed, or too narrow to expand); `canToggle` is false below 1280px. */
export function useSidebar() {
  const [pref, setPref] = useState(readSidebar);
  const wide = useSyncExternalStore(subscribeWide, () => matchMedia(WIDE).matches, () => true);
  const toggle = () => {
    const next = pref === "collapsed" ? "expanded" : "collapsed";
    writeSidebar(next);
    setPref(next);
  };
  return { rail: !wide || pref === "collapsed", collapsed: pref === "collapsed", canToggle: wide, toggle };
}
