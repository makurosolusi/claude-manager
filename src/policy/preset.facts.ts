import { readFileSync } from "node:fs";
import { resolveClaudeBin } from "../claude/claude.bin.ts";
import { settingsFiles } from "../claude/claude.paths.ts";
import { displayPath } from "../claude/path.display.ts";
import type { Config } from "../config/config.store.ts";
import { parseSettings } from "../install/install.target.ts";
import { getKey, type Settings } from "../install/settings.merge.ts";
import { hidden } from "../machine/process.group.ts";
import type { ClaudeScope } from "../server/claude.types.ts";
import { claudeVersionAtLeast, SEMVER_RE } from "./policy.hook.ts";
import { managedSettingsPaths } from "./policy.managed.ts";
import type { PermissionMode } from "./policy.types.ts";
import { AUTO_BUILTIN_VERSION, AUTO_MIN_VERSION, modeOf, MODE_KEY, MODE_TEXT, USER_ONLY_MODES } from "./preset.builtin.ts";
import type { PresetEnv } from "./preset.service.ts";

// What Claude Code's own settings files say about the starting mode (docs read 2026-11-30). Seen here: the files on this
// machine. Not seen: server-managed and MDM settings, the plan, the provider, and a server-side Auto switch-off.

const DISABLE = "disable";
/** Claude 3.x and the 4.0, 4.1 and 4.5 models, which no provider offers auto mode for. */
const NO_AUTO_MODEL = /claude-3|(?:opus|sonnet|haiku)-4(?:-[015])?(?:-\d{8})?(?:\[1m\])?$/;
const VERSION_CACHE_MS = 10 * 60_000;
/** How long a start may be held up by the version question. */
const VERSION_WAIT_MS = 5_000;

/** Injected by tests. */
export interface FactDeps { managed?: () => string[]; version?: () => Promise<string | null>; /** The account's user id; 0 = root. */ uid?: () => number | undefined }
interface ModeFile { scope: ClaudeScope; path: string; settings: Settings }
export interface PresetFacts {
  env: PresetEnv;
  /** The managed starting mode, when the organization sets one. */
  managedMode?: PermissionMode;
  /** False when an unset mode means Manual in this Claude Code. */
  autoBuiltin: boolean;
  /** Why Auto becomes Manual here, one sentence; null when nothing seen here prevents it. */
  autoNote: string | null;
}

/** Every readable settings file, lowest precedence first. A missing or broken one sets nothing (Claude Code skips it too). */
function modeFiles(cwd: string | null, managed?: () => string[]): ModeFile[] {
  return settingsFiles(cwd, managed ?? managedSettingsPaths).flatMap(({ scope, path }) => {
    try {
      return [{ scope, path, settings: parseSettings(readFileSync(path, "utf8"), path) }];
    } catch {
      return []; // the Claude Code page reports unreadable files; here they only mean "sets nothing"
    }
  });
}

const disables = (s: Settings, key: string) => getKey(s, `permissions.${key}`) === DISABLE || s[key] === DISABLE;
const who = (f: ModeFile) => (f.scope === "managed" ? "your organization" : displayPath(f.path));
let cached: { at: number; version: string | null } | null = null;
async function claudeVersion(): Promise<string | null> {
  if (cached && Date.now() - cached.at < VERSION_CACHE_MS) return cached.version;
  const { version } = await claudeVersionAtLeast(AUTO_MIN_VERSION);
  cached = { at: Date.now(), version };
  return version;
}

const managedModeOf = (files: ModeFile[]) => files.filter((f) => f.scope === "managed").map((f) => modeOf(getKey(f.settings, MODE_KEY))).findLast((m) => m);

/** Whether `version` is older than `min`; an unknown one counts as new enough. */
function olderThan(version: string | null, min: string): boolean {
  const found = SEMVER_RE.exec(version ?? "")?.[0];
  return found !== undefined && Bun.semver.order(found, min) < 0;
}

/** Why bypass can't run here, a starting mode set by an organization aside; undefined when nothing stops it. */
function bypassOff(files: ModeFile[], uid = process.getuid?.()): string | undefined {
  const off = files.find((f) => disables(f.settings, "disableBypassPermissionsMode"));
  if (off) return `Turned off by ${who(off)} (disableBypassPermissionsMode).`;
  return uid === 0 ? "Claude Code refuses this for the root account." : undefined;
}

/** Why Auto can't run here; null when nothing seen here prevents it. */
function autoProblem(files: ModeFile[], model: unknown, version: string | null): string | null {
  const off = files.find((f) => disables(f.settings, "disableAutoMode"));
  if (off) return `turned off by ${who(off)}`;
  if (olderThan(version, AUTO_MIN_VERSION)) return `Claude Code ${version} is too old`;
  return typeof model === "string" && NO_AUTO_MODEL.test(model) ? `your model ${model} doesn't support it` : null;
}

/** The facts for the user settings and the managed files. */
export async function presetFacts(deps: FactDeps = {}): Promise<PresetFacts> {
  const files = modeFiles(null, deps.managed);
  const user = files.find((f) => f.scope === "user");
  const managedMode = managedModeOf(files);
  const version = await (deps.version ?? claudeVersion)();
  const blocked: PresetEnv["blocked"] = {};
  if (managedMode) for (const m of Object.keys(MODE_TEXT) as PermissionMode[]) if (m !== managedMode) blocked[m] = `Your organization set the starting mode to ${MODE_TEXT[managedMode].label}.`;
  const noBypass = bypassOff(files, deps.uid?.());
  if (noBypass) blocked.bypassPermissions ??= noBypass;
  if (files.find((f) => disables(f.settings, "disableAutoMode"))?.scope === "managed") blocked.auto ??= "Turned off by your organization (disableAutoMode).";
  const oldClaude = olderThan(version, AUTO_MIN_VERSION);
  const why = autoProblem(files, getKey(user?.settings ?? {}, "model"), version);
  return {
    managedMode, autoBuiltin: !olderThan(version, AUTO_BUILTIN_VERSION), autoNote: why && `Auto isn't available here: ${why}. With Auto, sessions start in Manual.`,
    // Only a Claude Code that can't read "auto", or an organization that forbids it, gets Manual written; otherwise Claude Code itself falls back.
    env: { userMode: modeOf(getKey(user?.settings ?? {}, MODE_KEY)), blocked, resolve: (m) => (m === "auto" && (oldClaude || blocked.auto) ? "default" : m) },
  };
}

/** A project file that decides the mode instead of the preset. */
export interface ModeOverride { path: string; mode: PermissionMode; effect: string }
export function modeOverrides(cwd: string, managed?: () => string[]): ModeOverride[] {
  return modeFiles(cwd, managed).flatMap((f) => {
    const mode = modeOf(getKey(f.settings, MODE_KEY));
    if (!mode || (f.scope !== "project" && f.scope !== "local")) return [];
    const { label } = MODE_TEXT[mode];
    const effect = !USER_ONLY_MODES.includes(mode) ? `Sessions there start in ${label}.`
      : mode === "auto" ? "Claude Code ignores Auto set there and uses its built-in default." : "Claude Code ignores Skip permissions set there and starts in Manual.";
    return [{ path: f.path, mode, effect }];
  });
}

/**
 * The mode a manager the host starts in `cwd` runs in: what Claude Code would pick there, else the active preset's.
 * Auto and skip count only from the user or managed files: a project can't give itself either.
 * undefined = no preset is active (a 2.x/3.0 user who picked none, or one who set a mode by hand): the host keeps its own default.
 * `o` = the chat's model and version: they decide what a blocked skip becomes.
 */
export function managerMode(cwd: string, policy: Config["policy"], o: StartFacts = {}): PermissionMode | undefined {
  const active = policy?.enabled ? policy.presets?.active : undefined;
  if (!active) return undefined;
  const files = modeFiles(cwd, o.managed);
  if (active.mode && modeOf(getKey(files.find((f) => f.scope === "user")?.settings ?? {}, MODE_KEY)) !== active.mode) return undefined;
  return modeSetIn(files, o) ?? "auto";
}

/** The mode Claude Code's own settings start `cwd` in; undefined when they name none. */
export const settingsMode = (cwd: string, o: StartFacts = {}): PermissionMode | undefined => modeSetIn(modeFiles(cwd, o.managed), o);

const modeSetIn = (files: ModeFile[], o: StartFacts): PermissionMode | undefined => {
  const mode = namedMode(files);
  return mode && usable(files, mode, o);
};

/** The last mode a file names that counts there. */
const namedMode = (files: ModeFile[]): PermissionMode | undefined => files.flatMap((f) => {
  const m = modeOf(getKey(f.settings, MODE_KEY));
  return m && !((f.scope === "project" || f.scope === "local") && USER_ONLY_MODES.includes(m)) ? [m] : [];
}).at(-1);

/** What a start knows about its chat; the rest is read from this machine. */
export interface StartFacts { managed?: () => string[]; model?: string; version?: string | null }

/**
 * The mode to start a chat or terminal in, when `mode` is wanted: the same one, except a bypass that Claude Code would refuse
 * here. `mode` undefined = nothing is passed and the settings decide, unless they name such a bypass.
 */
export function usableMode(cwd: string, mode: PermissionMode | undefined, o: StartFacts = {}): PermissionMode | undefined {
  const files = modeFiles(cwd, o.managed);
  return (mode ?? namedMode(files)) === "bypassPermissions" && bypassBlocked(files) ? usable(files, "bypassPermissions", o) : mode;
}

/** Bypass that is blocked becomes the organization's mode, else Auto, or Accept edits where Auto can't run: never a refused start or a silent Manual. */
function usable(files: ModeFile[], mode: PermissionMode, o: StartFacts = {}): PermissionMode {
  if (mode !== "bypassPermissions" || !bypassBlocked(files)) return mode;
  const managed = managedModeOf(files);
  if (managed && managed !== mode) return managed;
  const model = o.model ?? getKey(files.find((f) => f.scope === "user")?.settings ?? {}, "model");
  return autoProblem(files, model, o.version ?? versionNow()) ? "acceptEdits" : "auto";
}

function bypassBlocked(files: ModeFile[]): boolean {
  const managed = managedModeOf(files);
  return (managed !== undefined && managed !== "bypassPermissions") || bypassOff(files) !== undefined;
}

/** `claudeVersion` for a start, which can't wait for a promise. Asked only where bypass is blocked, and then kept. */
function versionNow(): string | null {
  if (cached && Date.now() - cached.at < VERSION_CACHE_MS) return cached.version;
  let version: string | null = null; // unknown counts as new enough, as in `presetFacts`
  try {
    const bin = resolveClaudeBin();
    if (bin.found) version = SEMVER_RE.exec(Bun.spawnSync([bin.path, "--version"], { timeout: VERSION_WAIT_MS, ...hidden() }).stdout.toString())?.[0] ?? null;
  } catch (err) {
    console.error(`permission mode: claude --version: ${(err as Error).message}; taking it as new enough for Auto`);
  }
  cached = { at: Date.now(), version };
  return version;
}
