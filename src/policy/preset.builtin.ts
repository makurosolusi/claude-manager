import type { PermissionMode, PresetDef, Protect } from "./policy.types.ts";

// The ready presets and the plain words for every mode; pure, shared by the server, the CLI and the page.
// Mode facts read 2026-11-30 from https://code.claude.com/docs/en/permission-modes and /settings.

/** The Claude Code setting a preset writes, in the user settings file only. */
export const MODE_KEY = "permissions.defaultMode";
export const MODES: readonly PermissionMode[] = ["auto", "default", "acceptEdits", "plan", "bypassPermissions", "dontAsk"];
/** Modes Claude Code ignores in a project's settings files. */
export const USER_ONLY_MODES: readonly PermissionMode[] = ["auto", "bypassPermissions"];
/** Since this version Auto is the built-in starting mode on every plan; before it, only on some plans. */
export const AUTO_BUILTIN_VERSION = "2.1.283";
/** Since this version auto mode needs no opt-in flag; an older Claude Code is given Manual instead. */
export const AUTO_MIN_VERSION = "2.1.111";
export const AUTO_ID = "auto";

/** The mode a settings value names (`manual` is an alias of `default`); undefined for anything else. */
export const modeOf = (v: unknown): PermissionMode | undefined =>
  v === "manual" ? "default" : (MODES as readonly unknown[]).includes(v) ? (v as PermissionMode) : undefined;

export interface ModeText { label: string; itself: string; asks: string; never: string }
export const MODE_TEXT: Record<PermissionMode, ModeText> = {
  auto: { label: "Auto", itself: "Everything, after a background safety check.", asks: "Only for your own ask rules, or when the check keeps blocking it.", never: "Run an action the check blocks." },
  default: { label: "Manual", itself: "Read files in your project.", asks: "Before edits and most commands.", never: "Edit a file you didn't approve." },
  acceptEdits: { label: "Accept edits", itself: "Read and edit files in your project, and simple file commands (mkdir, mv, cp, rm).", asks: "Before other commands and anything outside your project.", never: "Run other commands without asking." },
  plan: { label: "Plan", itself: "Read, explore and write a plan.", asks: "You to approve the plan. Commands may ask too.", never: "Edit your files before you approve the plan." },
  bypassPermissions: { label: "Skip permissions", itself: "Everything, at once.", asks: "Only for your own ask rules and for deleting critical folders.", never: "Check an action for safety first." },
  dontAsk: { label: "Don't ask", itself: "Read files in your project and use tools you allowed beforehand.", asks: "Nothing.", never: "Anything you did not allow beforehand; it is denied." },
};

/** The one risk sentence of skip permissions. */
export const SKIP_RISK = "Claude can change or delete anything your account can, and a malicious web page or file can steer it, with nothing stopping it first.";

export interface Builtin { id: string; name: string; mode: PermissionMode; bestFor: string }
export const BUILTINS: readonly Builtin[] = [
  { id: AUTO_ID, name: "Auto", mode: "auto", bestFor: "Best for most people: nothing to set up, few questions." },
  { id: "manual", name: "Manual", mode: "default", bestFor: "Best for sitting at the laptop and answering prompts." },
  { id: "accept-edits", name: "Accept edits", mode: "acceptEdits", bestFor: "Best for letting Claude edit while you approve commands." },
  { id: "plan", name: "Plan", mode: "plan", bestFor: "Best for when you only want a plan first." },
  { id: "skip", name: "Dangerously skip permissions", mode: "bypassPermissions", bestFor: "Best for speed when you know the risk, in a container or VM." },
];
export const builtin = (id: string): Builtin | undefined => BUILTINS.find((b) => b.id === id);
/** The settings a ready preset stands for: its mode, protection off, nothing set by hand. */
export const builtinDef = (b: Builtin): PresetDef => ({ mode: b.mode, protect: "off", overrides: {} });

const PROTECT_LINE: Record<Protect, string> = {
  off: "claude-manager asks and blocks nothing.",
  ask: "claude-manager asks you before push or release, folder delete, secret files and changes to this protection.",
  manager: "Workers need their manager's OK for push or release, folder delete and secret files; your own session asks you.",
};
/** What a preset does, in plain sentences; the custom editor shows it live. */
export function previewLines(d: PresetDef): string[] {
  const t = MODE_TEXT[d.mode];
  const n = Object.values(d.overrides).reduce((sum, cells) => sum + Object.keys(cells).length, 0);
  return [`By itself: ${t.itself}`, `Asks: ${t.asks}`, `Never: ${t.never}`, PROTECT_LINE[d.protect], ...(n ? [`${n} ${n === 1 ? "choice" : "choices"} set by hand.`] : [])];
}

export const NAME_MAX = 40;
export const NOTES_MAX = 500;
/** Why a custom preset's name can't be used; null when it can. `others` = the other custom names. */
export function nameProblem(name: string, others: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return "Give it a name.";
  if (n.length > NAME_MAX) return `Use at most ${NAME_MAX} characters.`;
  if (/\p{Cc}|\//u.test(n)) return "Use letters, numbers, spaces and punctuation, without a slash.";
  const taken = [...BUILTINS.flatMap((b) => [b.id, b.name]), ...others].some((o) => o.toLowerCase() === n.toLowerCase());
  return taken ? `"${n}" is already used. Choose another name.` : null;
}
