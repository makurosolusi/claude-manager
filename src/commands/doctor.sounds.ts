import { loadConfig } from "../config/config.store.ts";
import { readLegacy } from "../sounds/sounds.legacy.ts";
import { soundSettingsOf } from "../sounds/sounds.config.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

/** Warns when the owner's own sound hooks and claude-manager's sounds are both on: each event would play twice. Silent otherwise. */
export async function checkSounds(settingsPath?: string): Promise<DoctorCheck[]> {
  const { events } = soundSettingsOf((await loadConfig()) as unknown as Record<string, unknown>);
  if ([events.confirm, events.turn_end, events.all_done].every((id) => id === null)) return []; // the host plays `message`, no hook can double it
  let legacy;
  try {
    legacy = await readLegacy(settingsPath);
  } catch (err) {
    return [{ ok: "warn", label: `sounds: cannot check your hooks for sounds that play twice: ${(err as Error).message}` }];
  }
  if (!legacy.length) return [];
  const list = legacy.map((l) => `${l.event} (${l.file})`).join(", ");
  return [{ ok: "warn", label: `sounds would play twice: your own hooks play ${list} and claude-manager sounds are on. ${fixRun("claude-manager sounds adopt")}` }];
}
