import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { managersSettings } from "../config/config.managers.check.ts";
import { SOUND_KEYS, type SoundEvent } from "./sounds.types.ts";

// The sound settings of config.json. The hook reads the file itself (no config store, no sqlite): it runs on every turn end.

export interface SoundSettings { events: Record<SoundEvent, string | null>; volume: number }

/** The sound settings in a parsed config.json (an invalid value reads as its default, like every managers key). */
export function soundSettingsOf(config: Record<string, unknown>): SoundSettings {
  const { settings } = managersSettings(config);
  return {
    events: { confirm: settings[SOUND_KEYS.confirm], turn_end: settings[SOUND_KEYS.turn_end], all_done: settings[SOUND_KEYS.all_done], message: settings[SOUND_KEYS.message], browser_open: settings[SOUND_KEYS.browser_open] },
    volume: settings.soundVolume,
  };
}

/** Blocking read of config.json for the hook; no file = everything off. Throws with the path on an unreadable or broken file. */
export function readSoundSettingsSync(): SoundSettings {
  const path = join(appDir(), "config.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return soundSettingsOf({});
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  try {
    return soundSettingsOf(JSON.parse(text) as Record<string, unknown>);
  } catch (err) {
    throw new Error(`parse ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** The sound an event plays: its own, or for `all_done` with none set the `turn_end` sound, so setting only `turn_end` is heard at every turn end. */
export const soundFor = (events: SoundSettings["events"], event: SoundEvent): string | null =>
  events[event] ?? (event === "all_done" ? events.turn_end : null);
