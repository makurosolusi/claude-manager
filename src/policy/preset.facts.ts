import { readFileSync } from "node:fs";
import { settingsFiles } from "../claude/claude.paths.ts";
import { displayPath } from "../claude/path.display.ts";
import type { Config } from "../config/config.store.ts";
import { parseSettings } from "../install/install.target.ts";
import { getKey, type Settings } from "../install/settings.merge.ts";
import type { ClaudeScope } from "../server/claude.types.ts";
import { claudeVersionAtLeast } from "./policy.hook.ts";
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

/** Injected by tests. */
export interface FactDeps { managed?: () => string[]; version?: () => Promise<string | null> }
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

/** The facts for the user settings and the managed files. */
export async function presetFacts(deps: FactDeps = {}): Promise<PresetFacts> {
  const files = modeFiles(null, deps.managed);
  const managed = files.filter((f) => f.scope === "managed");
  const user = files.find((f) => f.scope === "user");
  const managedMode = managed.map((f) => modeOf(getKey(f.settings, MODE_KEY))).findLast((m) => m);
  const version = await (deps.version ?? claudeVersion)();
  const atLeast = async (min: string) => (await claudeVersionAtLeast(min, async () => version)).ok !== false;
  const blocked: PresetEnv["blocked"] = {};
  if (managedMode) for (const m of Object.keys(MODE_TEXT) as PermissionMode[]) if (m !== managedMode) blocked[m] = `Your organization set the starting mode to ${MODE_TEXT[managedMode].label}.`;
  const bypassOff = files.find((f) => disables(f.settings, "disableBypassPermissionsMode"));
  if (bypassOff) blocked.bypassPermissions ??= `Turned off by ${who(bypassOff)} (disableBypassPermissionsMode).`;
  const autoOff = files.find((f) => disables(f.settings, "disableAutoMode"));
  if (autoOff?.scope === "managed") blocked.auto ??= "Turned off by your organization (disableAutoMode).";
  const model = getKey(user?.settings ?? {}, "model");
  const oldClaude = !(await atLeast(AUTO_MIN_VERSION));
  const why = autoOff ? `turned off by ${who(autoOff)}` : oldClaude ? `Claude Code ${version} is too old` : typeof model === "string" && NO_AUTO_MODEL.test(model) ? `your model ${model} doesn't support it` : null;
  return {
    managedMode, autoBuiltin: await atLeast(AUTO_BUILTIN_VERSION), autoNote: why && `Auto isn't available here: ${why}. Sessions you open start in Manual.`,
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
 */
export function managerMode(cwd: string, policy: Config["policy"], managed?: () => string[]): PermissionMode | undefined {
  const active = policy?.enabled ? policy.presets?.active : undefined;
  if (!active) return undefined;
  const files = modeFiles(cwd, managed);
  if (active.mode && modeOf(getKey(files.find((f) => f.scope === "user")?.settings ?? {}, MODE_KEY)) !== active.mode) return undefined;
  return modeSetIn(files) ?? "auto";
}

/** The mode Claude Code's own settings name for `cwd`; undefined when they name none. */
export const settingsMode = (cwd: string, managed?: () => string[]): PermissionMode | undefined => modeSetIn(modeFiles(cwd, managed));

function modeSetIn(files: ReturnType<typeof modeFiles>): PermissionMode | undefined {
  const mode = files.flatMap((f) => {
    const m = modeOf(getKey(f.settings, MODE_KEY));
    return m && !((f.scope === "project" || f.scope === "local") && USER_ONLY_MODES.includes(m)) ? [m] : [];
  }).at(-1);
  return mode === "bypassPermissions" && files.some((f) => disables(f.settings, "disableBypassPermissionsMode")) ? "default" : mode;
}
