import type { ArrivalKind } from "../peers/peers.thread.ts";
import type { AppSoundName } from "./sounds.synth.ts";
import type { SoundEvent } from "./sounds.types.ts";

// Which sound an arriving message makes and when: one set of rules for the host and the dashboard tab. Pure, no imports at run time.

/** The events a message can ring for. */
export type RingEvent = Extract<SoundEvent, "chat" | "message" | "request">;
export interface Ring { event: RingEvent; /** Nothing is asked of the owner: play it at SOFT_VOLUME. */ soft: boolean }

/** The dashboard's default port (server/dashboard.api.ts); the host is not told of a `--port` override. */
export const DASHBOARD_PORT = 5757;
/** The part of the volume a soft ring gets. */
export const SOFT_VOLUME = 0.5;
/** Messages arriving this close together ring once. */
export const BURST_MS = 10_000;

/** The app sound an event starts with. */
export const APP_SOUND_OF = { chat: "chat", message: "message", request: "needs-you", confirm: "needs-you", report: "message" } as const satisfies Partial<Record<SoundEvent, AppSoundName>>;

export const CHAT_RING: Ring = { event: "chat", soft: false };
/** A manager's message by why it is told. An older host sends no kind: each of its messages waits for the owner. */
export const ringFor = (kind: ArrivalKind | undefined): Ring =>
  kind === undefined || kind === "request" ? { event: "request", soft: false } : { event: "message", soft: kind === "handled" || kind === "read" };

/** Whether a message told as `before` is told once more as `now`: it turned out to be a request, or went to a manager after all and only got read. */
export const tellsMore = (before: ArrivalKind | undefined, now: ArrivalKind | undefined): boolean =>
  (now === "request" && before !== "request") || (now === "read" && before === "handled");

export interface Burst { /** True, and counted, when `event` may ring at `at` (ms). */ take(event: RingEvent, at: number): boolean }
/** At most one per BURST_MS, except that a request comes through after a softer one. */
export function createBurst(): Burst {
  let last = -Infinity, lastRequest = -Infinity;
  return {
    take(event, at) {
      if (at - (event === "request" ? lastRequest : last) < BURST_MS) return false;
      last = at;
      if (event === "request") lastRequest = at;
      return true;
    },
  };
}
