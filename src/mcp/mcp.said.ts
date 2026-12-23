import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { ChatIndex, chatsDbPath, timeOf, type Found } from "../search/search.index.ts";
import { marksOf } from "../search/search.line.ts";
import { SEARCH_MAX_CHARS, searchWords } from "../search/search.types.ts";
import { locateParam } from "../web/lib/chat.locate.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

// chat_recall: what was said earlier in the caller's OWN chat (also before a condensing), from the chat index. Never another
// chat's words. Message turns from other people are not in the index, and every tool but peer_* is shut during one.
// And what keeps list_workers from filling the chat.

export const RECALL_LIMIT_MAX = 10;
export const RECALL_OUTPUT_MAX = 6000;
const HIT_CHARS = 400;
/** Text kept before the first matching word of a long message. */
const HIT_LEAD = 120;
/** Words looked up one by one when no message holds them all. */
const WORDS_MAX = 8;
const LINK_WORDS_MAX = 80;
const ENDED_WORKERS_MAX = 10;
const BUILDING = "The dashboard is still reading the chats, so this is no proof it was never said.";

/** The Claude sessions of this chat and of the chats it went on from, within its project; null when `managerId` has no chat. */
function ownSessions(managerId: string): string[] | null {
  const managers = loadState().managers;
  const sessionsOf = (m: ManagerRecord) => [m.id, m.sessionId ?? m.id, ...Object.keys(m.pastSessions ?? {})];
  const own = managers.find((m) => m.id === managerId);
  if (!own) return null;
  const sessions = new Set(sessionsOf(own));
  let at = own;
  while (at.continuedFrom && !sessions.has(at.continuedFrom.session)) {
    const session = at.continuedFrom.session;
    const before = managers.find((m) => sessionsOf(m).includes(session));
    if (before && before.projectKey !== own.projectKey) break;
    sessions.add(session);
    if (!before) break; // forgotten since: its own session is all that is known of it
    for (const s of sessionsOf(before)) sessions.add(s);
    at = before;
  }
  return [...sessions];
}

/** Messages holding every word first; then, so that a question in other words still finds it, those holding the most of them. */
function search(ix: ChatIndex, words: string[], limit: number, sessions: string[]): Found[] {
  const all = ix.find(words.join(" "), limit, undefined, sessions);
  if (all.length >= limit || words.length < 2) return all;
  const some = new Map<number, Found>();
  for (const w of [...words].sort((a, b) => b.length - a.length).slice(0, WORDS_MAX))
    for (const f of ix.find(w, limit, undefined, sessions)) some.set(f.id, f);
  for (const f of all) some.delete(f.id);
  const holds = (f: Found) => words.filter((w) => marksOf(f.text, [w]).length).length;
  const best = [...some.values()].map((f) => ({ f, n: holds(f) })).sort((a, b) => b.n - a.n || b.f.id - a.f.id);
  return [...all, ...best.map((x) => x.f)].slice(0, limit);
}

/** The words of a message around the first matching one, masked, on one line. */
function around(text: string, words: string[]): string {
  const flat = redactSecrets(text).replace(/\s+/g, " ");
  const from = Math.max(0, (marksOf(flat, words)[0]?.[0] ?? 0) - HIT_LEAD);
  const to = from + HIT_CHARS;
  return `${from > 0 ? "…" : ""}${flat.slice(from, to)}${to < flat.length ? "…" : ""}`;
}

function format(hits: Found[], words: string[], managerId: string): string {
  const said = words.join(" ").slice(0, LINK_WORDS_MAX);
  let out = "From this chat's past, best and newest first:";
  for (const f of hits) {
    const link = `#/workspace?chat=${encodeURIComponent(managerId)}&locate=${encodeURIComponent(locateParam({ kind: "said", message: f.message, near: f.near, words: said }))}`;
    const block = `\n\n${timeOf(f)} ${f.role === "user" ? "owner" : "manager"}: ${around(f.text, words)}\n${link}`;
    if (out.length + block.length > RECALL_OUTPUT_MAX) break;
    out += block;
  }
  return out;
}

function recall(managerId: string, args: Record<string, unknown>) {
  const sessions = ownSessions(managerId);
  if (!sessions) return toolError("chat_recall works only inside a claude-manager chat: this session has no chat of its own.");
  const words = searchWords(String(args.query ?? "").slice(0, SEARCH_MAX_CHARS));
  if (!words.length) return toolOk("Give at least one word of two letters or more.");
  const limit = Math.min(Math.max(1, Math.trunc(Number(args.limit)) || RECALL_LIMIT_MAX), RECALL_LIMIT_MAX);
  const ix = ChatIndex.openExisting(chatsDbPath());
  if (!ix) return toolError(`chat_recall: there is no chat index yet. ${BUILDING}`);
  try {
    const hits = search(ix, words, limit, sessions);
    const note = ix.complete ? "" : `\n\n${BUILDING}`;
    return toolOk((hits.length ? format(hits, words, managerId) : "Nothing in this chat's past matches. Try fewer or other words.") + note);
  } finally {
    ix.close();
  }
}

export function saidTools(d: { managerId: string }): McpTool[] {
  return [{
    name: "chat_recall",
    description: "Search what the owner and you said earlier in THIS chat, also before it was condensed. Look here before you say you don't know or ask the owner again.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "A few words that were likely said." }, limit: { type: "number", maximum: RECALL_LIMIT_MAX } }, required: ["query"] },
    handler: async (args) => {
      try {
        return recall(d.managerId, args);
      } catch (err) {
        return toolError(`chat_recall failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  }];
}

const GOING = new Set(["running", "stopping", "paused"]);

/** A `workers.list` answer cut down: those still going and the last ended ones, without their reports; `more` counts the rest. */
export function trimWorkers(res: unknown): unknown {
  const workers = (res as { workers?: unknown } | null)?.workers;
  if (!Array.isArray(workers)) return res;
  const list = workers as { status: string; endedAt?: string; result?: string }[];
  const ended = list.filter((w) => !GOING.has(w.status)).sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? ""));
  const kept = [...list.filter((w) => GOING.has(w.status)), ...ended.slice(0, ENDED_WORKERS_MAX)].map(({ result: _, ...w }) => w);
  const more = list.length - kept.length;
  return { workers: kept, ...(more ? { more } : {}) };
}
