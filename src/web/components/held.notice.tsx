import { useEffect, type ReactNode } from "react";
import { heldLabel, HeldWords, useHeldAway, useKeepHeld } from "@/components/held.row.tsx";
import { raiseRegion, Toast, TOASTER_ID } from "@/components/toaster.tsx";
import { setHeld, type HeldRow } from "@/lib/held.client.ts";

// Words that were heard and not sent (T-2469), where neither a chat on screen nor the companion's balloon can show them: as an
// ordinary notice, or in the popped-out companion. companion.layer.tsx draws one of the places, never two.

const drop = () => setHeld(null);

/** Keeps the toast region over a dialog or a full-screen view that opens after the notice. */
function useStayOnTop(): void {
  useEffect(() => {
    const raise = () => { const el = document.getElementById(TOASTER_ID); if (el) raiseRegion(el); };
    const watch = new MutationObserver((all) => { if (all.some((m) => m.target.nodeName === "DIALOG" && (m.target as HTMLDialogElement).open)) raise(); });
    watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
    document.addEventListener("fullscreenchange", raise);
    return () => { watch.disconnect(); document.removeEventListener("fullscreenchange", raise); };
  }, []);
}

/** The notice itself. Its cross drops the words; the row's own clock ends it, so the toast has none. */
function Notice({ row }: { row: HeldRow }) {
  const keep = useKeepHeld();
  useStayOnTop();
  return ( // the toast lands in the shared region, but its events still come up here, the cross included
    <div className="contents" {...keep}>
      <Toast tone="info" autoDismissMs={0} onClose={drop}>
        <div role="group" aria-label={heldLabel()} className="flex flex-col gap-1"><HeldWords row={row} /></div>
      </Toast>
    </div>
  );
}

/** For the companion minimized, off, or away behind a full-screen picture. */
export function HeldNotice() {
  const away = useHeldAway();
  return away && !away.leaving ? <Notice row={away.row} /> : null;
}

function PoppedOut({ row }: { row: HeldRow }) {
  const keep = useKeepHeld();
  return (
    <div {...keep} role="group" aria-label={heldLabel()} className="flex w-full max-w-64 flex-col gap-1 rounded-2xl border border-border bg-card px-3 py-2 text-sm text-foreground shadow-lg">
      <HeldWords row={row} cross />
    </div>
  );
}

/** In the popped-out companion: the words, else what it says otherwise (`children`). */
export function HeldPopOut({ children }: { children: ReactNode }) {
  const away = useHeldAway(true);
  return away && !away.leaving ? <PoppedOut row={away.row} /> : children;
}
