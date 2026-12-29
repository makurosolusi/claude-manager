// In-memory clips for dashboard tabs, under a random id. A long report can wait there while the owner pauses the voice (T-2345), so they are
// kept for an hour and up to a size, not a number: a WAV clip is about 88 KB for each second of speech.

export const CLIP_TTL_MS = 60 * 60_000;
export const CLIP_MAX_BYTES = 150_000_000;

export interface ClipStore {
  /** Keeps `audio` and returns its random id; the oldest clips go when the store is full. */
  put(audio: Uint8Array): string;
  /** The clip, or null when the id is unknown or older than the time-to-live. */
  get(id: string): Uint8Array | null;
}

export function createClips(now: () => number, ttlMs = CLIP_TTL_MS, maxBytes = CLIP_MAX_BYTES): ClipStore {
  const clips = new Map<string, { at: number; audio: Uint8Array }>(); // insertion order = age
  let bytes = 0;
  const remove = (id: string) => {
    bytes -= clips.get(id)?.audio.byteLength ?? 0;
    clips.delete(id);
  };
  const prune = () => {
    for (const [id, c] of clips) if (now() - c.at >= ttlMs) remove(id);
  };
  return {
    put(audio) {
      prune();
      while (clips.size > 0 && bytes + audio.byteLength > maxBytes) remove(clips.keys().next().value!);
      const id = crypto.randomUUID();
      clips.set(id, { at: now(), audio });
      bytes += audio.byteLength;
      return id;
    },
    get(id) {
      prune();
      return clips.get(id)?.audio ?? null;
    },
  };
}
