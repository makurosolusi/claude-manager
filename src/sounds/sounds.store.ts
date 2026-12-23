import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { managersSettings } from "../config/config.managers.check.ts";
import type { Config } from "../config/config.store.ts";
import { type CatalogOpts, listSounds } from "./sounds.catalog.ts";
import { soundSettingsOf } from "./sounds.config.ts";
import { SOUND_EVENTS, SOUND_KEYS, SOUND_VOLUME_RANGE, type SoundEvent } from "./sounds.types.ts";

// Writes the sound keys of config.json through the same locked, backed-up path as every other config write.

/** The config with `changes` applied; a key that says nothing new (its default) is removed. The resolver's own rules refuse a bad value. */
function withSoundKeys(changes: Record<string, unknown>) {
  return (c: Config): Config => {
    let next = { ...c, ...changes } as Record<string, unknown>;
    const problem = managersSettings(next).warnings.find((w) => Object.keys(changes).some((k) => w.startsWith(`${k}:`)));
    if (problem) throw new CliError(problem);
    // `request` and `chat` read as off while `message` is: a choice for one event must not change what another plays.
    const before = soundSettingsOf(c as unknown as Record<string, unknown>).events, after = soundSettingsOf(next).events;
    for (const e of SOUND_EVENTS) if (!(SOUND_KEYS[e] in changes) && after[e] !== before[e]) next[SOUND_KEYS[e]] = before[e];
    const chosen = soundSettingsOf(next);
    for (const key of Object.keys(changes)) {
      const without = { ...next };
      delete without[key];
      if (Bun.deepEquals(soundSettingsOf(without), chosen)) next = without;
    }
    return next as unknown as Config;
  };
}

/** Sets several sound events at once (null = off); each id must be a sound that exists. */
export async function setEventSounds(events: Partial<Record<SoundEvent, string | null>>, o: CatalogOpts = {}): Promise<void> {
  const known = new Set(listSounds(o).map((s) => s.id));
  const changes: Record<string, unknown> = {};
  for (const [event, id] of Object.entries(events) as [SoundEvent, string | null][]) {
    if (id !== null && !known.has(id)) throw new CliError(`${event}: unknown sound "${String(id).slice(0, 130)}". Run: claude-manager sounds list`, 1, "not_found");
    changes[SOUND_KEYS[event]] = id;
  }
  await applyConfig(withSoundKeys(changes), { skipUnchanged: true });
}

export const setEventSound = (event: SoundEvent, id: string | null, o: CatalogOpts = {}) => setEventSounds({ [event]: id }, o);

/** Sets the volume (0 to 1). */
export async function setVolume(volume: unknown): Promise<void> {
  const [min, max] = SOUND_VOLUME_RANGE;
  if (typeof volume !== "number" || !Number.isFinite(volume) || volume < min || volume > max) throw new CliError(`volume: expected a number from ${min} to ${max}`);
  await applyConfig(withSoundKeys({ soundVolume: volume }), { skipUnchanged: true });
}
