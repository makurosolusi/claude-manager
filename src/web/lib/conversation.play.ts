import { CONV } from "@/lib/conversation.vad.ts";
import { clipEnded, clipStarted } from "@/lib/subtitle.store.ts";
import { mouthTap } from "@/lib/companion.mouth.ts";

/**
 * Plays one decoded reply through the conversation's AudioContext. The context is resumed first (iOS can hold it after the mic opened or
 * a call came in), and a watchdog of the clip's length plus `CONV.PLAY_GRACE_MS` calls `done` if the browser never reports the end, so
 * the conversation never sticks on "Speaking…". `done` runs at most once; the returned function stops playback without calling it.
 * `id` (the clip's) drives the subtitle bar (subtitle.store.ts) on the context's clock.
 */
export function playClip(ctx: AudioContext, audio: AudioBuffer, done: () => void, id = ""): () => void {
  let over = false;
  let src: AudioBufferSourceNode | null = null;
  const finish = (report: boolean) => {
    if (over) return;
    over = true;
    clearTimeout(dog);
    clipEnded(id);
    if (src) { src.onended = null; src.stop(); }
    if (report) done();
  };
  const dog = setTimeout(() => finish(true), audio.duration * 1000 + CONV.PLAY_GRACE_MS);
  void ctx.resume()
    .catch((err: unknown) => console.warn(`conversation: the audio could not resume: ${(err as Error)?.message ?? String(err)}`))
    .then(() => {
      if (over) return;
      const s = ctx.createBufferSource();
      s.buffer = audio;
      s.connect(mouthTap(ctx)); // through the companion's mouth analyser to the speakers
      s.onended = () => finish(true);
      src = s;
      s.start();
      const t0 = ctx.currentTime;
      clipStarted(id, audio.duration, () => ctx.currentTime - t0);
    });
  return () => finish(false);
}
