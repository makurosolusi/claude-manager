import type { ReviewArrival } from "../peers/peers.thread.ts";

// What a friend's message arriving for review sets off on the host. Pure: the host wiring reads sleep mode and the sound setting.

export interface ArrivalNotice {
  /** Send the Telegram notice (the notifier holds it for the digest during quiet hours and sleep mode). */
  telegram: boolean;
  /** Play the "message" sound now. */
  sound: boolean;
}

/**
 * Only a message that waits for the owner and is not muted (contact or thread) notifies. The sound also stays off while the owner
 * sleeps and when no message sound is set. `asleep` and `soundOn` are read only when they decide something.
 */
export function arrivalNotice(a: Pick<ReviewArrival, "state" | "muted">, o: { asleep: () => boolean; soundOn: () => boolean }): ArrivalNotice {
  if (a.state !== "waiting" || a.muted) return { telegram: false, sound: false };
  return { telegram: true, sound: !o.asleep() && o.soundOn() };
}
