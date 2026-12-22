import { warn } from "@/lib/conversation.start.ts";

// What a conversation needs from the page around it (conversation.loop.ts): Safari's audio session, and staying awake in a hidden tab.

type AudioSessionNav = Navigator & { audioSession?: { type: string } };
/** Safari's audio session (not in every browser; not verified on iOS). */
export const setAudioSession = (type: string) => { const a = (navigator as AudioSessionNav).audioSession; if (a) a.type = type; };

/** Keeps a conversation going while its tab is hidden (T-913): Chrome keeps a running AudioContext and a live mic going there, and throttles
 *  the tick to once a second, which the detector tolerates (its times are clock times, the neural probe keeps the loudest frame since
 *  the last read). Back from a frozen page ("resume") or a shown tab, the audio is resumed if the browser suspended it, and a freeze
 *  does not count as the owner's quiet (`thawed`). `ctx` is null once the conversation ended. Returns how to stop watching. */
export function watchPage(ctx: () => AudioContext | null, thawed: () => void): (() => void) | null {
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return null;
  const wake = (e: Event): void => {
    const c = ctx();
    if (!c) return;
    if (e.type === "resume") thawed();
    if (c.state !== "running") c.resume().catch(warn("the audio could not resume"));
  };
  document.addEventListener("resume", wake);
  document.addEventListener("visibilitychange", wake);
  return () => { document.removeEventListener("resume", wake); document.removeEventListener("visibilitychange", wake); };
}
