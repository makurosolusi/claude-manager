import type { PoolAgent } from "../../server/divisions.types.ts";
import type { Topic } from "../../board/board.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt, fmtUsd, plural } from "./format.ts";
import { messagesById, type ChatState, type ToolCall } from "./managers.model.ts";
import { stripTaskId } from "./task.title.ts";
import { roleName } from "./roles.words.ts";
import { andList, botLabel, personaFor, speakerName, type Speaker } from "./workspace.persona.ts";
import { botStateOf, delegationOf, workingNow } from "./workspace.team.ts";
import { knownTool } from "./tool.kinds.ts";

// Who did what in one reply, and what the team is doing right now: pure, from the chat state the page already holds
// (messages, tool calls, the host's worker list, the turn footers and the change history). Tested without a DOM.

const HOST_NOTE = "[claude-manager]";

const SAY = words(
  {
    delegated: (who: string, to: string) => `${who} delegated to ${to}`, direct: (who: string) => `${who} answered directly`,
    working: (name: string) => `${name} is working`, stopped: (name: string) => `${name} stopped`, problem: (name: string) => `${name} ran into a problem`, finished: (name: string) => `${name} finished`,
    waiting: (n: number) => `Waiting on ${plural(n, "helper")}`, starting: "Getting started", using: (tool: string) => `Using ${tool}`,
    reading: "Reading files", editing: "Editing files", running: "Running commands", searching: "Searching the project", online: "Looking things up online", planning: "Updating its plan", handing: "Handing off a task",
    sending: "Sending a message", noting: "Checking its notes", speaking: "Speaking", tooling: "Using a tool", looking: "Looking something up",
    done: "Done", checking: "Checking results", planningNow: "Planning…", bots: (n: number) => plural(n, "bot"), directly: "Answered directly",
    followUp: (bot: string) => `Ask the ${bot} agent to follow up on your last answer: `,
  },
  {
    delegated: (who, to) => `${who} menyerahkan ke ${to}`, direct: (who) => `${who} menjawab langsung`,
    working: (name) => `${name} sedang bekerja`, stopped: (name) => `${name} berhenti`, problem: (name) => `${name} menemui masalah`, finished: (name) => `${name} selesai`,
    waiting: (n) => `Menunggu ${fmtInt(n)} helper`, starting: "Mulai bekerja", using: (tool) => `Memakai ${tool}`,
    reading: "Membaca file", editing: "Mengubah file", running: "Menjalankan perintah", searching: "Mencari di proyek", online: "Mencari di internet", planning: "Memperbarui rencananya", handing: "Menyerahkan tugas",
    sending: "Mengirim pesan", noting: "Membuka catatan", speaking: "Berbicara", tooling: "Memakai tool", looking: "Mencari sesuatu",
    done: "Selesai", checking: "Memeriksa hasil", planningNow: "Merencanakan…", bots: (n) => `${fmtInt(n)} bot`, directly: "Dijawab langsung",
    followUp: (bot) => `Minta agent ${bot} menindaklanjuti jawaban terakhir Anda: `,
  },
);

/** One reply: the owner message that started it (null before the first) and its assistant message ids, in order. */
export interface Reply { user: string | null; ids: string[] }

/** The chat cut into replies at each owner message (host notes do not start a reply); live messages or transcript items. */
export function repliesOf(messages: readonly { id: string; role: string; text: string; own?: true }[]): Reply[] {
  const out: Reply[] = [];
  let cur: Reply | null = null;
  for (const m of messages) {
    if (m.role === "user" && (m.own || !m.text.startsWith(HOST_NOTE))) out.push((cur = { user: m.id, ids: [] }));
    else if (m.role === "assistant") (cur ??= out[out.push({ user: null, ids: [] }) - 1]!).ids.push(m.id);
  }
  return out;
}

/** Every tool call of a reply, in stream order. */
export function callsOf(reply: Pick<Reply, "ids">, chat: Pick<ChatState, "messages" | "tools">): ToolCall[] {
  const messages = messagesById(chat.messages);
  return reply.ids.flatMap((id) => messages.get(id)?.toolIds ?? []).flatMap((t) => (chat.tools[t] ? [chat.tools[t]!] : []));
}

/** The bots a reply handed work to (sub-agent types, first call first, each once). */
export const botNamesOf = (calls: readonly ToolCall[]): string[] => [...new Set(calls.flatMap((c) => delegationOf(c)?.bot ?? []))];

/** "Max delegated to Cody (coder) and Tess (tester)"; a team manager alone "answered directly"; plain Claude says nothing. */
export function attributionOf(speaker: Speaker, bots: readonly string[], pool: readonly PoolAgent[] = []): string | null {
  if (bots.length) return SAY().delegated(speakerName(speaker), andList(bots.map((b) => botLabel(b, pool))));
  return speaker.manager ? SAY().direct(speakerName(speaker)) : null;
}

/** The workers the calls started, matched by the Agent call id. */
export const workersOf = (calls: readonly ToolCall[], workers: readonly WorkerView[] | null): WorkerView[] =>
  (workers ?? []).filter((w) => w.toolUseId && calls.some((c) => c.id === w.toolUseId));

/** How a turn ended: finished, stopped by the owner, or ended in an error. */
export type Outcome = "done" | "stopped" | "failed";
/** What the manager is doing (or how its last turn ended), as its face and the strip show it. */
export type Mood = "planning" | "waiting" | "checking" | Outcome;

/** How the last turn ended; null when this page did not see it end (a reload), so nothing claims it went well. */
export function outcomeOf(t: { ms?: number; isError?: boolean }, stopped: boolean, errored: boolean): Outcome | null {
  if (stopped) return "stopped";
  if (t.isError || errored) return "failed";
  return t.ms === undefined ? null : "done";
}

/** What the screen reader hears: the turn starting, the first "Waiting on N helpers" of it, and how it ended; null for nothing. */
export interface TurnSignal { live: boolean; waiting: number; outcome: Outcome | null }
export function announcement(name: string, prev: TurnSignal, next: TurnSignal, waited: boolean): string | null {
  const t = SAY();
  if (next.live && !prev.live) return t.working(name);
  if (!next.live && prev.live) return next.outcome === "stopped" ? t.stopped(name) : next.outcome === "failed" ? t.problem(name) : t.finished(name);
  return next.live && next.waiting > 0 && !waited ? t.waiting(next.waiting) : null;
}

/** A bot at work, as the strip shows it. */
export interface ActiveBot { taskId: string; name: string; nickname: string; step: string; since: string; toolUseId?: string; task?: string; /** Its last tool, for the picture on its face. */ tool?: string | null }

const STEP: [string[], "reading" | "editing" | "running" | "searching" | "online" | "planning" | "handing"][] = [
  [["Read", "NotebookRead"], "reading"], [["Edit", "MultiEdit", "Write", "NotebookEdit"], "editing"],
  [["Bash", "BashOutput", "KillShell"], "running"], [["Grep", "Glob", "LS"], "searching"],
  [["WebSearch", "WebFetch"], "online"], [["TodoWrite", "TaskCreate", "TaskUpdate"], "planning"],
  [["Agent", "Task"], "handing"],
];
/** The words of a tool the table knows (tool.kinds.ts) but STEP does not name, by its activity. */
const ACT_STEP = { run: "running", look: "looking", web: "online", plan: "planning", send: "sending", brain: "noting", speak: "speaking", tool: "tooling" } as const;

/** A worker's last tool in plain words ("Reading files"); no tool yet is "Getting started". */
export function stepWords(tool: string | null | undefined): string {
  const t = SAY();
  if (!tool) return t.starting;
  const act = knownTool(tool)?.act;
  const step = STEP.find(([names]) => names.includes(tool))?.[1] ?? (act && act in ACT_STEP ? ACT_STEP[act as keyof typeof ACT_STEP] : undefined);
  return step ? t[step] : t.using(tool.startsWith("mcp__") ? tool.split("__").at(-1)! : tool);
}

/** The live strip: the manager's mood and words, and each working bot. `turnWorkers` are the current reply's. */
export function activityOf(running: boolean, workers: readonly WorkerView[] | null, turnWorkers: readonly WorkerView[], pool: readonly PoolAgent[] = [], groups: readonly { parentToolUseId: string; lastTool?: string }[] = []): { mood: Mood; label: string; bots: ActiveBot[] } {
  const now = workingNow(workers);
  // The live step comes from the worker's own events when the page saw them; the host's list is as of its last refetch.
  const tool = (w: WorkerView) => groups.find((g) => g.parentToolUseId === w.toolUseId)?.lastTool ?? w.lastTool;
  const bots = now.map((w) => ({ taskId: w.taskId, name: w.type, nickname: roleName(w.type, pool), step: stepWords(tool(w)), tool: tool(w), since: w.startedAt,toolUseId: w.toolUseId, ...(w.description ? { task: w.description } : {}) }));
  const t = SAY();
  if (now.length) return { mood: "waiting", label: t.waiting(now.length), bots };
  if (!running) return { mood: "done", label: t.done, bots };
  const handedBack = turnWorkers.some((w) => botStateOf(w.status) === "done");
  return handedBack ? { mood: "checking", label: t.checking, bots } : { mood: "planning", label: t.planningNow, bots };
}

/** How long a reply took: the turn itself, or from its first bot's start to its last bot's end when that ran longer. */
export function spanOf(turnMs: number | undefined, turnWorkers: readonly WorkerView[]): number | undefined {
  const starts = turnWorkers.map((w) => Date.parse(w.startedAt));
  const ends = turnWorkers.flatMap((w) => (w.endedAt ? [Date.parse(w.endedAt)] : []));
  const bots = starts.length && ends.length ? Math.max(...ends) - Math.min(...starts) : 0;
  const best = Math.max(turnMs ?? 0, bots);
  return best > 0 ? best : turnMs;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** A span to the second: "12s", "4m 12s", "1h 05m". */
export function fmtSpan(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 60) return SPAN().secs(s);
  if (s < 3600) return SPAN().mins(Math.floor(s / 60), pad(s % 60));
  return SPAN().hours(Math.floor(s / 3600), pad(Math.floor((s % 3600) / 60)));
}
const SPAN = words(
  { secs: (s: number) => `${s}s`, mins: (m: number, s: string) => `${m}m ${s}s`, hours: (h: number, m: string) => `${h}h ${m}m` },
  { secs: (s) => `${s} dtk`, mins: (m, s) => `${m} mnt ${s} dtk`, hours: (h, m) => `${fmtInt(h)} jam ${m} mnt` },
);

/** "3 bots · 4m 12s · $0.38" once a turn ends; parts the host did not report are left out. */
export function summaryOf(bots: number, ms: number | undefined, costUsd: number | undefined): string {
  return [bots ? SAY().bots(bots) : SAY().directly,ms !== undefined ? fmtSpan(ms) : "", costUsd ? fmtUsd(costUsd) : ""].filter(Boolean).join(" · ");
}

/** The worker's own change entry (the host files it as `task:<taskId>`). */
export const changesOfWorker = (w: Pick<WorkerView, "taskId">, entries: readonly ChangeEntry[]): ChangeEntry | undefined => entries.find((e) => e.id === `task:${w.taskId}`);

/** How one bot's job in a reply ended: ok, failed, retried (failed, then the same bot finished the same task) or stopped. */
export type RecapOutcome = "ok" | "failed" | "retried" | "stopped";
/** One item of the team recap: who, what task, the request it was for, how it ended and how many files it wrote; `taskId` opens that worker. */
export interface RecapItem { taskId: string; role: string; nick: string; task: string; topic?: Topic; outcome: RecapOutcome; files: number }

const RECAP_OUTCOME = { done: "ok", failed: "failed", stopped: "stopped" } as const;

/**
 * The end-of-turn recap, one item per finished worker (a worker listed twice counts once); bots still working are left out.
 * `topicOf`: the request a worker's call is about.
 * A bot that failed and then finished the same task (same type and description) is one "retried" item pointing at the run that finished.
 */
export function recapOf(turnWorkers: readonly WorkerView[], entries: readonly ChangeEntry[], pool: readonly PoolAgent[] = [], topicOf?: (call: string) => Topic | undefined): RecapItem[] {
  const out: RecapItem[] = [];
  const failedAt = new Map<string, number>();
  const unique = [...new Map(turnWorkers.map((x) => [x.taskId, x])).values()].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  for (const w of unique) {
    const state = botStateOf(w.status);
    if (state !== "done" && state !== "failed" && state !== "stopped") continue;
    const key = `${w.type}\u0000${w.description}`;
    const topic = w.toolUseId ? topicOf?.(w.toolUseId) : undefined;
    const item: RecapItem = { taskId: w.taskId, role: w.type, nick: personaFor(w.type, pool).nickname, task: stripTaskId(w.description), ...(topic && { topic }), outcome: RECAP_OUTCOME[state], files: changesOfWorker(w, entries)?.files.length ?? 0 };
    const failed = failedAt.get(key);
    if (state === "done" && failed !== undefined) {
      out[failed] = { ...item, outcome: "retried" };
      failedAt.delete(key);
    } else if (state === "failed" && failed !== undefined) out[failed] = item; // failed again: still one item, now the newest run
    else if (state === "failed") failedAt.set(key, out.push(item) - 1);
    else out.push(item);
  }
  return out;
}

/** Tool names a reply used with their counts, most used first (the footer's icons). Delegations are counted as Agent. */
export function toolTally(calls: readonly ToolCall[]): { name: string; count: number }[] {
  const n = new Map<string, number>();
  for (const c of calls) n.set(c.name === "Task" ? "Agent" : c.name, (n.get(c.name === "Task" ? "Agent" : c.name) ?? 0) + 1);
  return [...n].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

/** Composer text that asks one bot to pick up the last answer (the manager hands it straight over). */
export const followUp = (bot: string): string => SAY().followUp(bot);

/** A reply's turns added up (a team reply often ends in more than one turn: the owner's, then one per bot handing back). */
export function totalsOf(footers: readonly { afterId: string | null; costUsd: number; durationMs: number; isError?: boolean }[], ids: readonly string[]): { ms?: number; costUsd?: number; isError?: boolean } {
  const mine = footers.filter((f) => f.afterId !== null && ids.includes(f.afterId));
  if (mine.length === 0) return {};
  return { ms: mine.reduce((n, f) => n + f.durationMs, 0), costUsd: mine.reduce((n, f) => n + f.costUsd, 0), isError: mine.some((f) => f.isError) };
}

/** Strip bots with a card to jump to: a terminal chat's worker has no call id, so its earlier hand-off card stands in. */
export function withAnchors(bots: readonly ActiveBot[], cards: ReadonlyMap<string, { call: { id: string }; worker?: { taskId: string } }>): ActiveBot[] {
  return bots.map((b) => {
    if (b.toolUseId) return b;
    const id = [...cards.values()].find((c) => c.worker?.taskId === b.taskId)?.call.id;
    return id ? { ...b, toolUseId: id } : b;
  });
}
