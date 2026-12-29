import { getSpeech, onSpeechChange, type SpeechView } from "@/lib/speech.client.ts";
import type { SpeechRole } from "../../speech/speech.types.ts";

// Waits for voice to become usable, so a companion the owner never chose about can open by itself (companion.layer.tsx).
// "Usable": GET /api/speech says listening and speaking are ready, and for each a provider that is on has a saved, not refused
// key; this computer counts only once its files are here. A read that fails is unknown.

/** How long the greeting stays in the balloon of a companion that just opened by itself (ms). */
export const GREET_MS = 8000;

type View = Pick<SpeechView, "listenReady" | "speakReady"> & Partial<Pick<SpeechView, "providers">>;
type Load = () => Promise<View>;

/** Someone can do `role` right now. An older dashboard names no providers: its two flags decide alone. */
const canNow = (v: View, role: SpeechRole): boolean =>
  v.providers?.some((p) => p[role] !== null && p.keySaved && p.status !== "refused" && (p.id !== "local" || p.files?.[role].state === "ready")) ?? true;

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
      if (!v.listenReady || !v.speakReady || !canNow(v, "listen") || !canNow(v, "speak")) { missing = true; return; }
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
