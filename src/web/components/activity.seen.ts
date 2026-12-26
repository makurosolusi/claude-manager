import { useEffect, useState } from "react";
import { dismissedMark } from "@/lib/dismissed.ts";

const mark = dismissedMark("browser", "cm.activity.seen");
/** How long the page stays in view before this visit counts as a look. */
const LOOKED_MS = 30_000;

/**
 * When he last looked at Activity before this visit (null: never). The value holds for the whole visit, so nothing changes while he
 * reads; the stored moment moves once the page was in view for a while, and when he leaves it, never past the last moment it was
 * in view. `looking` is false on the tabs that do not show everything: they mark nothing.
 */
export function useLastLooked(looking: boolean): string | null {
  const [since] = useState(() => mark.get());
  useEffect(() => {
    if (!looking) return;
    const visible = () => document.visibilityState === "visible";
    let inView = visible() ? new Date().toISOString() : null;
    const look = () => {
      if (visible()) inView = new Date().toISOString();
      if (inView) mark.set(inView);
    };
    // Going to the background is the last moment in view; coming back starts a new one.
    const turned = () => { inView = new Date().toISOString(); };
    const timer = setTimeout(() => { if (visible()) look(); }, LOOKED_MS);
    document.addEventListener("visibilitychange", turned);
    window.addEventListener("pagehide", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", turned);
      window.removeEventListener("pagehide", look);
      look();
    };
  }, [looking]);
  return since;
}
