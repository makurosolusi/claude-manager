// In-memory mp3 clips for dashboard tabs: kept a few minutes under a random id, at most a few at a time.

export const CLIP_TTL_MS = 10 * 60_000;
export const CLIP_MAX = 32; // a streamed reply makes one clip per sentence chunk

export interface ClipStore {
  /** Keeps `audio` and returns its random id; the oldest clip goes when the store is full. */
  put(audio: Uint8Array): string;
  /** The clip, or null when the id is unknown or older than the time-to-live. */
  get(id: string): Uint8Array | null;
}

export function createClips(now: () => number, ttlMs = CLIP_TTL_MS, max = CLIP_MAX): ClipStore {
  const clips = new Map<string, { at: number; audio: Uint8Array }>(); // insertion order = age
  const prune = () => {
    for (const [id, c] of clips) if (now() - c.at >= ttlMs) clips.delete(id);
  };
  return {
    put(audio) {
      prune();
      while (clips.size >= max) clips.delete(clips.keys().next().value!);
      const id = crypto.randomUUID();
      clips.set(id, { at: now(), audio });
      return id;
    },
    get(id) {
      prune();
      return clips.get(id)?.audio ?? null;
    },
  };
}
