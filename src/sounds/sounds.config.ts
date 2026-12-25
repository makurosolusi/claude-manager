import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { managersSettings } from "../config/config.managers.check.ts";
import { SOUND_EVENTS, SOUND_KEYS, soundFor, type SoundEvent } from "./sounds.types.ts";

// The sound settings of config.json. The hook reads the file itself (no config store, no sqlite): it runs on every turn end.

export interface SoundSettings { events: Record<SoundEvent, string | null>; volume: number; /** The Telegram quiet hours as saved, not validated. */ quietHours: string | null }

/** Events that were part of `message` before they had a setting of their own. */
const ONCE_MESSAGE: readonly SoundEvent[] = ["request", "chat"];

/**
 * The sound settings in a parsed config.json (an invalid value reads as its default, like every managers key). While `message` is off,
 * `request` and `chat` are too until the owner picks a sound for them: whoever wanted silence keeps it.
 * A `turn_end` sound picked before `report` existed (no `soundReport` in the file) is used for reports too.
 */
export function soundSettingsOf(config: Record<string, unknown>): SoundSettings {
  const { settings } = managersSettings(config);
  const of = (event: SoundEvent): string | null => {
    if (event === "report" && config[SOUND_KEYS.report] === undefined && config[SOUND_KEYS.turn_end] !== undefined && settings.soundTurnEnd) return settings.soundTurnEnd;
    return ONCE_MESSAGE.includes(event) && config[SOUND_KEYS.message] === null && config[SOUND_KEYS[event]] === undefined ? null : settings[SOUND_KEYS[event]];
  };
  const quiet = (config.telegram as { quietHours?: unknown } | undefined)?.quietHours;
  return {
    events: Object.fromEntries(SOUND_EVENTS.map((e) => [e, of(e)])) as SoundSettings["events"],
    volume: settings.soundVolume,
    quietHours: typeof quiet === "string" ? quiet : null,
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

export { soundFor };
