import { isHeadless } from "../machine/machine.headless.ts";
import { APP_SOUND_OF } from "./sounds.ring.ts";
import type { SoundEvent } from "./sounds.types.ts";

// Which events sound out of the box: on a desktop, and on a headless box none (a VPS has nobody to hear it).

/** The system's own sound where an app sound is not the default. */
const DESKTOP_SYSTEM_SOUND: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "system:Glass",
  linux: "system:message", // freedesktop stereo theme
  win32: "system:Windows Notify System Generic",
};

/** The sound an event starts with: null on a headless machine, on an unknown OS and for the ends of turns. */
export function defaultSound(event: SoundEvent, platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): string | null {
  const system = DESKTOP_SYSTEM_SOUND[platform];
  if (isHeadless(platform, env) || !system || event === "turn_end" || event === "all_done") return null;
  return event === "browser_open" ? system : `app:${APP_SOUND_OF[event]}`;
}
