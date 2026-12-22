import type { RecCut, RecSegment } from "../../notes/notes.rec.types.ts";
import { CONV } from "./conversation.vad.ts";

// Where a recording is cut into segments, and how the segments read back as one recording (docs/plans/record-to-note.md).

export const REC_CUT = {
  /** The recorder hands over audio this often; that event is the clock, because timers of a hidden tab drop to once a minute. */
  SLICE_MS: 1000,
  /** Slices in one uploaded part. */
  PART_SLICES: 3,
  /** From this length on, a segment ends at the first second without speech. */
  SOFT_MS: 30_000,
  /** At this length it ends in any case; the next one starts OVERLAP_MS earlier, so no word is cut in half. */
  HARD_MS: 60_000,
  OVERLAP_MS: 1000,
  /** No audio for longer than this: the computer slept. */
  GAP_MS: 10_000,
} as const;

/** What to do after a slice: go on (null), cut the segment, or close it because the computer slept (`gap`).
 *  `prob`: the highest speech probability of the last second, null when it is not known (then only the length counts). */
export function cutAfter(a: { ms: number; gapMs: number; prob: number | null }): Exclude<RecCut, "end"> | "gap" | null {
  if (a.gapMs > REC_CUT.GAP_MS) return "gap";
  if (a.ms >= REC_CUT.HARD_MS - REC_CUT.OVERLAP_MS) return "hard";
  return a.ms >= REC_CUT.SOFT_MS && a.prob !== null && a.prob < CONV.PROB_OFF ? "pause" : null;
}

/** A segment on the time line of the whole recording. */
export interface RecTrack {
  seg: RecSegment;
  /** Where it starts, in ms from the start of the recording (pauses not counted). */
  start: number;
  /** Its beginning that the segment before already has (after a forced cut), and what is left of it. */
  skip: number;
  ms: number;
}

/** The segments as one time line. */
export function tracksOf(segs: readonly RecSegment[]): RecTrack[] {
  let start = 0;
  return segs.map((seg, i) => {
    const prev = segs[i - 1];
    const skip = prev?.cut === "hard" ? Math.min(Math.max(0, prev.at + prev.ms - seg.at), 2 * REC_CUT.OVERLAP_MS, seg.ms) : 0;
    const track: RecTrack = { seg, start, skip, ms: seg.ms - skip };
    start += track.ms;
    return track;
  });
}

/** Recorded time as m:ss, from an hour on h:mm:ss. */
export function fmtRecTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}
