import type { WorkerView } from "../../host/workers.types.ts";
import { parsePeer, type PeerMessage } from "../../managers/peer.message.ts";
import { fmtInt, fmtTokens, plural } from "./format.ts";
import { words } from "../../lang/lang.ts";
import { fmtSpan } from "./workspace.turn.ts";

// Messages Claude Code injects as a "user" turn: `<task-notification>` (a background worker reports in) and
// `<system-reminder>` and the like. Never an owner bubble: a notification becomes one event line on its worker's card,
// the rest is hidden. The notification's output-file path is never read out.

/** What a `<task-notification>` says, without its output file. */
export interface TaskNote { taskId: string; status: string | null; summary: string | null; result: string | null; tokens: number | null; tools: number | null; ms: number | null }

const NOTIFY = /^\s*<task-notification>/;
/** Machine-only turns (system reminders, slash-command echoes, other sessions' messages). */
const INJECTED = /^\s*<(system-reminder|local-command-stdout|local-command-caveat|command-name|command-message|cross-session|teammate-message)[\s>]/;
const WAITING_OWN = /waiting on its own background work/i;

const tag = (text: string, name: string): string | null => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() || null;
const num = (usage: string, ...keys: string[]): number | null => {
  for (const k of keys) {
    const m = new RegExp(`${k}\\W+(\\d+)`).exec(usage);
    if (m) return Number(m[1]);
  }
  return null;
};

/** The notification in a user turn, or null when the turn is not one. */
export function parseNotification(text: string): TaskNote | null {
  if (!NOTIFY.test(text)) return null;
  const taskId = tag(text, "task-id");
  if (!taskId) return null;
  const usage = tag(text, "usage") ?? "";
  return { taskId, status: tag(text, "status"), summary: tag(text, "summary"), result: tag(text, "result"), tokens: num(usage, "subagent_tokens", "total_tokens"), tools: num(usage, "tool_uses"), ms: num(usage, "duration_ms") };
}

/** A user turn that only the machine wrote: a notification, a reminder, or a worker's or another session's message. */
export const isInjected = (text: string): boolean => NOTIFY.test(text) || INJECTED.test(text) || parsePeer(text) !== null;

const SAY = words(
  {
    session: "Another session", helper: "A helper", wrote: (who: string) => `${who} wrote to the manager`, waiting: "waiting on its own work", reported: "reported",
    tokens: (n: string) => `${n} tokens`, tools: (n: number) => plural(n, "tool"),
    status: { completed: "completed", failed: "failed", killed: "killed", stopped: "stopped" },
  },
  {
    session: "Sesi lain", helper: "Pembantu", wrote: (who) => `${who} mengirim pesan ke manager`, waiting: "menunggu pekerjaannya sendiri", reported: "melapor",
    tokens: (n) => `${n} token`, tools: (n) => `${fmtInt(n)} alat`,
    status: { completed: "selesai", failed: "gagal", killed: "dihentikan paksa", stopped: "dihentikan" },
  },
);

/** "coder" → "Coder"; an id or an address is not a name to read. */
const plainName = (s: string | null | undefined): string | null =>
  s && /^[\w][\w -]{0,39}$/.test(s) && !/^[0-9a-f-]{8,}$/i.test(s) ? s[0]!.toUpperCase() + s.slice(1).replaceAll("-", " ") : null;

/** "Coder wrote to the manager": the sender's role (its own name, else its card's), never an id. */
export function peerLine(p: PeerMessage, workers: readonly WorkerView[] | null): string {
  const card = (workers ?? []).find((w) => w.agentId === p.from || w.taskId === p.from);
  const t = SAY();
  const who = p.cross ? (p.name ?? (plainName(p.from) ? p.from : t.session)) : (plainName(p.name ?? card?.type) ?? t.helper);
  return t.wrote(who);
}

/** The card state a note implies: done once completed, waiting while its own workers run; null = the worker's own state stands. */
export function noteState(n: TaskNote): "done" | "waiting" | "failed" | null {
  if (n.summary && WAITING_OWN.test(n.summary)) return "waiting";
  if (n.status === "completed") return "done";
  return n.status === "failed" || n.status === "killed" ? "failed" : null;
}

/** Who a note is about, for a line no card claims: the worker named in its summary, else its task id. */
export const noteWho = (n: TaskNote): string => (n.summary && /Agent\s+"?([\w.-]+)"?/.exec(n.summary)?.[1]) || n.taskId;

/** A notification's status in the page's words; one Claude Code adds later stays as sent. */
function statusWord(status: string): string {
  const known: Record<string, string> = SAY().status;
  return Object.hasOwn(known, status) ? known[status]! : status;
}

/** "wkr-x · waiting on its own work · 55m 00s · 129.8k tokens · 53 tools". */
export function noteLine(n: TaskNote, who: string): string {
  const t = SAY();
  const what = noteState(n) === "waiting" ? t.waiting : n.status ? statusWord(n.status) : t.reported;
  return [who, what, n.ms !== null ? fmtSpan(n.ms) : null, n.tokens !== null ? t.tokens(fmtTokens(n.tokens)) : null, n.tools !== null ? t.tools(n.tools) : null].filter(Boolean).join(" · ");
}

/**
 * The newest note of each card (Agent call id), from every turn in order; a note's task id is the worker's task or agent
 * id. Notes no card claims come back in `loose` (shown as a plain event line).
 */
export function notesByCard(texts: readonly { id: string; text: string }[], workers: readonly WorkerView[] | null): { byCard: Map<string, TaskNote>; loose: Map<string, TaskNote> } {
  const byCard = new Map<string, TaskNote>();
  const loose = new Map<string, TaskNote>();
  for (const t of texts) {
    const n = parseNotification(t.text);
    if (!n) continue;
    const card = (workers ?? []).find((w) => (w.taskId === n.taskId || w.agentId === n.taskId) && w.toolUseId)?.toolUseId;
    if (card) byCard.set(card, n);
    else loose.set(t.id, n);
  }
  return { byCard, loose };
}
