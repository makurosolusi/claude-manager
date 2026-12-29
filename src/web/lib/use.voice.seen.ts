import { useEffect } from "react";
import { audioReady, noteInput, PREF_EVENT, talking } from "@/lib/voice.browser.ts";
import { leaveVoice, markVoiceSeen, type SeenBody } from "@/lib/voice.client.ts";
import { openTabAudio } from "@/lib/voice.unlock.ts";

/** While the tab is visible the host hears from it this often; real input is reported at most this often too. */
export const SEEN_EVERY_MS = 60_000;
const INPUT_EVENTS = ["pointerdown", "keydown"] as const;
/** The gestures that may open the tab's audio; a touch counts at its end, not its start. */
const OPEN_EVENTS = ["pointerdown", "click", "keydown", "touchend"] as const;

/** Whether a click or key should be reported now: the first one (it unlocks sound), then at most once a minute. */
export const inputDue = (first: boolean, last: number, now: number): boolean => first || now - last >= SEEN_EVERY_MS;

/** Tells the host this tab is open: `visible`, whether sound can play here (the switch is on and the page was clicked) and `input`.
 *  A heartbeat (load, every 60 s while visible, a visibility or switch change) sends `input: false`, so an idle open tab never counts as the owner being active.
 *  `input: true` goes out only after a real click, key or scroll, at most once a minute (at once for the first click, which also unlocks sound).
 *  A failed ping is ignored: the next one tries again. */
export function useVoiceSeen(send: (body: SeenBody) => Promise<unknown> = markVoiceSeen, now: () => number = Date.now): void {
  useEffect(() => {
    let lastInput = -SEEN_EVERY_MS;
    const visible = () => document.visibilityState === "visible";
    let left = false; // closing: a report after the goodbye would bring the page back
    const ping = (input: boolean) => { if (!left) send({ visible: visible(), audio: audioReady(), input, talk: talking() }).catch(() => undefined); };
    const heartbeat = () => ping(false);
    const report = (first: boolean) => {
      const t = now();
      if (!inputDue(first, lastInput, t)) return;
      lastInput = t;
      ping(true);
    };
    const onInput = () => report(noteInput());
    const onWheel = () => report(false); // he reads; a wheel does not unlock sound
    const onBlur = () => { lastInput = -SEEN_EVERY_MS; }; // back from another page, his first input is told at once
    const onHide = () => { left = true; leaveVoice(); };
    const onShow = (e: Event) => { left = false; if ((e as PageTransitionEvent).persisted) heartbeat(); }; // back from the back-forward cache
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    const timer = setInterval(() => { if (visible()) heartbeat(); }, SEEN_EVERY_MS);
    document.addEventListener("visibilitychange", heartbeat);
    window.addEventListener(PREF_EVENT, heartbeat);
    for (const e of OPEN_EVENTS) document.addEventListener(e, openTabAudio, true);
    for (const e of INPUT_EVENTS) document.addEventListener(e, onInput, { passive: true });
    document.addEventListener("wheel", onWheel, { passive: true });
    heartbeat();
    return () => {
      clearInterval(timer);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
      document.removeEventListener("visibilitychange", heartbeat);
      window.removeEventListener(PREF_EVENT, heartbeat);
      for (const e of OPEN_EVENTS) document.removeEventListener(e, openTabAudio, true);
      for (const e of INPUT_EVENTS) document.removeEventListener(e, onInput);
      document.removeEventListener("wheel", onWheel);
    };
  }, [send, now]);
}
