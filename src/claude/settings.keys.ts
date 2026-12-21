import { CliError } from "../cli.error.ts";
import type { Manifest } from "../install/install.manifest.ts";
import { hookPath } from "../install/settings.hooks.ts";
import { type ClaudeScope, type EditableKind, MASKED } from "../server/claude.types.ts";
import { LEAF_TYPES, MAX_ITEM, MAX_LIST_ITEMS, MAX_STRING, SETTING_SPECS, type SettingSpec } from "./settings.schema.ts";
import { sameFile } from "./text.file.ts";

// Which settings keys the page may write (PLAN/17 §6), how their values are checked, and who locks a key.

/** Refusal text for anything claude-manager wrote (PLAN/17 §6 step 3). */
export const CM_OWNED_MESSAGE = "set by claude-manager; change it on the Agents or Policy page, or run `claude-manager protect off`";
export const MANAGED_MESSAGE = "set by your organization's managed settings; it can't be changed here";
const BOOL: EditableKind = { type: "bool" };
const LIST: EditableKind = { type: "list" };
const JSON_KIND: EditableKind = { type: "json" };
const PLUGIN_PREFIX = "enabledPlugins.";
const PLUGIN_ID_RE = /^[\w.@-]{1,200}$/;
const SEGMENT_RE = /^[\w-]{1,64}$/;
const PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// A key whose name says it runs code or holds a credential is never offered as free JSON (hooks, helpers, MCP commands, ...).
const RISKY_KEY_RE = /helper|command|script|hook|exec|shell|mcpservers|marketplace|statusline|credential|secret|token|password|apikey/i;

/** The edit kind a leaf spec maps to; null for `json`/`map` parents and for specs the page keeps read-only. */
function kindOfSpec(spec: SettingSpec): EditableKind | null {
  if (spec.readOnly || !LEAF_TYPES.has(spec.type)) return null;
  switch (spec.type) {
    case "boolean": return BOOL;
    case "enum": return { type: "enum", values: [...spec.options!] };
    case "number": return { type: "int", min: spec.min!, max: spec.max! };
    case "string": return { type: "string", max: spec.max ?? MAX_STRING };
    default: return LIST;
  }
}

/** The allowlist of known keys (one row each, even when unset); `enabledPlugins.<id>` and free JSON keys are added by `editableKind`. */
export const EDITABLE_KEYS: Readonly<Record<string, EditableKind>> = Object.fromEntries(
  Object.entries(SETTING_SPECS).flatMap(([key, spec]) => { const kind = kindOfSpec(spec); return kind ? [[key, kind]] : []; }),
);

/**
 * The only keys an agent may write (the dashboard owner may write every editable key): cosmetic and preference keys.
 * Permissions, sandbox, plugins, env, hooks, model routing, auth, network and free JSON keys stay the owner's, since an
 * agent that could set them could grant itself rights.
 */
export const AGENT_SAFE_KEYS: ReadonlySet<string> = new Set([
  "model", "effortLevel", "outputStyle", "language", "alwaysThinkingEnabled", "spinnerTipsEnabled", "autoMemoryEnabled",
  "respectGitignore", "prefersReducedMotion", "cleanupPeriodDays", "theme",
]);

/** Path inside the settings object that `key` points at (`enabledPlugins.<id>` keeps a dotted id whole). */
export const settingPath = (key: string): string[] => (key.startsWith(PLUGIN_PREFIX) ? ["enabledPlugins", key.slice(PLUGIN_PREFIX.length)] : key.split("."));

/** True when `key`, or a parent of it, is a spec the page keeps read-only (hooks, status line, command helpers). */
const underReadOnly = (key: string): boolean => key.split(".").some((_, i, p) => SETTING_SPECS[p.slice(0, i + 1).join(".")]?.readOnly);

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

export { CONNECTION_ENV_MESSAGE, CONNECTION_ENV_NAMES, connectionEnvBlocked } from "./connection.env.names.ts";

/** True for an env name on the denylist (PLAN/18 §9 "Env values"). */
export function envNameDenied(name: string): boolean {
  const up = name.toUpperCase();
  return ENV_DENIED.has(up) || ENV_DENIED_PREFIXES.some((p) => up.startsWith(p));
}

/** The edit kind of an allowlisted top-level key, or `env` for a writable `env.<NAME>`; null for every other key. */
export function editableKind(key: string): EditableKind | null {
  if (key.startsWith("env.")) return ENV_NAME_RE.test(key.slice(4)) && !envNameDenied(key.slice(4)) ? ENV_KIND : null;
  if (Object.hasOwn(EDITABLE_KEYS, key)) return EDITABLE_KEYS[key]!;
  if (key.startsWith(PLUGIN_PREFIX)) return PLUGIN_ID_RE.test(key.slice(PLUGIN_PREFIX.length)) ? BOOL : null;
  if (Object.hasOwn(SETTING_SPECS, key) || underReadOnly(key)) return null;
  const parts = key.split(".");
  return parts.every((p) => SEGMENT_RE.test(p) && !PROTO_KEYS.has(p) && !RISKY_KEY_RE.test(p)) ? JSON_KIND : null;
}

/** Fallback reason for a key the page never writes. */
const PLAIN_WHY = "it runs code, holds a secret, or is not a plain setting; edit the settings file";

/**
 * Why the page can't edit `key` (a short sentence for the row), or null when it can. Mirrors `editableKind`, so every
 * read-only row has a reason computed in one place.
 */
export function whyNotEditable(key: string): string | null {
  if (editableKind(key)) return null;
  if (key.startsWith("env.")) {
    const name = key.slice(4);
    if (!ENV_NAME_RE.test(name)) return "not a valid environment variable name; edit the settings file";
    return `${name} can run code or move Claude Code's config, so it is edited in the settings file`;
  }
  if (key.startsWith(PLUGIN_PREFIX)) return "this plugin id has characters the page can't write; manage it on the Plugins tab";
  const parts = key.split(".");
  const parent = parts.map((_, i) => SETTING_SPECS[parts.slice(0, i + 1).join(".")]?.readOnly).find(Boolean);
  if (parent) return parent;
  if (Object.hasOwn(SETTING_SPECS, key)) return "a group of settings; edit the keys inside it";
  if (parts.some((p) => !SEGMENT_RE.test(p) || PROTO_KEYS.has(p))) return "the key name has characters the page can't write; edit the settings file";
  return PLAIN_WHY;
}

const patternHint = (key: string): string => (key === "model" ? "a model id (letters, digits and . - _ : @ [ ])" : `a valid ${key} (pick one of the suggestions, or custom:<name>)`);

const hasMasked =(v: unknown): boolean => (typeof v === "string" ? v.includes(MASKED) : v !== null && typeof v === "object" && Object.values(v).some(hasMasked));

/** 400 unless `key` is allowlisted and `value` fits its kind; null (delete the key) always fits. */
export function validateKeyValue(key: unknown, value: unknown): asserts key is string {
  if (typeof key !== "string") throw new CliError("key: expected a string");
  const kind = editableKind(key);
  if (!kind) throw new CliError(`key "${key}" can't be edited here${SETTING_SPECS[key]?.readOnly ? `: ${SETTING_SPECS[key].readOnly}` : ` (${PLAIN_WHY})`}`);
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
      if (SETTING_SPECS[key]?.pattern && !SETTING_SPECS[key].pattern.test(value)) throw bad(patternHint(key));
      return;
    case "list":
      if (!Array.isArray(value) || value.length > MAX_LIST_ITEMS || value.some((v) => typeof v !== "string" || v.trim() === "" || v.length > MAX_ITEM)) {
        throw bad(`a list of at most ${MAX_LIST_ITEMS} non-empty strings (each up to ${MAX_ITEM} characters)`);
      }
      if (hasMasked(value)) throw bad("the masked placeholder can't be saved; type the real value");
      return;
    case "json":
      if (hasMasked(value)) throw bad("the masked placeholder can't be saved; type the real value");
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
