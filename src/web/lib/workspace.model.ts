import type { RateLimitEvent } from "../../host/chat.events.ts";
import type { ToolCall } from "./managers.model.ts";
import type { ChatMeta } from "./workspace.meta.ts";
import type { PermissionMode } from "./workspace.client.ts";

// Pure copy and rules of the Workspace chat, kept apart from the components so they are testable without a DOM.

/** Greeting for the empty state by hour of day (0-23). */
export const greeting = (hour: number): string => (hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");

/** The three starter chips of an empty chat: a click fills the composer, it never sends. */
export const STARTERS = [
  { label: "Explain this project", prompt: "Explain what this project does and how it is organised, in plain language." },
  { label: "Find and fix a problem", prompt: "Look for problems in this project, tell me what you find, and fix the most important one." },
  { label: "Write something new", prompt: "Help me add a new feature. Ask me what it should do first." },
] as const;

/** Mode chip choices. `value` is what the permission-mode route takes. */
export const MODES: readonly { value: PermissionMode; label: string; hint: string }[] = [
  { value: "default", label: "Ask first", hint: "Asks before changing files or running commands" },
  { value: "acceptEdits", label: "Edit automatically", hint: "Changes files without asking; still asks before commands" },
  { value: "plan", label: "Plan only", hint: "Makes a plan and changes nothing until you approve" },
];
/** Modes the chat can be in but the GUI never offers: Claude Code's own settings (or the CLI) put it there. */
const OTHER_MODE_LABELS: Record<string, string> = {
  bypassPermissions: "Ask nothing (from your Claude Code settings)",
  dontAsk: "Never ask, skip what needs approval",
  auto: "Automatic",
};
/** What the Mode chip says. Always the real mode: no mode yet reads as the Claude Code setting, an unknown one as its raw name. */
export const modeLabel = (mode: string | null | undefined): string =>
  !mode ? "Your Claude Code setting" : MODES.find((m) => m.value === mode)?.label ?? OTHER_MODE_LABELS[mode] ?? mode;

/** Key of the model last picked in a project (localStorage), so a new chat there starts on it. */
export const lastModelKey = (rootId: string): string => `cm-workspace-model:${rootId}`;
/** The remembered model of a project; undefined when none or storage is unavailable. */
export function readLastModel(rootId: string, store: Pick<Storage, "getItem"> = localStorage): string | undefined {
  try { return store.getItem(lastModelKey(rootId)) || undefined; } catch { return undefined; }
}
/** Remembers (or with null forgets) the model picked in a project; storage failures only lose the memory. */
export function rememberModel(rootId: string, model: string | null, store: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  try { if (model) store.setItem(lastModelKey(rootId), model); else store.removeItem(lastModelKey(rootId)); } catch { /* private mode or quota: the pick just is not remembered */ }
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

type Rule = { match: (name: string) => boolean; say: (n: number, calls: ToolCall[]) => string };
const named = (...names: string[]) => (name: string) => names.includes(name);
const fileOf = (t: ToolCall) => { const i = t.input as { file_path?: unknown; path?: unknown } | null; return String(i?.file_path ?? i?.path ?? t.id); };
const RULES: Rule[] = [
  { match: named("Read", "NotebookRead"), say: (n) => `Read ${n} ${plural(n, "file", "files")}` },
  { match: named("Grep", "Glob", "LS"), say: () => "Searched the project" },
  { match: named("Edit", "MultiEdit", "Write", "NotebookEdit"), say: (_n, c) => { const k = new Set(c.map(fileOf)).size; return `Edited ${k} ${plural(k, "file", "files")}`; } },
  { match: named("Bash", "BashOutput", "KillShell"), say: (n) => (n === 1 ? "Ran a command" : `Ran ${n} commands`) },
  { match: named("WebSearch", "WebFetch"), say: () => "Looked something up online" },
  { match: named("Agent", "Task"), say: (n) => (n === 1 ? "Delegated a task" : `Delegated ${n} tasks`) },
  { match: named("TodoWrite"), say: () => "Updated the to-do list" },
];
const generic = (name: string) => `Used ${name.startsWith("mcp__") ? name.split("__").at(-1) : name}`;

/** Tool calls as one plain sentence: "Read 3 files, ran a command". Empty for none. */
export function toolSentence(tools: readonly ToolCall[]): string {
  const groups = new Map<string, ToolCall[]>();
  const order: string[] = [];
  for (const t of tools) {
    const rule = RULES.find((r) => r.match(t.name));
    const key = rule ? `r${RULES.indexOf(rule)}` : generic(t.name);
    if (!groups.has(key)) order.push(key);
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const parts = order.map((key) => {
    const calls = groups.get(key)!;
    return key.startsWith("r") ? RULES[Number(key.slice(1))]!.say(calls.length, calls) : key;
  });
  return parts.map((p, i) => (i === 0 ? p : p.charAt(0).toLowerCase() + p.slice(1))).join(", ");
}

/** "Thought for 4 s" label; under a second reads as "a moment". */
export const thoughtLabel = (ms: number): string => (ms < 1000 ? "Thought for a moment" : `Thought for ${Math.round(ms / 1000)}s`);

export interface SlashItem { name: string; kind: "command" | "skill" }

/** Commands first, then skills, de-duplicated, without a leading slash. `/clear` is always there: it starts a new chat. */
export function slashItems(meta: Pick<ChatMeta, "slashCommands" | "skills">): SlashItem[] {
  const seen = new Set<string>();
  const out: SlashItem[] = [];
  const add = (raw: string, kind: SlashItem["kind"]) => {
    const name = raw.replace(/^\//, "");
    if (name && !seen.has(name)) { seen.add(name); out.push({ name, kind }); }
  };
  add("clear", "command");
  meta.slashCommands.forEach((n) => add(n, "command"));
  meta.skills.forEach((n) => add(n, "skill"));
  return out;
}

/** The text after the leading `/` while the box holds only a slash word (no space yet); null when the menu should be closed. */
export const slashQuery = (text: string): string | null => (/^\/[^\s/]*$/.test(text) ? text.slice(1).toLowerCase() : null);

/** Items matching `query`: names starting with it first, then names containing it. */
export function filterSlash(items: readonly SlashItem[], query: string): SlashItem[] {
  const starts = items.filter((i) => i.name.toLowerCase().startsWith(query));
  return [...starts, ...items.filter((i) => !starts.includes(i) && i.name.toLowerCase().includes(query))];
}

/** The option the highlight moves to for an arrow key (wrapping at both ends); null for any other key. */
export function slashStep(key: string, active: number, count: number): number | null {
  if (count === 0 || (key !== "ArrowDown" && key !== "ArrowUp")) return null;
  return (active + (key === "ArrowDown" ? 1 : count - 1)) % count;
}

/** A start or send failure told apart by the host's structured code (`error.code`, `exit.problem`): the owner needs different help for each. */
export type Problem = "signed-out" | "missing" | "other";
export function classifyProblem(code: string | undefined): Problem {
  return code === "signed-out" ? "signed-out" : code === "claude-missing" ? "missing" : "other";
}

/** Usage share (0-100) from which the near-limit note shows. */
export const NEAR_LIMIT_PCT = 80;

/** The note for an account usage window close to its limit, or null. */
export function usageNote(r: RateLimitEvent | null): string | null {
  if (!r || r.usedPct === undefined || r.usedPct < NEAR_LIMIT_PCT) return null;
  const span = r.window === "five_hour" ? "5-hour" : r.window === "seven_day" ? "weekly" : r.window.replace(/_/g, " ");
  const at = r.resetsAt ? ` It resets at ${new Date(r.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : "";
  return r.usedPct >= 100 ? `You have reached your ${span} usage limit.${at}` : `You have used ${Math.round(r.usedPct)}% of your ${span} usage limit.${at}`;
}

/** Who answers: plain Claude, the manager preset, or a division (`division:<id>`). */
export type AgentKey = "claude" | "manager" | `division:${string}`;

/** The start-chat fields an agent choice stands for. Plain Claude is the host's "claude" agent: no `--agent`, so no manager prompt. */
export const startFields = (key: AgentKey): { agent?: string; division?: string } =>
  key === "claude" ? { agent: "claude" } : key === "manager" ? { agent: "manager" } : { division: key.slice("division:".length) };

/** The agent choice a running chat stands for. */
export const agentKeyOf = (m: { agent: string; division?: string }, divisions: readonly { id: string; name: string }[]): AgentKey => {
  const d = m.division ? divisions.find((x) => x.name === m.division) : undefined;
  return d ? `division:${d.id}` : m.agent === "manager" ? "manager" : "claude";
};
