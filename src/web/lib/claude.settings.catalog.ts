// Known Claude Code settings keys with a label, a group, one line of help, and the type, allowed values and default the page
// edits them with (from src/claude/settings.schema.ts; docs: https://code.claude.com/docs/en/settings-reference.md, formerly
// https://docs.claude.com/en/docs/claude-code/settings). Unknown keys land in "Other" and are edited as JSON.
import { SETTING_SPECS, type SettingSpec } from "../../claude/settings.schema.ts";

export const SETTING_GROUPS = [
  "Model and output", "Permissions", "Memory and context", "Interface", "Hooks and automation", "Environment", "Plugins and MCP", "Other",
] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

interface Labels { label: string; group: SettingGroup; description: string }
export interface CatalogEntry extends Labels, SettingSpec {}

const e = (group: SettingGroup, label: string, description: string): Labels => ({ group, label, description });
const MODEL = "Model and output", PERM = "Permissions", MEM = "Memory and context", UI = "Interface", HOOK = "Hooks and automation", ENV = "Environment", EXT = "Plugins and MCP";

/** Dot path -> labels. A key not listed here takes its nearest listed parent's group (`hooks.PreToolUse` -> hooks). */
const LABELS: Readonly<Record<string, Labels>> = {
  model: e(MODEL, "Model", "Model Claude Code starts with."),
  effortLevel: e(MODEL, "Effort level", "How much reasoning effort the model spends by default."),
  outputStyle: e(MODEL, "Output style", "Output style applied to replies."),
  language: e(MODEL, "Response language", "Language Claude replies in."),
  alwaysThinkingEnabled: e(MODEL, "Extended thinking", "Turn on extended thinking for every request."),
  fallbackModel: e(MODEL, "Fallback model", "Model used when the main one is overloaded."),
  availableModels: e(MODEL, "Available models", "Models offered in the model picker."),
  includeCoAuthoredBy: e(MODEL, "Co-authored-by line", "Deprecated: add a Claude co-author line to commits and pull requests."),
  "attribution.commit": e(MODEL, "Commit attribution", "Text added to commit messages."),
  "attribution.pr": e(MODEL, "Pull request attribution", "Text added to pull request descriptions."),
  permissions: e(PERM, "Permissions", "Tool permission rules."),
  "permissions.allow": e(PERM, "Allowed tools", "Tool rules that run without asking."),
  "permissions.deny": e(PERM, "Denied tools", "Tool rules that are always refused."),
  "permissions.ask": e(PERM, "Ask first", "Tool rules that always ask before running."),
  "permissions.defaultMode": e(PERM, "Default permission mode", "Permission mode a session starts in."),
  "permissions.additionalDirectories": e(PERM, "Extra directories", "Directories outside the project Claude may work in."),
  autoMode: e(PERM, "Auto mode", "Rules for running without prompts."),
  sandbox: e(PERM, "Safe mode for commands", "Keeps commands Claude runs inside a protected area of your computer."),
  "sandbox.enabled": e(PERM, "Run commands in safe mode", "Run commands in a protected area so they can't change the rest of your computer (macOS, Linux, WSL2)."),
  "sandbox.autoAllowBashIfSandboxed": e(PERM, "Don't ask for safe-mode commands", "Run commands that are already in safe mode without asking you first."),
  "sandbox.excludedCommands": e(PERM, "Commands that skip safe mode", "Command patterns that run outside the protected area."),
  skipDangerousModePermissionPrompt: e(PERM, "Skip the no-prompts warning", "Skip the confirmation before “Skip all permission prompts” turns on."),
  autoMemoryEnabled: e(MEM, "Auto memory", "Let Claude save memories on its own."),
  respectGitignore: e(MEM, "Skip files your project hides", "Leave out files your project marks as ignored (listed in .gitignore) when Claude searches for files."),
  autoUpdatesChannel: e("Other", "Update channel", "Release channel Claude Code updates from: latest, or stable (about a week behind)."),
  cleanupPeriodDays: e(MEM, "Keep transcripts (days)", "How long session transcripts are kept."),
  claudeMdExcludes: e(MEM, "CLAUDE.md excludes", "CLAUDE.md files that are never loaded."),
  theme: e(UI, "Theme", "Color theme of the terminal interface."),
  spinnerTipsEnabled: e(UI, "Spinner tips", "Show tips while Claude works."),
  prefersReducedMotion: e(UI, "Reduced motion", "Fewer animations in the terminal."),
  statusLine: e(UI, "Status line", "Custom status line command."),
  spinnerVerbs: e(UI, "Spinner verbs", "Words shown on the spinner."),
  companyAnnouncements: e(UI, "Announcements", "Messages shown at startup."),
  hooks: e(HOOK, "Hooks", "Commands that run on session events."),
  disableAllHooks: e(HOOK, "Disable all hooks", "Turn every hook off."),
  env: e(ENV, "Environment variables", "Variables set for every session."),
  apiKeyHelper: e(ENV, "API key helper", "Script that prints the API key."),
  awsAuthRefresh: e(ENV, "AWS auth refresh", "Command that refreshes AWS credentials."),
  otelHeadersHelper: e(ENV, "Telemetry headers helper", "Script that prints OpenTelemetry headers."),
  enabledPlugins: e(EXT, "Enabled plugins", "Plugins turned on or off."),
  extraKnownMarketplaces: e(EXT, "Extra marketplaces", "Plugin marketplaces added by this file."),
  enableAllProjectMcpServers: e(EXT, "Trust all project tool connections", "Approve every extra tool connection a project asks for (listed in its .mcp.json file)."),
  enabledMcpjsonServers: e(EXT, "Approved project tool connections", "Tool connections from the project's .mcp.json file that you approved."),
  disabledMcpjsonServers: e(EXT, "Rejected project tool connections", "Tool connections from the project's .mcp.json file that you rejected."),
};

/** Dot path -> entry: the labels plus the schema's type, options, suggestions, default and range. */
export const SETTINGS_CATALOG: Readonly<Record<string, CatalogEntry>> = Object.fromEntries(
  Object.entries(LABELS).map(([key, labels]) => [key, { ...labels, ...SETTING_SPECS[key]! }]),
);

/** Labels for keys the page shows but has no spec of their own (leaves of a JSON parent, claude-manager's env vars). */
const LEAF_LABELS: Readonly<Record<string, string>> = {
  "statusLine.command": "Status line command",
  "statusLine.refreshInterval": "Status line refresh (seconds)",
  "statusLine.type": "Status line type",
  "env.ANTHROPIC_DEFAULT_OPUS_MODEL": "Model for Opus",
  "env.ANTHROPIC_DEFAULT_SONNET_MODEL": "Model for Sonnet",
  "env.ANTHROPIC_DEFAULT_HAIKU_MODEL": "Model for Haiku",
};

const labelAt = (key: string): string | undefined => LEAF_LABELS[key] ?? SETTINGS_CATALOG[key]?.label;
/** "refreshInterval" -> "refresh interval". */
const words = (part: string): string => part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();

/**
 * Human name of a key: its label, else the nearest labelled parent and the rest in words ("Status line · refresh interval").
 * An env var without a label keeps its own name.
 */
export function settingLabel(key: string): string {
  if (LEAF_LABELS[key]) return LEAF_LABELS[key];
  if (key.startsWith("env.")) return key.slice(4);
  const parts = key.split(".");
  for (let i = parts.length; i > 0; i--) {
    const label = labelAt(parts.slice(0, i).join("."));
    if (label) return [label, ...parts.slice(i).map(words)].join(" · ");
  }
  const text = parts.map(words).join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Plain labels of the values a key takes; the raw value only shows on hover. */
const OPTION_LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "permissions.defaultMode": {
    default: "Ask before risky actions", acceptEdits: "Accept file edits without asking", plan: "Plan only, change nothing", auto: "Let Claude decide what is safe",
    dontAsk: "Only tools you approved", bypassPermissions: "Skip all permission prompts", manual: "Ask every time",
  },
  effortLevel: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high" },
  autoUpdatesChannel: { latest: "Latest", stable: "Stable (about a week behind)" },
  theme: {
    auto: "Follows your system", dark: "Dark", light: "Light", "dark-daltonized": "Dark, color-blind friendly", "light-daltonized": "Light, color-blind friendly",
    "dark-ansi": "Dark, terminal colors", "light-ansi": "Light, terminal colors",
  },
};

/** The plain label of `value` for `key`, or null when it has none (the value is shown as it is). */
export const optionLabel = (key: string, value: unknown): string | null => (typeof value === "string" ? OPTION_LABELS[key]?.[value] ?? null : null);

/** Settings an owner may want even while unset; every other unset row folds into "More settings". */
export const COMMON_KEYS: readonly string[] = ["model", "theme", "language", "effortLevel"];

/** Keys Claude Code replaced: hidden while unset; when set they show this note and no switch. */
export const DEPRECATED: Readonly<Record<string, string>> = { includeCoAuthoredBy: "Deprecated: replaced by Commit attribution" };

/** What applies while nothing sets a key, when the docs give nothing more. */
export const CLAUDE_DEFAULT = "Claude Code's default";

/** A default value in plain words: "On by default", "Off by default" or "Latest (default)". */
function defaultValueText(key: string, value: unknown): string {
  if (typeof value === "boolean") return value ? "On by default" : "Off by default";
  return `${optionLabel(key, value) ?? String(value)} (default)`;
}

/** What applies while no file sets `key`: its default in plain words, the docs' note, or Claude Code's default. */
export function unsetText(key: string, spec: Pick<SettingSpec, "default" | "defaultNote"> | null): string {
  if (spec && spec.default !== null) return defaultValueText(key, spec.default);
  const note = spec?.defaultNote;
  return note ? note.charAt(0).toUpperCase() + note.slice(1) : CLAUDE_DEFAULT;
}

/** The default next to a set value, only when the value differs from it ("Off by default"); null otherwise. */
export function defaultHint(key: string, spec: Pick<SettingSpec, "default" | "defaultNote">, value?: unknown): string | null {
  if (spec.default === null || value === spec.default) return null;
  return defaultValueText(key, spec.default);
}

/** The catalog entry for `key` (or its nearest listed parent, keeping the parent's group); null when unknown. */
export function catalogEntry(key: string): (CatalogEntry & { exact: boolean }) | null {
  const parts = key.split(".");
  for (let i = parts.length; i > 0; i--) {
    const hit = SETTINGS_CATALOG[parts.slice(0, i).join(".")];
    if (hit) return { ...hit, exact: i === parts.length };
  }
  return null;
}

/** Group of `key`; unknown keys are "Other". */
export const groupOf = (key: string): SettingGroup => catalogEntry(key)?.group ?? "Other";

/** `items` bucketed by group in SETTING_GROUPS order; every group is present (maybe empty), input order kept inside. */
export function groupSettings<T extends { key: string }>(items: T[]): { group: SettingGroup; items: T[] }[] {
  return SETTING_GROUPS.map((group) => ({ group, items: items.filter((i) => groupOf(i.key) === group) }));
}
