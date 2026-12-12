import { CliError } from "../cli.error.ts";
import type { Manifest } from "../install/install.manifest.ts";
import { hookPath } from "../install/settings.hooks.ts";
import type { ClaudeScope, EditableKind } from "../server/claude.types.ts";
import { sameFile } from "./text.file.ts";

// Which settings keys the page may write (PLAN/17 §6), how their values are checked, and who locks a key.

/** Refusal text for anything claude-manager wrote (PLAN/17 §6 step 3). */
export const CM_OWNED_MESSAGE = "set by claude-manager; change it on the Agents or Policy page, or run `claude-manager protect off`";
export const MANAGED_MESSAGE = "set by your organization's managed settings; it can't be changed here";
const MODEL_RE = /^[\w.\-:@[\]]+$/;
const MAX_MODEL = 100;
const MAX_OUTPUT_STYLE = 64;
const MAX_LANGUAGE = 40;
const MIN_CLEANUP_DAYS = 1;
const MAX_CLEANUP_DAYS = 3650;
const BOOL: EditableKind = { type: "bool" };

/** The allowlist: no other key is writable. */
export const EDITABLE_KEYS: Readonly<Record<string, EditableKind>> = {
  model: { type: "string", max: MAX_MODEL },
  effortLevel: { type: "enum", values: ["low", "medium", "high", "xhigh"] },
  outputStyle: { type: "string", max: MAX_OUTPUT_STYLE },
  language: { type: "string", max: MAX_LANGUAGE },
  alwaysThinkingEnabled: BOOL,
  spinnerTipsEnabled: BOOL,
  autoMemoryEnabled: BOOL,
  respectGitignore: BOOL,
  prefersReducedMotion: BOOL,
  cleanupPeriodDays: { type: "int", min: MIN_CLEANUP_DAYS, max: MAX_CLEANUP_DAYS },
};

/** Keys whose whole value comes from the highest scope (no merge). */
export const NON_MERGING_KEYS: ReadonlySet<string> = new Set(["fallbackModel", "modelPicker", "availableModels", "modelSettings"]);

/** An `env` variable name the page may write (PLAN/18 §9). */
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** Names that run code or move config: never written from the page (409). Compared upper-cased. */
const ENV_DENIED = new Set([
  "PATH", "HOME", "SHELL", "NODE_OPTIONS", "BASH_ENV", "ENV", "ZDOTDIR", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_PLUGIN_CACHE_DIR",
  "CLAUDE_CODE_SHELL_PREFIX", "CLAUDE_ENV_FILE", "NODE_TLS_REJECT_UNAUTHORIZED", "BUN_OPTIONS", "PYTHONPATH", "PYTHONSTARTUP",
  "PERL5OPT", "PERL5LIB", "RUBYOPT", "RUBYLIB", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "XDG_CONFIG_HOME",
  // NODE_PATH and PYTHONHOME load modules from a chosen dir; the askpass helpers run a program; TMPDIR moves scratch files.
  "NODE_PATH", "PYTHONHOME", "SSH_ASKPASS", "SUDO_ASKPASS", "TMPDIR",
  // LESSOPEN runs a command for every file `less` opens. PAGER stays allowed: Bash runs without a TTY, so nothing pages.
  "LESSOPEN",
  // EDITOR and VISUAL run even without a TTY: git merge and git rebase start the editor. PROMPT_COMMAND runs before each
  // shell prompt; GOFLAGS (-toolexec) and the RUSTC wrappers run a chosen program on every build; SSLKEYLOGFILE dumps TLS keys.
  "EDITOR", "VISUAL", "PROMPT_COMMAND", "GOFLAGS", "RUSTC_WRAPPER", "CARGO_BUILD_RUSTC_WRAPPER", "SSLKEYLOGFILE",
]);
// GIT_ covers GIT_SSH_COMMAND, GIT_CONFIG_*, GIT_EXEC_PATH, GIT_DIR, GIT_PAGER; NPM_CONFIG_ is npm_config_* in any case.
const ENV_DENIED_PREFIXES = ["LD_", "DYLD_", "CLAUDE_MANAGER_", "GIT_", "NPM_CONFIG_"];
const ENV_KIND: EditableKind = { type: "env" };

/** Connection variables: settings env would override the connection list inside every child, so new values are refused. */
export const CONNECTION_ENV_NAMES: readonly string[] = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"];
/** Refusal for setting one of CONNECTION_ENV_NAMES in a settings file (any scope); removing stays allowed. */
export const CONNECTION_ENV_MESSAGE = "is managed in Settings › Claude › Connections (with failover); a value here would override it in every chat. Add the token there, or use Move to Connections for one already set";

/** True for a connection variable that may not be set in settings env (compared upper-cased). */
export const connectionEnvBlocked = (name: string): boolean => CONNECTION_ENV_NAMES.includes(name.toUpperCase());

/** True for an env name on the denylist (PLAN/18 §9 "Env values"). */
export function envNameDenied(name: string): boolean {
  const up = name.toUpperCase();
  return ENV_DENIED.has(up) || ENV_DENIED_PREFIXES.some((p) => up.startsWith(p));
}

/** The edit kind of an allowlisted top-level key, or `env` for a writable `env.<NAME>`; null for every other key. */
export function editableKind(key: string): EditableKind | null {
  if (key.startsWith("env.")) return ENV_NAME_RE.test(key.slice(4)) && !envNameDenied(key.slice(4)) ? ENV_KIND : null;
  return Object.hasOwn(EDITABLE_KEYS, key) ? EDITABLE_KEYS[key]! : null;
}

/** 400 unless `key` is allowlisted and `value` fits its kind; null (delete the key) always fits. */
export function validateKeyValue(key: unknown, value: unknown): asserts key is string {
  if (typeof key !== "string") throw new CliError("key: expected a string");
  const kind = editableKind(key);
  if (!kind) throw new CliError(`key "${key}" can't be edited here; editable keys: ${Object.keys(EDITABLE_KEYS).join(", ")}`);
  if (kind.type === "env") throw new CliError(`${key}: env values are set through PATCH /api/claude/settings/env`);
  if (value === null) return;
  const bad = (want: string) => new CliError(`${key}: expected ${want}`);
  switch (kind.type) {
    case "bool":
      if (typeof value !== "boolean") throw bad("true or false");
      return;
    case "enum":
      if (typeof value !== "string" || !kind.values.includes(value)) throw bad(`one of ${kind.values.join(", ")}`);
      return;
    case "int":
      if (!Number.isInteger(value) || (value as number) < kind.min || (value as number) > kind.max) throw bad(`a whole number from ${kind.min} to ${kind.max}`);
      return;
    case "string":
      if (typeof value !== "string" || value.trim() === "" || value.length > kind.max) throw bad(`a non-empty string of at most ${kind.max} characters`);
      if (key === "model" && !MODEL_RE.test(value)) throw bad("a model id (letters, digits and . - _ : @ [ ])");
  }
}

/**
 * Dot paths claude-manager recorded for the settings file at `path` (compared by real path, so a symlink matches): install
 * and policy keys, policy lists and owned hook events.
 */
export function ownedKeys(manifest: Manifest, path: string): Set<string> {
  const out = new Set<string>();
  for (const rec of Object.values(manifest.installs)) {
    if (!sameFile(rec.settingsPath, path)) continue;
    for (const k of Object.keys(rec.settings?.keys ?? {})) out.add(k);
    for (const h of rec.hooks ?? []) out.add(hookPath(h.event));
  }
  const pol = manifest.policy;
  if (pol && sameFile(pol.settingsPath, path)) {
    for (const k of Object.keys(pol.keys ?? {})) out.add(k);
    for (const e of pol.entries ?? []) out.add(e.list);
    if (pol.hook) out.add(hookPath());
    for (const h of pol.extraHooks ?? []) out.add(hookPath(h.event));
  }
  return out;
}

/** True when `key` or one of its parents is in `keys` (a managed `permissions` object locks `permissions.allow`). */
export const coveredBy = (keys: ReadonlySet<string>, key: string): boolean =>
  key.split(".").some((_, i, parts) => keys.has(parts.slice(0, i + 1).join(".")));

/**
 * Throws 409 when a PATCH must be refused: a managed scope, a key managed settings set, or a key claude-manager owns in
 * that file. `managedKeys` are the managed sources' dot paths.
 */
export function assertWritableKey(scope: ClaudeScope, key: string, managedKeys: ReadonlySet<string>, owned: ReadonlySet<string>): void {
  if (scope === "managed") throw new CliError("managed settings are read-only", 1, "conflict");
  if (coveredBy(managedKeys, key)) throw new CliError(`${key}: ${MANAGED_MESSAGE}`, 1, "conflict");
  if (coveredBy(owned, key)) throw new CliError(`${key}: ${CM_OWNED_MESSAGE}`, 1, "conflict");
}
