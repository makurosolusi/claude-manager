import { DIVISION_MANAGER_SUFFIX } from "../../config/config.divisions.ts";
import type { RateLimitEvent } from "../../host/chat.events.ts";
import type { ChatMessage, ToolCall } from "./managers.model.ts";
import type { PermissionMode } from "./workspace.client.ts";
import { fmtInt } from "./format.ts";
import { RESTART_SAY } from "./host.words.ts";
import { words } from "../../lang/lang.ts";

// Pure copy and rules of the Workspace chat, kept apart from the components so they are testable without a DOM.

const SAY = words(
  {
    late: "Working late", morning: "Good morning", afternoon: "Good afternoon", evening: "Good evening",
    explain: "Explain this project", explainPrompt: "Explain what this project does and how it is organised, in plain language.",
    bug: "Find and fix a bug", bugPrompt: "Look for bugs in this project, tell me what you find, and fix the most important one.",
    tests: "Write tests", testsPrompt: "Find the most important code without tests and write tests for it with the project's test runner.",
    askFirst: "Ask first", askFirstHint: "Asks before changing files or running commands", edits: "Edit without asking", editsHint: "Changes files by itself; still asks before commands",
    plan: "Plan only", planHint: "Makes a plan and changes nothing until you approve", risky: "Ask when risky", riskyHint: "Claude Code checks each step and asks only for risky ones",
    allowed: "Only what's allowed", allowedHint: "Never asks; anything not already allowed is skipped", bypass: "Don't ask", bypassHint: "Never asks; runs commands and changes files by itself",
    standard: "Default", options: "Options",
    guardDelete: "Deleting critical folders, and anything you made an ask rule for, still asks you.", guardPeople: "Your private chats with people stay closed to every agent.",
    guardRemote: "While it answers another device, it can only write messages.", guardPush: "Pushes, folder deletes and secret files ask you only when Protection is on. Off, they are only recorded.",
    notASandbox: "This is not a sandbox: Claude can change or delete anything your account can. For work you don't trust, use a container or VM you can throw away.",
    read: (n: number) => `Read ${n} ${plural(n, "file", "files")}`, searched: "Searched the project", edited: (n: number) => `Edited ${n} ${plural(n, "file", "files")}`,
    ran: (n: number) => (n === 1 ? "Ran a command" : `Ran ${n} commands`), online: "Looked something up online", delegated: (n: number) => (n === 1 ? "Delegated a task" : `Delegated ${n} tasks`),
    todo: "Updated the to-do list", used: (name: string) => `Used ${name}`, moment: "Thought for a moment", thought: (s: number) => `Thought for ${s}s`,
    fiveHour: "5-hour", weekly: "weekly", resets: (at: string) => ` It resets at ${at}.`,
    reached: (span: string, at: string) => `You have reached your ${span} usage limit.${at}`, share: (pct: number, span: string, at: string) => `You have used ${pct}% of your ${span} usage limit.${at}`,
    terminal: "Running in a terminal. Watch it here; reply there.", picking: "Picking up where you left off…", freed: "Paused to free up room. Send a message and Claude picks up where you left off.",
  },
  {
    late: "Masih bekerja sampai larut", morning: "Selamat pagi", afternoon: "Selamat siang", evening: "Selamat malam",
    explain: "Jelaskan proyek ini", explainPrompt: "Jelaskan apa yang dilakukan proyek ini dan bagaimana susunannya, dengan bahasa sederhana.",
    bug: "Cari dan perbaiki bug", bugPrompt: "Cari bug di proyek ini, beri tahu saya temuannya, dan perbaiki yang paling penting.",
    tests: "Tulis test", testsPrompt: "Cari kode terpenting yang belum punya test lalu tulis test-nya dengan test runner proyek ini.",
    askFirst: "Tanya dulu", askFirstHint: "Bertanya sebelum mengubah file atau menjalankan perintah", edits: "Ubah tanpa bertanya", editsHint: "Mengubah file sendiri; tetap bertanya sebelum menjalankan perintah",
    plan: "Rencana saja", planHint: "Membuat rencana dan tidak mengubah apa pun sampai Anda setuju", risky: "Tanya bila berisiko", riskyHint: "Claude Code memeriksa tiap langkah dan hanya bertanya untuk yang berisiko",
    allowed: "Hanya yang diizinkan", allowedHint: "Tidak pernah bertanya; yang belum diizinkan dilewati", bypass: "Tanpa bertanya", bypassHint: "Tidak pernah bertanya; menjalankan perintah dan mengubah file sendiri",
    standard: "Bawaan", options: "Opsi",
    guardDelete: "Menghapus folder penting, dan apa pun yang Anda beri aturan tanya, tetap ditanyakan.", guardPeople: "Chat pribadi Anda dengan orang tetap tertutup bagi semua agent.",
    guardRemote: "Saat menjawab perangkat lain, ia hanya bisa menulis pesan.", guardPush: "Push, penghapusan folder, dan file rahasia hanya ditanyakan bila Proteksi aktif. Bila mati, hanya dicatat.",
    notASandbox: "Ini bukan sandbox: Claude bisa mengubah atau menghapus apa pun yang bisa diubah akun Anda. Untuk pekerjaan yang tidak Anda percaya, pakai container atau VM yang bisa dibuang.",
    read: (n) => `Membaca ${fmtInt(n)} file`, searched: "Mencari di proyek", edited: (n) => `Mengubah ${fmtInt(n)} file`,
    ran: (n) => `Menjalankan ${fmtInt(n)} perintah`, online: "Mencari sesuatu di internet", delegated: (n) => `Menyerahkan ${fmtInt(n)} tugas`,
    todo: "Memperbarui daftar kerja", used: (name) => `Memakai ${name}`, moment: "Berpikir sebentar", thought: (s) => `Berpikir selama ${fmtInt(s)} dtk`,
    fiveHour: "5 jam", weekly: "mingguan", resets: (at) => ` Reset pukul ${at}.`,
    reached: (span, at) => `Batas pemakaian ${span} Anda sudah tercapai.${at}`, share: (pct, span, at) => `Anda sudah memakai ${pct}% batas pemakaian ${span}.${at}`,
    terminal: "Berjalan di terminal. Pantau di sini; balas di sana.", picking: "Melanjutkan dari yang terakhir…", freed: "Dijeda untuk memberi ruang. Kirim pesan dan Claude lanjut dari yang terakhir.",
  },
);
type Said = ReturnType<typeof SAY>;
type TextKey = { [K in keyof Said]: Said[K] extends string ? K : never }[keyof Said];

/** Greeting for the empty state by hour of day (0-23). */
export const greeting = (hour: number): string => SAY()[hour < 5 ? "late" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"];

/** A starter whose words are in the language of the page when they are read. */
const starter = (label: TextKey, prompt: TextKey) => ({ get label() { return SAY()[label]; }, get prompt() { return SAY()[prompt]; } });
/** The three starter chips of an empty chat: a click fills the composer, it never sends. */
export const STARTERS = [starter("explain", "explainPrompt"), starter("bug", "bugPrompt"), starter("tests", "testsPrompt")] as const;

const mode = (value: PermissionMode, label: TextKey, hint: TextKey) => ({ value, get label() { return SAY()[label]; }, get hint() { return SAY()[hint]; } });
/** Mode choices: every Claude Code permission mode under a plain name. `value` is what the permission-mode route takes. */
export const MODES: readonly { value: PermissionMode; label: string; hint: string }[] = [
  mode("default", "askFirst", "askFirstHint"), mode("acceptEdits", "edits", "editsHint"), mode("plan", "plan", "planHint"),
  mode("auto", "risky", "riskyHint"), mode("dontAsk", "allowed", "allowedHint"), mode("bypassPermissions", "bypass", "bypassHint"),
];
/** The name of a mode; an unknown one keeps its raw name, and one that can't be told yet is "Default". */
export const modeLabel = (mode: string | null | undefined): string => (!mode ? SAY().standard : MODES.find((m) => m.value === mode)?.label ?? mode);

/** What still holds in "Don't ask" (docs/policy.md; MODE_TEXT.bypassPermissions in policy/preset.builtin.ts). */
const GUARDED: readonly TextKey[] = ["guardDelete", "guardPeople", "guardRemote", "guardPush"];
export const STILL_GUARDED: readonly string[] = Object.defineProperties(new Array<string>(GUARDED.length), Object.fromEntries(GUARDED.map((key, i) => [i, { enumerable: true, get: () => SAY()[key] }])));
/** The other side of "Don't ask", for its details and its confirm. */
export const notASandbox = (): string => SAY().notASandbox;

/** The words of the phone's one Options button: the role when it is not the usual one, then the model family and the mode, as far as they are known. */
export function optionsWords(o: { role: string; usualRole: boolean; model: string | undefined; mode: string | null }): { role: string; state: string } {
  const state = [o.model && modelShort(o.model).replace(/ [\d.]+$/, ""), o.mode && modeLabel(o.mode)].filter(Boolean).join(" · ");
  return { role: o.usualRole ? "" : o.role, state: state || SAY().options };
}

/** Short model name: "claude-sonnet-4-6" → "Sonnet 4.6", an alias → its family; not known → "Default". */
export function modelShort(model: string | undefined): string {
  if (!model) return SAY().standard;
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
export function readLastModel(rootId: string, store?: Pick<Storage, "getItem">): string | undefined {
  try { return (store ?? localStorage).getItem(lastModelKey(rootId)) || undefined; } catch { return undefined; }
}
/** Remembers (or with null forgets) the model picked in a project; storage failures only lose the memory. */
export function rememberModel(rootId: string, model: string | null, store?: Pick<Storage, "setItem" | "removeItem">): void {
  try { if (model) (store ?? localStorage).setItem(lastModelKey(rootId), model); else (store ?? localStorage).removeItem(lastModelKey(rootId)); } catch { /* private mode or quota: the pick just is not remembered */ }
}

/** Key of the agent last picked in a project (localStorage), so a new chat there starts with it. */
export const lastAgentKey = (rootId: string): string => `cm-workspace-agent:${rootId}`;
/** The remembered agent of a project; undefined when none, unreadable or not an agent key. */
export function readLastAgent(rootId: string, store?: Pick<Storage, "getItem">): AgentKey | undefined {
  try { const v = (store ?? localStorage).getItem(lastAgentKey(rootId)); return isAgentKey(v) ? v : undefined; } catch { return undefined; }
}
/** Remembers the agent the owner explicitly picked in a project, plain Claude included (only a pick stores it); storage failures only lose the memory. */
export function rememberAgent(rootId: string, key: AgentKey, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(lastAgentKey(rootId), key); } catch { /* private mode or quota: the pick just is not remembered */ }
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

type Rule = { match: (name: string) => boolean; say: (n: number, calls: ToolCall[]) => string };
const named = (...names: string[]) => (name: string) => names.includes(name);
const fileOf = (t: ToolCall) => { const i = t.input as { file_path?: unknown; path?: unknown } | null; return String(i?.file_path ?? i?.path ?? t.id); };
const RULES: Rule[] = [
  { match: named("Read", "NotebookRead"), say: (n) => SAY().read(n) },
  { match: named("Grep", "Glob", "LS"), say: () => SAY().searched },
  { match: named("Edit", "MultiEdit", "Write", "NotebookEdit"), say: (_n, c) => SAY().edited(new Set(c.map(fileOf)).size) },
  { match: named("Bash", "BashOutput", "KillShell"), say: (n) => SAY().ran(n) },
  { match: named("WebSearch", "WebFetch"), say: () => SAY().online },
  { match: named("Agent", "Task"), say: (n) => SAY().delegated(n) },
  { match: named("TodoWrite"), say: () => SAY().todo },
];
const generic = (name: string) => SAY().used((name.startsWith("mcp__") ? name.split("__").at(-1) : name) ?? name);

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
export const thoughtLabel = (ms: number): string => (ms < 1000 ? SAY().moment : SAY().thought(Math.round(ms / 1000)));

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
  const t = SAY();
  const span = r.window === "five_hour" ? t.fiveHour : r.window === "seven_day" ? t.weekly : r.window.replace(/_/g, " ");
  const at = r.resetsAt ? t.resets(new Date(r.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) : "";
  return r.usedPct >= 100 ? t.reached(span, at) : t.share(Math.round(r.usedPct), span, at);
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
  if (d) return `division:${d.id}`;
  // Divisions not loaded yet: the agent name still says which team it is, so a team chat never reads as plain Claude.
  const own = m.agent.endsWith(DIVISION_MANAGER_SUFFIX) ? `division:${m.agent.slice(0, -DIVISION_MANAGER_SUFFIX.length)}` : null;
  return isAgentKey(own) ? own : m.agent === "manager" ? "manager" : "claude";
};

/** True when the paused strip can offer Resume: the chat is paused by the reaper or a restart, not held by a terminal and not already waking for a send. */
export const pausedResumable = (m: Parameters<typeof pausedNote>[0], sending: boolean): boolean => pausedNote(m, sending) !== null && !m.outside && !sending;

/** The strip of a chat paused by the idle reaper or an engine restart, or held by a terminal; null for any other chat (the budget's has its own, budget.stop.ts). A send wakes it. */
export function pausedNote(m: { status: string; exit: { reason: string } | null; outside?: unknown }, sending: boolean): string | null {
  // Another process holds the session (the owner resumed it in a terminal): it is running, not paused.
  if (m.outside) return SAY().terminal;
  if (m.status !== "suspended" || (m.exit?.reason !== "reaped" && m.exit?.reason !== "host-restart")) return null;
  if (sending) return SAY().picking;
  return m.exit?.reason === "host-restart" ? RESTART_SAY().stopped : SAY().freed;
}
