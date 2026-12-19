import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { type CatalogOpts, resolveSound } from "./sounds.catalog.ts";
import { soundFor, soundSettingsOf } from "./sounds.config.ts";
import { playDetached } from "./sounds.play.ts";
import { isSoundEvent, SOUND_EVENTS, SOUND_ID_RE } from "./sounds.types.ts";

export interface PreviewOpts extends CatalogOpts {
  /** Replaces the real player (tests never play audio). */
  play?: (file: string, volume: number) => void;
}

/** Plays the sound of an event (as saved now) or a sound id, at the saved volume; returns the id played. Nothing is saved. */
export async function previewSound(target: { event?: unknown; sound?: unknown }, o: PreviewOpts = {}): Promise<{ id: string }> {
  const { events, volume } = soundSettingsOf((await loadConfig()) as unknown as Record<string, unknown>);
  let id: string;
  if (target.event !== undefined) {
    if (!isSoundEvent(target.event)) throw new CliError(`event: expected ${SOUND_EVENTS.join(", ")}`);
    const chosen = soundFor(events, target.event);
    if (!chosen) throw new CliError(`${target.event} has no sound (off). Set one: claude-manager sounds set ${target.event} <sound>`, 1, "conflict");
    id = chosen;
  } else if (typeof target.sound === "string" && SOUND_ID_RE.test(target.sound)) {
    id = target.sound;
  } else {
    throw new CliError(`expected an event (${SOUND_EVENTS.join(", ")}) or a sound id such as system:Glass`);
  }
  const file = resolveSound(id, o);
  if (!file) throw new CliError(`sound "${id}" is not available. Run: claude-manager sounds list`, 1, "not_found");
  if (o.play) o.play(file, volume);
  else {
    let failure: Error | undefined;
    if (!playDetached(file, volume, { platform: o.platform, onError: (e) => (failure = e) })) throw new CliError("no sound player found on this machine");
    if (failure) throw failure;
  }
  return { id };
}
