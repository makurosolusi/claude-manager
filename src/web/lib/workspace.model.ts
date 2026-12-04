import { DIVISION_MANAGER_SUFFIX } from "../../config/config.divisions.ts";
import type { RateLimitEvent } from "../../host/chat.events.ts";
import type { ChatMessage, ToolCall } from "./managers.model.ts";
import type { ChatMeta } from "./workspace.meta.ts";
import type { PermissionMode } from "./workspace.client.ts";

// Pure copy and rules of the Workspace chat, kept apart from the components so they are testable without a DOM.

/** Greeting for the empty state by hour of day (0-23). */
export const greeting = (hour: number): string => (hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");

/** The three starter chips of an empty chat: a click fills the composer, it never sends. */
export const STARTERS = [
  { label: "Explain this project", prompt: "Explain what this project does and how it is organised, in plain language." },
  { label: "Find and fix a bug", prompt: "Look for bugs in this project, tell me what you find, and fix the most important one." },
  { label: "Write tests", prompt: "Find the most important code without tests and write tests for it with the project's test runner." },
] as const;

/** Mode chip choices: every Claude Code permission mode. `value` is what the permission-mode route takes. */
export const MODES: readonly { value: PermissionMode; label: string; hint: string; risky?: true }[] = [
  { value: "default", label: "Ask first", hint: "Asks before changing files or running commands" },
  { value: "acceptEdits", label: "Edit automatically", hint: "Changes files without asking; still asks before commands" },
  { value: "plan", label: "Plan only", hint: "Makes a plan and changes nothing until you approve" },
  { value: "auto", label: "Auto", hint: "Claude Code checks each step and asks only for risky ones" },
  { value: "dontAsk", label: "Don't ask", hint: "Never asks; anything not already allowed is skipped", risky: true },
  { value: "bypassPermissions", label: "Bypass permissions", hint: "Never asks and runs everything, commands included. Use only in a sandbox or VM", risky: true },
];
/** What the Mode chip says. Always the real mode: no mode yet reads as the Claude Code setting, an unknown one as its raw name. */
export const modeLabel = (mode: string | null | undefined): string => (!mode ? "Your Claude Code setting" : MODES.find((m) => m.value === mode)?.label ?? mode);

/** Short chip label of a mode ("Ask", "Auto-edit"…); the menu keeps the long `modeLabel`. */
const MODE_SHORT: Record<string, string> = { default: "Ask", acceptEdits: "Auto-edit", plan: "Plan", bypassPermissions: "Bypass", dontAsk: "Don't ask", auto: "Auto" };
export const modeShort = (mode: string | null | undefined): string => (!mode ? "Default mode" : MODE_SHORT[mode] ?? mode);
/** Modes where Claude acts without asking: the chip shows them in the warning colour. */
export const riskyMode = (mode: string | null | undefined): boolean => MODES.some((m) => m.value === mode && m.risky);

/** Short model name for a chip: "claude-sonnet-4-6" → "Sonnet 4.6", an alias → its family; unset → "Default model". */
export function modelShort(model: string | undefined): string {
  if (!model) return "Default model";
  const m = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d{1,2}))?(?:-(\d{1,2}))?(?:-|$|\[)/i.exec(model);
  if (!m) return model.replace(/^claude-/, "");
  const name = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase();
  return m[2] ? `${name} ${m[2]}${m[3] ? `.${m[3]}` : ""}` : name;
}

/** Recents date groups, newest first. */
export const RECENT_GROUPS = ["Today", "Yesterday", "Previous 7 days", "Older"] as const;
export type RecentGroup = (typeof RECENT_GROUPS)[number];
const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
/** Which Recents group a time falls in, by local calendar day; no time reads as Older. */
export function recentGroup(iso: string | null | undefined, now: Date): RecentGroup {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return "Older";
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t >= today) return "Today";
  if (t >= today - DAY_MS) return "Yesterday";
  return t >= today - WEEK_DAYS * DAY_MS ? "Previous 7 days" : "Older";
}
/** Items split into the Recents groups (empty groups left out), order kept within each. */
export function groupRecents<T>(items: readonly T[], timeOf: (item: T) => string | null | undefined, now: Date): { group: RecentGroup; items: T[] }[] {
  return RECENT_GROUPS.map((group) => ({ group, items: items.filter((i) => recentGroup(timeOf(i), now) === group) })).filter((g) => g.items.length > 0);
}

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

/** Key of the agent last picked in a project (localStorage), so a new chat there starts with it. */
export const lastAgentKey = (rootId: string): string => `cm-workspace-agent:${rootId}`;
/** The remembered agent of a project; undefined when none, unreadable or not an agent key. */
export function readLastAgent(rootId: string, store: Pick<Storage, "getItem"> = localStorage): AgentKey | undefined {
  try { const v = store.getItem(lastAgentKey(rootId)); return isAgentKey(v) ? v : undefined; } catch { return undefined; }
}
/** Remembers the agent picked in a project (plain Claude is the default, so it is forgotten); storage failures only lose the memory. */
export function rememberAgent(rootId: string, key: AgentKey, store: Pick<Storage, "setItem" | "removeItem"> = localStorage): void {
  try { if (key === "claude") store.removeItem(lastAgentKey(rootId)); else store.setItem(lastAgentKey(rootId), key); } catch { /* private mode or quota: the pick just is not remembered */ }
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

/** One piece of a reply: text, or the tool calls made at that point. */
export type ReplySegment = { kind: "text"; text: string } | { kind: "tools"; ids: string[] };
/** A reply in stream order: text, the calls made after it, then the text after them (by `toolAt`; without it, calls first as before). */
export function replySegments(m: Pick<ChatMessage, "text" | "toolIds" | "toolAt">): ReplySegment[] {
  const at = (id: string) => m.toolAt?.[id] ?? 0;
  const out: ReplySegment[] = [];
  const text = (from: number, to?: number) => { const t = m.text.slice(from, to).trim(); if (t) out.push({ kind: "text", text: t }); };
  let from = 0;
  for (const cut of [...new Set(m.toolIds.map(at))].sort((a, b) => a - b)) {
    text(from, cut);
    out.push({ kind: "tools", ids: m.toolIds.filter((id) => at(id) === cut) });
    from = cut;
  }
  text(from);
  return out;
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

/** True for "claude", "manager" or "division:<id>". */
export const isAgentKey = (v: string | null | undefined): v is AgentKey => v === "claude" || v === "manager" || (!!v && /^division:[a-z][a-z0-9-]*$/.test(v));

/**
 * The agent choice a running chat stands for. A division chat runs as `<id>-manager` (the host resolves `start { division }` to
 * that agent); the per-chat status record carries only `agent`, never the `division` name the list route adds, so both are read.
 */
export const agentKeyOf = (m: { agent: string; division?: string }, divisions: readonly { id: string; name: string }[]): AgentKey => {
  const d = divisions.find((x) => m.agent === `${x.id}${DIVISION_MANAGER_SUFFIX}`) ?? (m.division ? divisions.find((x) => x.name === m.division) : undefined);
  return d ? `division:${d.id}` : m.agent === "manager" ? "manager" : "claude";
};

/** The strip of a chat the idle reaper paused (`suspended`, reason `reaped`); null for any other chat. A send wakes it. */
export function pausedNote(m: { status: string; exit: { reason: string } | null }, sending: boolean): string | null {
  if (m.status !== "suspended" || m.exit?.reason !== "reaped") return null;
  return sending ? "Picking up where you left off…" : "Paused to free up room. Send a message and Claude picks up where you left off.";
}
