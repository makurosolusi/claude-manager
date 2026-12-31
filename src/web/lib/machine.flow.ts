import { useEffect, useState } from "react";
import type { CleanupId, CleanupPreview } from "../../server/machine.types.ts";
import { ApiWriteError } from "./api.write.ts";
import { machineError, previewCleanup, runCleanup } from "./machine.ts";
import { cleanupSummary } from "./machine.text.ts";
import { MACHINE_SAY } from "./machine.words.ts";

/** What a finished write tells the page: plain text is a success; an object picks the tone. */
export type Done = string | { tone: "success" | "danger"; text: string };
const HTTP_GONE = 410;

/** Runs a previewed plan; a 410 (the plan expired) calls `reopen` so the dialog previews again, and says so. Other errors propagate. */
export async function runPlan(planId: string, reopen: () => void, run: typeof runCleanup = runCleanup): Promise<Done> {
  try {
    return cleanupSummary(await run(planId));
  } catch (e) {
    if (!(e instanceof ApiWriteError) || e.status !== HTTP_GONE) throw e;
    reopen();
    return { tone: "danger", text: MACHINE_SAY().expired };
  }
}

/**
 * The cleanup dialog's state: which item, "older than", and its preview (re-fetched whenever either changes).
 * `confirm` runs the previewed plan; an expired plan (410) reopens the dialog, which previews again once with fresh numbers.
 */
export function useCleanupFlow(act: (fn: () => Promise<Done>) => Promise<void>, fail: (text: string) => void) {
  const [item, setItem] = useState<CleanupId | null>(null);
  const [older, setOlder] = useState("r");
  const [preview, setPreview] = useState<CleanupPreview | null>(null);

  useEffect(() => {
    if (!item) return;
    let live = true;
    setPreview(null);
    previewCleanup(item, older).then((p) => live && setPreview(p), (e: unknown) => { if (live) { setItem(null); fail(machineError(e)); } });
    return () => { live = false; };
  }, [item, older]);

  const confirm = () => {
    const p = preview;
    setItem(null);
    if (!p) return;
    void act(() => runPlan(p.planId, () => setItem(p.item))); // reopening re-runs the preview effect
  };
  return { item, older, preview, setOlder, open: (i: CleanupId) => { setOlder("r"); setItem(i); }, close: () => setItem(null), confirm };
}
