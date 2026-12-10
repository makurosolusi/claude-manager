import { loadConfig } from "../config/config.store.ts";
import { type CatalogOpts, listSounds } from "./sounds.catalog.ts";
import { type LegacyHook, readLegacy } from "./sounds.legacy.ts";
import { soundSettingsOf } from "./sounds.config.ts";
import type { SoundEvent, SoundInfo } from "./sounds.types.ts";

/** What GET /api/sounds and `claude-manager sounds` show. */
export interface SoundsView {
  events: Record<SoundEvent, string | null>;
  volume: number;
  available: SoundInfo[];
  legacy: LegacyHook[];
}

export async function soundsView(o: CatalogOpts & { settingsPath?: string } = {}): Promise<SoundsView> {
  const { events, volume } = soundSettingsOf(await loadConfig() as unknown as Record<string, unknown>);
  return { events, volume, available: listSounds(o), legacy: await readLegacy(o.settingsPath) };
}
