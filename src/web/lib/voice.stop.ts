import { interruptKey } from "@/lib/conversation.bargein.ts";
import { stopVoiceReply } from "@/lib/voice.client.ts";

// "Stop all speech now" for this tab (T-877). A tab can be speaking through more than one player: the conversation's AudioContext
// (conversation.play.ts), the app-wide clip player for spoken replies outside a conversation and the player of a clip the owner asked for
// (voice.browser.ts). Every interrupt (talking over a reply, Space or Esc, a tap on the companion or the subtitle bar) goes through
// `stopAllSpeech`: each player stops what it plays and drops what it holds, and the host is told to stop making the rest of the reply
// and to tell the owner's other tabs to stop too (POST /api/voice/stop, the host's `voice.stop`).

/** One player in this tab: `active` while it plays or holds a clip to play; `stop` ends that now, true when something was stopped. */
export interface SpeechPlayer { active(): boolean; stop(): boolean }

const players = new Set<SpeechPlayer>();
let tell: () => Promise<unknown> = stopVoiceReply;
let stops = 0;

/** Adds a player; the returned function takes it out. */
export function addSpeechPlayer(p: SpeechPlayer): () => void {
  players.add(p);
  return () => { players.delete(p); };
}

/** Something in this tab is speaking now. */
export const speechActive = (): boolean => [...players].some((p) => p.active());

/**
 * Stops every player in this tab at once; true when anything was speaking. `cut`: the caller already stopped its own reply (talking
 * over it), so the host is told even when nothing else played. `host: false`: the host asked for this stop; it is not told back.
 */
export function stopAllSpeech(o: { cut?: boolean; host?: boolean } = {}): boolean {
  let any = o.cut === true;
  for (const p of [...players]) {
    try {
      if (p.stop()) any = true;
    } catch (err) {
      console.warn(`voice: a player could not stop: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (!any) return false;
  stops++;
  if (o.host !== false) tell().catch((err: unknown) => console.warn(`voice: the host was not told to stop the reply: ${err instanceof Error ? err.message : String(err)}`));
  return true;
}

/** The companion's own controls (conversation.app.ts COMPANION_ATTR): Esc there is the companion's (close its menu, else stop speech). */
const COMPANION = "[data-companion]";

/** Space or Esc while something speaks (outside a text field) stops it; an earlier handler that took the key (preventDefault) wins. */
export function onSpeechKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || !speechActive() || !interruptKey(e, e.target)) return;
  if (e.key === "Escape" && (e.target as { closest?: (s: string) => unknown } | null)?.closest?.(COMPANION)) return;
  e.preventDefault();
  e.stopPropagation();
  stopAllSpeech();
}

/** Stops so far (a debug counter for tests and the browser check). */
export const speechStops = (): number => stops;

/** Test hook: the host call, and a clean slate. */
export function resetSpeechStop(t: () => Promise<unknown> = async () => undefined): void {
  players.clear();
  tell = t;
  stops = 0;
}
