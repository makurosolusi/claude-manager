import { useEffect } from "react";
import { audioReady, BROWSER_VOICE_KEY, noteInput, PREF_EVENT, tellPage, voiceSwitched } from "@/lib/voice.browser.ts";
import { markVoiceSeen, type SeenBody } from "@/lib/voice.client.ts";
import { openTabAudio } from "@/lib/voice.unlock.ts";

/** While the tab is visible the host hears from it this often; real input is reported at most this often too. */
export const SEEN_EVERY_MS = 60_000;
/** The dashboard server hears of real input sooner: it must know which of his pages he used last. */
export const TELL_EVERY_MS = 1000;
const INPUT_EVENTS = ["pointerdown", "keydown"] as const;
/** The gestures that may open the tab's audio; a touch counts at its end, not its start. */
const OPEN_EVENTS = ["pointerdown", "click", "keydown", "touchend"] as const;

/** Whether a click or key should be reported now: the first one (it unlocks sound), then at most once a minute. */
export const inputDue = (first: boolean, last: number, now: number): boolean => first || now - last >= SEEN_EVERY_MS;
/** Voice was switched on or off in another tab of this browser. */
export const onStorage = (e: Pick<StorageEvent, "key">): void => { if (e.key === BROWSER_VOICE_KEY) voiceSwitched(); };

/** Tells the host this tab is open: `visible`, whether sound can play here (the switch is on and the page was clicked) and `input`.
 *  A heartbeat (load, every 60 s while visible, a visibility or switch change) sends `input: false`, so an idle open tab never counts as the owner being active.
 *  `input: true` goes out only after a real click, key or scroll, at most once a minute (at once for the first click, which also unlocks sound).
 *  A failed ping is ignored: the next one tries again. */
export function useVoiceSeen(send: (body: SeenBody) => Promise<unknown> = markVoiceSeen, now: () => number = Date.now): void {
  useEffect(() => {
    let lastInput = -SEEN_EVERY_MS;
    let lastTold = -TELL_EVERY_MS;
    const visible = () => document.visibilityState === "visible";
    const ping = (input: boolean) => {
      send({ visible: visible(), audio: audioReady(), input }).catch(() => undefined);
      tellPage(input); // the dashboard server too: it picks the page that reads a reply
    };
    const heartbeat = () => ping(false);
    const report = (first: boolean) => {
      const t = now();
      const due = inputDue(first, lastInput, t);
      if (!due && t - lastTold < TELL_EVERY_MS) return;
      lastTold = t;
      if (!due) return tellPage(true);
      lastInput = t;
      ping(true);
    };
    const onInput = () => report(noteInput());
    const onWheel = () => report(false); // he reads; a wheel does not unlock sound
    const timer = setInterval(() => { if (visible()) heartbeat(); }, SEEN_EVERY_MS);
    document.addEventListener("visibilitychange", heartbeat);
    window.addEventListener(PREF_EVENT, heartbeat);
    window.addEventListener("storage", onStorage);
    for (const e of OPEN_EVENTS) document.addEventListener(e, openTabAudio, true);
    for (const e of INPUT_EVENTS) document.addEventListener(e, onInput, { passive: true });
    document.addEventListener("wheel", onWheel, { passive: true });
    heartbeat();
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", heartbeat);
      window.removeEventListener(PREF_EVENT, heartbeat);
      window.removeEventListener("storage", onStorage);
      for (const e of OPEN_EVENTS) document.removeEventListener(e, openTabAudio, true);
      for (const e of INPUT_EVENTS) document.removeEventListener(e, onInput);
      document.removeEventListener("wheel", onWheel);
    };
  }, [send, now]);
}
