import { getSpeech, onSpeechChange, type SpeechView } from "@/lib/speech.client.ts";

// Waits for voice to become usable, so a companion the owner never chose about can open by itself (companion.layer.tsx).
// "Usable": GET /api/speech says a provider with a saved, not refused key listens and one speaks. A read that fails is unknown.

/** How long the greeting stays in the balloon of a companion that just opened by itself (ms). */
export const GREET_MS = 8000;

type Load = () => Promise<Pick<SpeechView, "listenReady" | "speakReady">>;

/** Calls `onReady` once, when voice is usable; `late`: it was read as not usable first, so it turned true in this tab. Reads again
 * when this tab changes the speech providers and when the window gets focus (a key saved elsewhere). Returns the stop function. */
export function watchVoiceReady(onReady: (late: boolean) => void, load: Load = getSpeech): () => void {
  let live = true;
  let missing = false;
  let asked = 0;
  const check = async () => {
    const mine = ++asked;
    try {
      const v = await load();
      if (!live || mine !== asked) return;
      if (!v.listenReady || !v.speakReady) { missing = true; return; }
      stop();
      onReady(missing);
    } catch (err) {
      console.warn(`companion: voice readiness could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const again = () => { void check(); };
  const off = onSpeechChange(again);
  window.addEventListener("focus", again);
  const stop = () => { live = false; off(); window.removeEventListener("focus", again); };
  again();
  return stop;
}
