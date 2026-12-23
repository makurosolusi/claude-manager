import { useCallback, useEffect, useRef, useState } from "react";
import type { RecActive } from "../../notes/notes.rec.types.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { lockHeld, rememberedNote } from "./rec.browser.ts";
import { activeRecording } from "./rec.client.ts";
import { REC_SAY, type RecView } from "./rec.recorder.ts";
import { FilesError, whyFailed } from "./workspace.files.ts";

// The recording the host knows of while this tab records nothing: whose it is, and what can be done with it.

/** How often the host is asked about a recording that is not this tab's: rarely when there is none. */
const POLL_IDLE_MS = 20_000;
const POLL_ACTIVE_MS = 5000;
/** A recording that got audio this recently is still running somewhere. */
const ALIVE_MS = 20_000;

/** `mine`: this tab records it. `elsewhere`: another tab or device does. `left`: its page was closed. `paused`: nobody has the microphone. */
export type RecKind = "mine" | "elsewhere" | "left" | "paused";

/** What a recording of the host means for a tab that does not record it; null when that can't be said yet. */
export function kindOf(a: Pick<RecActive, "note" | "state">, s: { lockHeld: boolean; mineNote: string | null; seenBefore: boolean; movedAgoMs: number | null }): RecKind | null {
  if (s.lockHeld) return "elsewhere";
  if (a.state === "paused") return "paused";
  if (s.mineNote === a.note) return "left"; // this tab recorded it, and was loaded again
  if (s.movedAgoMs !== null && s.movedAgoMs < ALIVE_MS) return "elsewhere";
  return s.seenBefore ? "left" : null;
}

/** What to warn about while this tab records: no sound comes first, because that audio is gone for good; audio that can't be sent yet waits. `quiet`: some seconds without any sound. */
export const warningOf = (v: Pick<RecView, "problem" | "muted" | "stalled">, quiet = false): string | null =>
  (v.muted ? REC_SAY.muted : v.stalled ? REC_SAY.stalled : quiet ? REC_SAY.muted : v.problem);

export interface Hosted { active: RecActive; kind: RecKind }
/** The recording the host knows of while this tab records nothing (`off`: it does). */
export function useHosted(off: boolean): { hosted: Hosted | null; refresh: () => void } {
  const [hosted, setHosted] = useState<Hosted | null>(null);
  const [tick, setTick] = useState(0);
  const prev = useRef<{ active: RecActive; movedAt: number | null } | null>(null);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    if (off || denied) { setHosted(null); return; }
    let live = true;
    const load = async () => {
      let active: RecActive | null;
      try {
        ({ active } = await activeRecording());
      } catch (err) {
        if (err instanceof FilesError && (err.status === 403 || err.status === 404)) { if (live) setDenied(true); return; } // this dashboard has no recordings for this browser
        throw err;
      }
      const held = active !== null && (await lockHeld());
      if (!live) return;
      if (!active) { prev.current = null; setHosted(null); return; }
      const old = prev.current?.active.note === active.note ? prev.current : null;
      const movedAt = old && old.active.lastAt !== active.lastAt && active.state === "recording" ? Date.now() : old?.movedAt ?? null;
      prev.current = { active, movedAt };
      const kind = kindOf(active, { lockHeld: held, mineNote: rememberedNote(), seenBefore: old !== null, movedAgoMs: movedAt === null ? null : Date.now() - movedAt });
      setHosted(kind && { active, kind });
    };
    load().catch((err: unknown) => console.warn(`recording: the host was not asked: ${whyFailed(err)}`));
    const stop = startVisiblePoll(load, () => (prev.current ? POLL_ACTIVE_MS : POLL_IDLE_MS));
    return () => { live = false; stop(); };
  }, [off, denied, tick]);
  return { hosted, refresh: useCallback(() => setTick((t) => t + 1), []) };
}
