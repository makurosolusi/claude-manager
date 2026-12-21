// Types, allowed values and defaults of the Claude Code settings keys the page edits. Pure data (no node imports): the
// server validates writes with it and the web bundle picks a control and shows "Default: X" from it.
// Source: https://code.claude.com/docs/en/settings-reference.md (formerly docs.claude.com/en/docs/claude-code/settings), read 2026-12.
// `default: null` means the docs give no default, so the key is "unset" until someone sets it.

export type SettingType = "boolean" | "enum" | "number" | "string" | "string-list" | "map" | "json";

export interface SettingSpec {
  type: SettingType;
  /** Documented default; null = unset. */
  default: unknown;
  /** enum: the only allowed values. */
  options?: readonly string[];
  /** string: values offered in the combobox (typing anything else stays allowed). */
  suggestions?: readonly string[];
  /** number: range. string: `max` is the longest length. */
  min?: number;
  max?: number;
  /** string: the value must match. */
  pattern?: RegExp;
  /** Why the page doesn't edit it (a real reason, shown in the row). */
  readOnly?: string;
  /** Help text for the default when "unset" alone says too little. */
  defaultNote?: string;
}

export const MAX_STRING = 200;
export const MAX_LIST_ITEMS = 200;
export const MAX_ITEM = 500;
const MAX_CLEANUP_DAYS = 3650;

const flag = (def: boolean | null, defaultNote?: string): SettingSpec => ({ type: "boolean", default: def, ...(defaultNote ? { defaultNote } : {}) });
const list = (): SettingSpec => ({ type: "string-list", default: null });
const str = (suggestions: readonly string[] = [], max = MAX_STRING): SettingSpec => ({ type: "string", default: null, suggestions, max });
const COMMAND_NOTE = "runs a command, so it is edited in the JSON file, not here";
const STATUS_LINE_NOTE = "runs a command, so it is edited in the settings file; the Status line setting turns claude-manager's line on or off";
const HOOKS_NOTE = "hooks are listed on the Hooks tab; claude-manager's own follow the Agents or Protection page";
const MODEL_ALIASES = ["default", "sonnet", "opus", "haiku", "opusplan", "sonnet[1m]", "opus[1m]"] as const;
const THEMES = ["auto", "dark", "light", "dark-daltonized", "light-daltonized", "dark-ansi", "light-ansi"] as const;

/** Dot path -> spec. A parent object without a leaf type is `json` (its leaves are edited one by one). */
export const SETTING_SPECS: Readonly<Record<string, SettingSpec>> = {
  model: { ...str(MODEL_ALIASES, 100), pattern: /^[\w.\-:@[\]]+$/ },
  effortLevel: { type: "enum", default: null, options: ["low", "medium", "high", "xhigh"] },
  outputStyle: str(["default", "Explanatory", "Learning"], 64),
  language: str(["english", "indonesian", "japanese", "spanish", "french", "german"], 40),
  alwaysThinkingEnabled: flag(null, "extended thinking stays on"),
  fallbackModel: list(),
  availableModels: list(),
  includeCoAuthoredBy: flag(null, "deprecated; use attribution"),
  "attribution.commit": str([], 2000),
  "attribution.pr": str([], 2000),
  permissions: { type: "json", default: null },
  "permissions.allow": list(),
  "permissions.deny": list(),
  "permissions.ask": list(),
  "permissions.additionalDirectories": list(),
  "permissions.defaultMode": { type: "enum", default: null, options: ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions", "manual"], defaultNote: "the default for your surface applies" },
  autoMode: { type: "json", default: null },
  sandbox: { type: "json", default: null },
  "sandbox.enabled": flag(false),
  "sandbox.autoAllowBashIfSandboxed": flag(false),
  "sandbox.excludedCommands": list(),
  skipDangerousModePermissionPrompt: flag(null, "a confirmation shows before bypassPermissions mode"),
  autoMemoryEnabled: flag(true),
  respectGitignore: flag(true),
  // 30 is the long-standing documented default; this docs excerpt does not repeat it (checked 2026-12).
  autoUpdatesChannel: { type: "enum", default: "latest", options: ["latest", "stable"] },
  cleanupPeriodDays: { type: "number", default: 30, min: 1, max: MAX_CLEANUP_DAYS },
  claudeMdExcludes: list(),
  spinnerTipsEnabled: flag(true),
  prefersReducedMotion: flag(false),
  theme: { ...str(THEMES, 80), default: "auto", pattern: /^(auto|dark|light|dark-daltonized|light-daltonized|dark-ansi|light-ansi|custom:[\w.:-]+)$/, defaultNote: "auto until first-run setup saves a choice, then dark" },
  statusLine: { type: "json", default: null, readOnly: STATUS_LINE_NOTE },
  spinnerVerbs: { type: "json", default: null },
  companyAnnouncements: list(),
  hooks: { type: "json", default: null, readOnly: HOOKS_NOTE },
  disableAllHooks: flag(false),
  env: { type: "map", default: null },
  apiKeyHelper: { ...str(), readOnly: COMMAND_NOTE },
  awsAuthRefresh: { ...str(), readOnly: COMMAND_NOTE },
  otelHeadersHelper: { ...str(), readOnly: COMMAND_NOTE },
  enabledPlugins: { type: "map", default: null },
  extraKnownMarketplaces: { type: "map", default: null, readOnly: "adds a plugin source that can run code; manage it on the Plugins tab" },
  enableAllProjectMcpServers: flag(null, "each project server is asked about"),
  enabledMcpjsonServers: list(),
  disabledMcpjsonServers: list(),
};

/** Leaf types the page edits with a draft control; `json` and `map` parents are not leaves. */
export const LEAF_TYPES: ReadonlySet<SettingType> = new Set(["boolean", "enum", "number", "string", "string-list"]);

/** `default` as the line a row shows: "Default: unset" or the value. */
export function defaultText(spec: Pick<SettingSpec, "default" | "defaultNote">): string {
  const base = spec.default === null ? "unset" : String(spec.default);
  return spec.defaultNote ? `${base} (${spec.defaultNote})` : base;
}
