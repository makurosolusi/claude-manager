// The words of the "ears" (docs/plans/voice-at-the-viewer-t2806.md): a computer that plays the answers of the Mac whose screen it watches.
// Shared by the link, the host and the dashboard server: no node imports here.

export type EarsNo = "recording" | "talking" | "player" | "screen";

/** One frame on the line between two Macs. `ask`, `clip`, `play` and `stop` go to the ears, the others come from them. */
export type EarsFrame =
  | { ask: true }
  /** The addresses whose screen this computer watches now. */
  | { screens: string[] }
  /** Part `part` (from 0) of `of` of the sound of `clip`, in base64. */
  | { clip: string; part: number; of: number; data: string }
  | { play: string }
  /** Silence, and every clip sent so far is forgotten. */
  | { stop: true }
  | { started: string }
  | { ended: string }
  /** It can't play now; with `id` the clip it refuses. */
  | { no: EarsNo; id?: string };

/** What the host tells its dashboard: who the ears are now (null = nobody), and how far they are with a clip. */
export type EarsEvent = { name: string | null } | { id: string; state: "started" | "ended" | "no" };

/** The longest base64 part: with its frame it fits one line (1 MiB) on every road between the hosts. */
export const EARS_PART_CHARS = 600_000;

export type SoundType = "wav" | "mp3" | "m4a";
/** What a player takes, by its first bytes; null = not a sound we send. */
export function soundType(b: Uint8Array): SoundType | null {
  const has = (at: number, tag: string) => [...tag].every((c, i) => b[at + i] === c.charCodeAt(0));
  if (has(0, "RIFF") && has(8, "WAVE")) return "wav";
  if (has(4, "ftyp")) return "m4a";
  return has(0, "ID3") || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) ? "mp3" : null;
}

/** Ears frames keep their order; only a `stop` goes ahead of the sound it makes useless. */
export function queueEars(queue: EarsFrame[], frame: EarsFrame): void {
  if ("stop" in frame) queue.splice(0, queue.length, ...queue.filter((f) => !("clip" in f) && !("play" in f)));
  queue.push(frame);
}
