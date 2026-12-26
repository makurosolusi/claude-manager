import { useEffect, useState } from "react";
import { dismissedMark } from "@/lib/dismissed.ts";

const mark = dismissedMark("browser", "cm.activity.seen");
/** How long the page stays in view before this visit counts as a look. */
const LOOKED_MS = 30_000;

/**
 * When he last looked at Activity before this visit (null: never). The value holds for the whole visit, so nothing changes while he
 * reads; the stored moment moves once the page was in view for a while, and when he leaves it.
 */
export function useLastLooked(): string | null {
  const [since] = useState(() => mark.get());
  useEffect(() => {
    const look = () => { mark.set(new Date().toISOString()); };
    const timer = setTimeout(() => { if (document.visibilityState === "visible") look(); }, LOOKED_MS);
    window.addEventListener("pagehide", look);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", look);
      look();
    };
  }, []);
  return since;
}
