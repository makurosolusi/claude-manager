import { CliError } from "../cli.error.ts";
import type { HostEvent } from "../host/host.event.types.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import { isSoundEvent, SOUND_EVENTS, type SoundEvent } from "./sounds.types.ts";

// The host's side of "a sound rang on this computer": every open dashboard page hears of it and plays the same sound.

/** One frame per event this often at most. */
export const SOUND_FRAME_GAP_MS = 500;

export interface SoundFrameDeps {
  /** Whether the event has a sound. Must not throw. */
  soundOn: (event: SoundEvent) => boolean;
  emit: (e: HostEvent) => void;
  /** The dashboard's port: a tab at this port on a loopback name is on this computer. */
  port: number;
  now?: () => number;
}

export function soundVerbs(d: SoundFrameDeps): Pick<HostHandlers, "sound.rang"> {
  const last = new Map<SoundEvent, number>();
  return {
    "sound.rang": ({ event }) => {
      if (!isSoundEvent(event)) throw new CliError(`event: expected ${SOUND_EVENTS.join(", ")}`);
      const at = (d.now ?? Date.now)();
      if (at - (last.get(event) ?? -Infinity) < SOUND_FRAME_GAP_MS || !d.soundOn(event)) return { sent: false };
      last.set(event, at);
      d.emit({ type: "sound", id: crypto.randomUUID(), event, soft: false, port: d.port, at });
      return { sent: true };
    },
  };
}
