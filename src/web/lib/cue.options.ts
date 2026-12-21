import { getJson } from "@/lib/api.client.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";
import { CUE_CHOICES, CUE_NAMES, type CueChoice, type CueName } from "@/lib/cue.sets.ts";

// The sound-cue settings (speech.cues.set and one override per cue, src/speech/speech.config.ts), read from GET /api/config and kept a
// short while, like live.options.ts.

/** A cue's own setting: "default" follows the set. */
export type CueOverride = CueChoice | "default";
export interface CuePrefs { set: CueChoice; cues: Record<CueName, CueOverride> }

export const CUE_SET_KEY = "speech.cues.set";
export const cueKey = (name: CueName): string => `speech.cues.${name}`;
export const DEFAULT_CUE_PREFS: CuePrefs = { set: "robot", cues: { turn: "default", sent: "default", pause: "default", resume: "default" } };

const isChoice = (v: unknown): v is CueChoice => CUE_CHOICES.includes(v as CueChoice);

/** The prefs from config rows; an absent or unknown value reads as the default. */
export function cuePrefsOf(rows: readonly { key: string; value: unknown }[]): CuePrefs {
  const at = (key: string) => rows.find((r) => r.key === key)?.value;
  const set = at(CUE_SET_KEY);
  const cues = { ...DEFAULT_CUE_PREFS.cues };
  for (const n of CUE_NAMES) { const v = at(cueKey(n)); if (isChoice(v)) cues[n] = v; }
  return { set: isChoice(set) ? set : DEFAULT_CUE_PREFS.set, cues };
}

/** What cue `name` plays: its own choice, else the set's. */
export const cueChoiceOf = (p: CuePrefs, name: CueName): CueChoice => (p.cues[name] === "default" ? p.set : p.cues[name] as CueChoice);

const TTL_MS = 10_000;
let cached: { at: number; prefs: CuePrefs } | null = null;

/** Forget the answer (a test starts, or a cue setting was just changed). */
export const resetCuePrefs = (): void => { cached = null; };

/** The saved cue prefs; the defaults when they can't be read. */
export async function loadCuePrefs(now: number = Date.now()): Promise<CuePrefs> {
  if (cached && now - cached.at < TTL_MS) return cached.prefs;
  try {
    cached = { at: now, prefs: cuePrefsOf((await getJson<ConfigView>(CONFIG_PATH)).settings) };
  } catch (err) {
    console.warn(`conversation: sound cue settings could not be read, using the defaults: ${err instanceof Error ? err.message : String(err)}`);
    cached = { at: now - TTL_MS + 1000, prefs: DEFAULT_CUE_PREFS }; // asked again in a second
  }
  return cached.prefs;
}
