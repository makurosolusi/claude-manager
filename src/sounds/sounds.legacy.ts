import { basename, join } from "node:path";
import { claudeDir, home } from "../app.paths.ts";
import { backupPath } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { writeSettingsAtomic } from "../install/settings.atomic.ts";
import { type CatalogOpts, addSoundFile } from "./sounds.catalog.ts";
import { loadConfig } from "../config/config.store.ts";
import { soundSettingsOf } from "./sounds.config.ts";
import { setEventSounds } from "./sounds.store.ts";
import { SOUND_KEYS, SYSTEM_SOUND_EXTS, type SoundEvent } from "./sounds.types.ts";

// Hand-written hooks that already play a sound (`afplay ~/.claude/sounds/confirm.mp3`): found, and moved into the managed setting.

export type LegacyEvent = "Notification" | "Stop";
const LEGACY_EVENTS: readonly LegacyEvent[] = ["Notification", "Stop"];
/** `index` is the hook group's position in `hooks.<event>`. */
export interface LegacyHook { event: LegacyEvent; file: string; index: number }
export interface AdoptResult {
  adopted: { event: LegacyEvent; file: string; id: string }[];
  skipped: { event: LegacyEvent; file: string; reason: string }[];
  backup: string | null;
}

const PLAYERS = ["afplay", "paplay", "aplay"];
/** Anything that makes the command more than "player, options, file" (a trailing `&` or `>/dev/null` aside) is not ours to cut out. */
const SHELL_OPERATORS = /&&|\|\||[;|<>`$()]/;
/** A trailing `&`, or `>/dev/null` (also `&>`, `2>&1`, and an `&` after them). */
const TRAILING = /(?:\s+(?:&>|>)\s*\/dev\/null(?:\s+2>&1)?)?(?:\s+&)?\s*$/;
const HOME_VAR = /\$\{HOME\}|\$HOME/g;
type HookEntry = { type?: unknown; command?: unknown; args?: unknown };

function tokens(command: string): string[] {
  return [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

/** The sound file a hook entry plays when it is a plain `afplay|paplay|aplay [options] <file>`; else null. `~/` and `$HOME/` mean the home folder. */
function legacyFile(h: HookEntry): string | null {
  if (h?.type !== "command" || typeof h.command !== "string") return null;
  const exec = Array.isArray(h.args) && h.args.every((a) => typeof a === "string");
  const line = h.command.replace(TRAILING, "");
  const words = exec ? [h.command, ...(h.args as string[])] : SHELL_OPERATORS.test(line.replace(HOME_VAR, "HOME")) ? [] : tokens(line.replace(HOME_VAR, () => home()));
  if (!words.length || !PLAYERS.includes(basename(words[0]!).replace(/\.exe$/i, ""))) return null;
  const file = words.slice(1).find((w) => (SYSTEM_SOUND_EXTS as readonly string[]).some((e) => w.toLowerCase().endsWith(e)));
  if (!file) return null;
  return file === "~" || file.startsWith("~/") ? join(home(), file.slice(2)) : file;
}

const groupsOf = (settings: Record<string, unknown>, event: LegacyEvent): { matcher?: unknown; hooks?: HookEntry[] }[] => {
  const list = (settings.hooks as Record<string, unknown> | undefined)?.[event];
  return Array.isArray(list) ? list : [];
};

/** Whether a Notification group fires for a permission prompt: no matcher, or one that lists `permission_prompt`. Other groups (idle_prompt ...) are not what `confirm` replaces. */
const isConfirmGroup = (g: { matcher?: unknown }) =>
  g.matcher === undefined || g.matcher === "" || g.matcher === "*" || (typeof g.matcher === "string" && g.matcher.split("|").includes("permission_prompt"));

interface Found extends LegacyHook { entry: HookEntry; other?: string }
const scan = (settings: Record<string, unknown>): Found[] =>
  LEGACY_EVENTS.flatMap((event) =>
    groupsOf(settings, event).flatMap((g, index) => (Array.isArray(g?.hooks) ? g.hooks : []).flatMap((entry) => {
      const file = legacyFile(entry);
      if (!file) return [];
      const other = event === "Notification" && !isConfirmGroup(g) ? `it plays for "${String((g as { matcher?: unknown }).matcher)}" notifications, not for permission prompts; this hook stays` : undefined;
      return [{ event, file, index, entry, ...(other ? { other } : {}) }];
    })));

/** Every hook in a parsed settings object that plays a sound on Notification or Stop, whatever it is for. */
export const findLegacy = (settings: Record<string, unknown>): LegacyHook[] => scan(settings).map(({ event, file, index }) => ({ event, file, index }));

/** The ones adopt can take over: a permission-prompt Notification (no matcher, or one that lists it) or a Stop. */
export const findAdoptable = (settings: Record<string, unknown>): LegacyHook[] => scan(settings).filter((h) => !h.other).map(({ event, file, index }) => ({ event, file, index }));

export const userSettingsPath = () => join(claudeDir(), "settings.json");

/** Legacy sound hooks in the owner's user settings; none when the file is missing. */
export async function readLegacy(path = userSettingsPath()): Promise<LegacyHook[]> {
  const raw = await readText(path);
  return raw === undefined ? [] : findAdoptable(parseSettings(raw, path));
}

/** Removes exactly these hook entries (by identity), and the groups and lists that end up empty. */
function removeLegacy(settings: Record<string, unknown>, entries: Set<HookEntry>): void {
  const hooks = settings.hooks as Record<string, { hooks?: HookEntry[] }[]>;
  for (const event of LEGACY_EVENTS) {
    if (!Array.isArray(hooks[event])) continue;
    hooks[event] = hooks[event]!.filter((g) => {
      if (!Array.isArray(g?.hooks)) return true;
      const before = g.hooks.length;
      g.hooks = g.hooks.filter((h) => !entries.has(h));
      return g.hooks.length > 0 || before === 0;
    });
    if (hooks[event]!.length === 0) delete hooks[event];
  }
  if (Object.keys(hooks).length === 0) delete settings.hooks;
}

/**
 * Moves the owner's own sound hooks into the managed sounds: backs up settings.json, copies each sound file into the
 * sounds folder, sets the events (Notification: confirm; Stop: turn_end and all_done), removes exactly those hook
 * entries and leaves the rest of the file alone. The first usable sound of an event wins; anything else stays as it was.
 * The Stop sound is also the `report` sound unless the owner picked one, or off, for it.
 */
export async function adoptLegacy(o: CatalogOpts & { settingsPath?: string } = {}): Promise<AdoptResult> {
  const path = o.settingsPath ?? userSettingsPath();
  const raw = await readText(path);
  const result: AdoptResult = { adopted: [], skipped: [], backup: null };
  if (raw === undefined) return result;
  const settings = parseSettings(raw, path);
  const events: Partial<Record<SoundEvent, string>> = {};
  const config = (await loadConfig()) as unknown as Record<string, unknown>;
  // A sound the owner never chose (the desktop default) does not block adopting their own hook's sound.
  const chosen = soundSettingsOf(config).events;
  const current = Object.fromEntries((Object.keys(chosen) as SoundEvent[]).map((e) => [e, config[SOUND_KEYS[e]] === undefined ? null : chosen[e]])) as typeof chosen;
  const removed = new Set<HookEntry>();
  for (const { other, entry, ...hook } of scan(settings)) {
    const targets: SoundEvent[] = hook.event === "Notification" ? ["confirm"] : ["turn_end", "all_done"];
    const taken = targets.find((t) => current[t] !== null);
    const why = other ?? (result.adopted.some((a) => a.event === hook.event) ? `another ${hook.event} sound was adopted; this hook stays` : taken ? `${taken} already has a sound (${current[taken]}); this hook stays` : null);
    if (why) {
      result.skipped.push({ ...hook, reason: why });
      continue;
    }
    try {
      const id = addSoundFile(hook.file);
      result.adopted.push({ event: hook.event, file: hook.file, id });
      removed.add(entry);
      for (const t of targets) events[t] = id;
    } catch (err) {
      result.skipped.push({ event: hook.event, file: hook.file, reason: (err as Error).message });
    }
  }
  if (!result.adopted.length) return result;
  if (events.turn_end && config[SOUND_KEYS.report] === undefined) events.report = events.turn_end;
  result.backup = backupPath("user-settings.json");
  await Bun.write(result.backup, raw);
  // Config first: if removing the hooks then fails, a sound plays twice (doctor says so), none is lost.
  await setEventSounds(events, o);
  removeLegacy(settings, removed);
  // The file keeps its own look: indent width (or tabs) and whether it ends with a newline.
  const indent = /^([ \t]+)"/m.exec(raw)?.[1] ?? 2;
  await writeSettingsAtomic(path, `${JSON.stringify(settings, null, indent)}${raw.endsWith("\n") ? "\n" : ""}`);
  return result;
}
