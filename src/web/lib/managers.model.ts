import type { AttachmentRef } from "../../attachments/attachments.types.ts";
import type { RateLimitEvent, ToolUse, TurnModel, UiEvent } from "../../host/chat.events.ts";
import type { RowLink, TurnLinks } from "../../host/turn.links.ts";
import { stripRef } from "../../tasks/reply.line.ts";
import { takeMarks, type TopicMark } from "../../managers/topic.mark.ts";
import { turnMessages } from "../../managers/turn.parts.ts";
import { denialKind } from "../../policy/policy.denial.ts";
import type { RetryInfo } from "./claude.retry.ts";
import { applyEnded, applyLifecycle, applyTurnEnd, withOpening } from "./managers.turn.ts";

/** Most chat messages (and their tool calls) kept client-side; older ones are dropped, the transcript API has them. */
export const HISTORY_MAX = 500;
/** Most event ids remembered for duplicate detection. */
export const SEEN_MAX = 2000;

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "notice";
  text: string;
  error?: string;
  toolIds: string[];
  /** Where each tool call came in the reply: the length of `text` when it arrived (a line's text comes before its tools), so a
   *  reader can show text, the calls, then the text after them, in stream order. Absent on messages read from older state. */
  toolAt?: Record<string, number>;
  /** Kind of a host `system` row (`restored`, `restarted`, `host-restart`); unset for other messages. */
  system?: string;
  /** When the event that made this message arrived, in ms since the epoch (the host stamps it); unset on older hosts and reloaded transcripts. */
  at?: number;
  /** The compaction summary a `compact` row carries (capped by the host); unset for other messages. */
  summary?: string;
  /** Which compaction a `compact` row is (the boundary's uuid); unset for other messages and from an older host. */
  tidy?: string;
  /** The model that really answered this message; unset when the host sent none. */
  model?: string;
  /** Images the owner attached (a user message); unset when none. */
  images?: AttachmentRef[];
  /** `text` is the owner's own, whatever it looks like (turn.parts.ts). */
  own?: true;
  /** Where each task's part of `text` begins (topic.mark.ts); unset when none. */
  marks?: TopicMark[];
  /** What its `[re:…]` marks name: the first six hex digits of a message's uuid; unset when none. */
  refs?: string[];
  /** His row: what became of it. An answer: `app` when the app began its turn and it names a task. Unset when not known (turn.links.ts). */
  link?: RowLink;
  /** An answer: uuids of his messages it is for. */
  answers?: string[];
  /** The helpers and commands that ended since the message before this one; unset when none. */
  woke?: EndedRun[];
  /** An answer that begins a turn no message of his began; unset otherwise. */
  opens?: true;
}
/** A helper or a command that ended: its run and the call that started it. `mid`: a turn was at work, so the next message need not know of it. */
export interface EndedRun { run: string; call?: string; mid?: true }
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  status: "running" | "done" | "error";
  preview?: string;
  /** Images its result returned (a screenshot); unset when none. */
  images?: AttachmentRef[];
  /** When the call was opened and when its result arrived, in ms since the epoch; unset when the host sent no time. */
  startedAt?: number;
  endedAt?: number;
}
export interface Streaming {
  text: string;
  thinking: string;
}
export interface ChatState {
  messages: ChatMessage[];
  /** Text still arriving, per message id; moved into `messages` when the full message lands. */
  streaming: Record<string, Streaming>;
  tools: Record<string, ToolCall>;
  turn: "idle" | "running";
  /**
   * Owner turns the CLI queued or started (`lifecycle` command uuids) and that have not ended yet. A result without a
   * `user_message_uuid` (a turn a task notification triggered, PLAN/13 §2.2) leaves the chat running while one is open.
   */
  pending: string[];
  /** The model of the latest assistant message: what really answered, which a backup connection makes differ from the one asked for. */
  servedModel: string | null;
  /** Cost the last `turn_end` reported, in USD. */
  costUsd: number;
  /** Context window used, in percent, as the last `turn_end` reported it; null until the host sends one (older hosts never do). */
  contextPct: number | null;
  retry: RetryInfo | null;
  /** Per-model share of the last turn (`turn_end.models`); null when it reported none. */
  lastModels: TurnModel[] | null;
  /** The latest account rate-limit reading (`rate_limit`), whatever its window. */
  rateLimit: RateLimitEvent | null;
  /** Keys of turn ends and event ids already applied. */
  seen: string[];
  /** What ended and waits for the next message, which takes it along; unset when none. */
  woke?: EndedRun[];
  /** The chat is at rest and nothing of his came since, so the next answer begins a turn by itself. */
  rested?: true;
}

/** A host event as the server relays it; `id` and `offset` are optional extras used for duplicate detection. */
export type WireEvent = UiEvent & { id?: string; offset?: number; at?: number };

export const emptyChat = (): ChatState => ({ messages: [], streaming: {}, tools: {}, turn: "idle", pending: [], servedModel: null, costUsd: 0, contextPct: null, retry: null, lastModels: null, rateLimit: null, seen: [] });

/** Host `system` kinds that carry no text of their own get this one (`brain` always arrives with its change count). */
const SYSTEM_FALLBACK: Record<string, string> = { compact: "Context compacted" };

const openTool = (t: ToolUse, at?: number): ToolCall => ({ id: t.id, name: t.name, input: t.input, status: "running", ...(at === undefined ? {} : { startedAt: at }) });
const atOf = (at?: number) => (at === undefined ? {} : { at });

function cap(s: ChatState): ChatState {
  const extra = s.messages.length - HISTORY_MAX;
  if (extra <= 0 && s.seen.length <= SEEN_MAX) return s;
  const dropped = s.messages.slice(0, Math.max(extra, 0));
  const tools = { ...s.tools };
  for (const m of dropped) for (const id of m.toolIds) delete tools[id];
  return { ...s, messages: s.messages.slice(dropped.length), tools, seen: s.seen.slice(-SEEN_MAX) };
}

const byId = new WeakMap<readonly ChatMessage[], ReadonlyMap<string, ChatMessage>>();
/** The messages by their id, built once per list (a list never changes in place; the first of two with one id counts). */
export function messagesById(messages: readonly ChatMessage[]): ReadonlyMap<string, ChatMessage> {
  let map = byId.get(messages);
  if (!map) byId.set(messages, (map = new Map(messages.toReversed().map((m) => [m.id, m]))));
  return map;
}

/**
 * What tells an event from its repeat: its id, or for what nothing else would recognise (a note row, a helper's end, the end of a turn
 * that was not his) the host's time stamp and what it says. The page merges the same ring again on every load and reconnect.
 */
function repeatKey(ev: WireEvent): string | null {
  if (ev.id !== undefined) return `id:${ev.id}`;
  if (ev.type === "task" && ev.phase === "notification") return `task:${ev.at ?? ""}:${ev.taskId}:${ev.toolUseId ?? ""}`;
  if (ev.type === "turn_end" && ev.userMessageUuid === null && ev.at !== undefined) return `at:${ev.at}:turn_end`;
  if (ev.at === undefined || (ev.type !== "system" && ev.type !== "notice" && ev.type !== "denied")) return null;
  const x = ev as { kind?: string; text?: string; tool?: string; carried?: number; summary?: string };
  return `at:${ev.at}:${ev.type}:${x.kind ?? ""}:${x.carried ?? ""}:${x.summary ? 1 : 0}:${x.tool ?? x.text ?? ""}`;
}

/** True when this event was already applied (same event id or note, a replayed message/user/tool result, or a replayed turn end). */
function isDuplicate(s: ChatState, ev: WireEvent): boolean {
  const key = repeatKey(ev);
  if (key !== null && s.seen.includes(key)) return true;
  switch (ev.type) {
    case "user": return s.messages.some((m) => m.id === ev.uuid);
    case "tool_result": return s.tools[ev.toolUseId]?.status !== "running";
    case "turn_end": return ev.userMessageUuid !== null && s.seen.includes(`turn:${ev.userMessageUuid}`);
    // Its full message already landed (catch-up overlap). A thinking-only line lands first, so text deltas still count until text arrives.
    case "delta": { const m = messagesById(s.messages).get(ev.msgId); return !!m && (ev.kind === "thinking" || m.text !== ""); }
    default: return false;
  }
}

function addDelta(s: ChatState, ev: Extract<UiEvent, { type: "delta" }> & { offset?: number }): ChatState {
  const cur = s.streaming[ev.msgId] ?? { text: "", thinking: "" };
  const key = ev.kind === "thinking" ? "thinking" : "text";
  let text = ev.text;
  if (typeof ev.offset === "number") {
    // The delta covers [offset, offset+len): skip what the snapshot already holds, ignore a gap-free overlap fully inside it.
    const have = cur[key].length;
    if (ev.offset + text.length <= have) return s;
    text = text.slice(Math.max(have - ev.offset, 0));
  }
  return { ...s, turn: "running", retry: null, streaming: { ...s.streaming, [ev.msgId]: { ...cur, [key]: cur[key] + text } } };
}

/**
 * One Claude message arrives as one `assistant` line per content block, all with the same id (real CLI: thinking, then text or
 * tool_use). A later line with a known id adds its new text and tools to that message; a true replay adds nothing and is dropped.
 */
function applyMessage(s: ChatState, ev: Extract<UiEvent, { type: "message" }> & { at?: number }): ChatState {
  const { [ev.msgId]: _done, ...streaming } = s.streaming;
  const prior = s.messages.find((m) => m.id === ev.msgId);
  // An older host sends the markers inside the text.
  const said = ev.marks || ev.refs ? { text: ev.text, marks: ev.marks ?? [], refs: ev.refs } : takeMarks(ev.text);
  if (prior) {
    const newTools = ev.toolUses.filter((t) => !prior.toolIds.includes(t.id));
    const newText = said.text !== "" && !prior.text.includes(said.text);
    // Where this line's text begins in the merged one; its marks move with it.
    const from = prior.text ? prior.text.length + 1 : 0;
    const newMarks = (newText || said.text === "" ? said.marks : []).map((m) => ({ ...m, at: m.at + from }))
      .filter((m) => !prior.marks?.some((p) => p.at === m.at && p.id === m.id));
    const newRefs = (said.refs ?? []).filter((r) => !prior.refs?.includes(r));
    if (!newTools.length && !newText && !newMarks.length && !newRefs.length && !(ev.error && !prior.error)) return s;
    const tools = { ...s.tools };
    for (const t of newTools) tools[t.id] ??= openTool(t, ev.at);
    const text = newText ? (prior.text ? `${prior.text}\n${said.text}` : said.text) : prior.text;
    const toolAt = { ...prior.toolAt, ...Object.fromEntries(newTools.map((t) => [t.id, text.length])) };
    const merged: ChatMessage = { ...prior, text, toolIds: [...prior.toolIds, ...newTools.map((t) => t.id)], toolAt, ...(newMarks.length ? { marks: [...(prior.marks ?? []), ...newMarks] } : {}), ...(newRefs.length ? { refs: [...(prior.refs ?? []), ...newRefs] } : {}), ...(ev.error ? { error: ev.error } : {}), ...(ev.model && !prior.model ? { model: ev.model } : {}) };
    return { ...s, streaming, servedModel: ev.model ?? s.servedModel, tools, retry: null, turn: "running", messages: s.messages.map((m) => (m === prior ? merged : m)) };
  }
  const tools = { ...s.tools };
  for (const t of ev.toolUses) tools[t.id] ??= openTool(t, ev.at);
  const toolAt = Object.fromEntries(ev.toolUses.map((t) => [t.id, said.text.length]));
  const msg: ChatMessage = { id: ev.msgId, role: "assistant", text: said.text, toolIds: ev.toolUses.map((t) => t.id), toolAt, ...(said.marks.length ? { marks: said.marks } : {}), ...(said.refs?.length ? { refs: said.refs } : {}), ...atOf(ev.at), ...(ev.error ? { error: ev.error } : {}), ...(ev.model ? { model: ev.model } : {}) };
  return withOpening({ ...s, streaming, servedModel: ev.model ?? s.servedModel, tools, retry: null, turn: "running" }, [msg]);
}

function applyResult(s: ChatState, ev: Extract<UiEvent, { type: "tool_result" }> & { at?: number }): ChatState {
  const t = s.tools[ev.toolUseId];
  if (!t) return s;
  return { ...s, tools: { ...s.tools, [t.id]: { ...t, status: ev.isError ? "error" : "done", preview: ev.preview, ...(ev.images?.length ? { images: ev.images } : {}), ...(ev.at === undefined ? {} : { endedAt: ev.at }) } } };
}

/**
 * The child that worked is gone: its turn ends without a `turn_end` (none will come). What it had written so far stays as a message, and
 * a call that never got its result stops running. The same object when nothing was open.
 */
export function endTurn(s: ChatState): ChatState {
  s = withoutCompacting(s);
  const cut = Object.entries(s.streaming).filter(([id, x]) => x.text && !s.messages.some((m) => m.id === id));
  const open = Object.values(s.tools).filter((t) => t.status === "running");
  if (s.turn === "idle" && !s.pending.length && !s.retry && !Object.keys(s.streaming).length && !open.length) return s;
  return {
    ...s, turn: "idle", pending: [], retry: null, streaming: {}, rested: true,
    messages: [...s.messages, ...cut.map(([id, x]): ChatMessage => {
      const { text, marks, refs } = takeMarks(x.text);
      return { id, role: "assistant", text, toolIds: [], ...(marks.length ? { marks } : {}), ...(refs ? { refs } : {}) };
    })],
    tools: open.length ? { ...s.tools, ...Object.fromEntries(open.map((t) => [t.id, { ...t, status: "error" as const, preview: "It stopped before this finished." }])) } : s.tools,
  };
}

/** The chat without its "tidying memory" row: that is over, however it ended. The same object when there is none. */
const withoutCompacting = (s: ChatState): ChatState => (s.messages.some((m) => m.system === "compacting") ? { ...s, messages: s.messages.filter((m) => m.system !== "compacting") } : s);

/**
 * A host `system` event (`restored`, `restarted`, `host-restart`) becomes a centered notice row tagged with its kind.
 */
function applySystem(s: ChatState, ev: WireEvent): ChatState {
  const sys = ev as unknown as { type: string; kind?: string; text?: string; summary?: string; carried?: number; tidy?: string };
  if (sys.type === "system" && sys.kind === "compact-failed") return withoutCompacting(s);
  const text = sys.text || SYSTEM_FALLBACK[sys.kind ?? ""];
  if (sys.type !== "system" || !text) return s;
  // `/compact` sends the boundary and then the summary line, both `compact`: one row, which keeps the summary (the second event carries it)
  // and how many open things came along (the host's own event). It takes the place of the "running" row.
  // With an id the row is found wherever it stands; an older host's events only ever join the row right before them.
  const last = s.messages.at(-1);
  const row = sys.kind !== "compact" ? undefined : sys.tidy ? s.messages.find((m) => m.tidy === sys.tidy) : last?.system === "compact" ? last : undefined;
  if (row) {
    s = withoutCompacting(s);
    if ((!sys.summary || row.summary) && !sys.carried) return s;
    const done = { ...row, ...(sys.carried ? { text: `${text} · ${sys.carried}` } : {}), ...(sys.summary && !row.summary ? { summary: sys.summary } : {}) };
    return { ...s, messages: s.messages.map((m) => (m === row ? done : m)) };
  }
  if (sys.kind === "compacting" && s.messages.some((m) => m.system === "compacting")) return s;
  if (sys.kind === "compact") s = withoutCompacting(s);
  // A restore or restart means the child that owned the open turns is gone; the new one says so when it starts a turn.
  if (sys.kind === "restored" || sys.kind === "restarted" || sys.kind === "host-restart") s = endTurn(s);
  return cap({ ...s, messages: [...s.messages, { id: `system:${s.messages.length}`, role: "notice", text, toolIds: [], system: sys.kind ?? "system", ...atOf(ev.at), ...(sys.summary ? { summary: sys.summary } : {}), ...(sys.tidy ? { tidy: sys.tidy } : {}) }] });
}

/** Start of the notice a `denied` event becomes: the Protection matrix refused a tool without asking (its hook denies before any approval exists). */
export const BLOCKED_PREFIX = "Blocked by policy: ";

/**
 * The agent message a block came with, when the stopped tool call is in this chat: the latest errored call of `tool` since the owner's
 * last message, read at notice `at`, whose result is a claude-manager guard message. Null when none (a matrix deny has no such text).
 */
export function blockedReason(chat: Pick<ChatState, "messages" | "tools">, at: number, tool: string): string | null {
  for (let i = at; i >= 0; i--) {
    const m = chat.messages[i]!;
    if (m.role === "user") return null;
    for (const id of [...m.toolIds].reverse()) {
      const t = chat.tools[id];
      if (t && t.name === tool && t.status === "error" && denialKind(t.preview)) return t.preview ?? null;
    }
  }
  return null;
}

/** Writes what a turn's end says about its messages onto their rows; the rest stay the same objects. */
function applyLinks(s: ChatState, links: TurnLinks | undefined): ChatState {
  if (!links) return s;
  const answers = new Map<string, string[]>();
  for (const [mid, uuid] of links.answers) answers.set(mid, [...(answers.get(mid) ?? []), uuid]);
  const app = new Set(links.app);
  return { ...s, messages: s.messages.map((m) => {
    if (m.role === "user") return links.users[m.id] ? { ...m, link: links.users[m.id] } : m;
    const to = answers.get(m.id);
    if (!to && !app.has(m.id)) return m;
    return { ...m, ...(to ? { answers: to } : {}), ...(app.has(m.id) ? { link: { state: "app" as const } } : {}) };
  }) };
}

/** Applies one event to the chat view; returns the same object for a duplicate or an event the view ignores. */
export function applyEvent(state: ChatState, ev: WireEvent): ChatState {
  if (isDuplicate(state, ev)) return state;
  const mark = (s: ChatState, key: string | null): ChatState => (key === null ? s : { ...s, seen: [...s.seen, key] });
  const s = mark(state, repeatKey(ev));
  switch (ev.type) {
    case "delta": return cap(addDelta(s, ev));
    case "message": return cap(applyMessage(s, ev));
    case "tool_result": return applyResult(s, ev);
    // Sent again by the host (host.condense.ts): the message stands where he wrote it, once.
    case "user": return ev.again && s.messages.some((m) => ev.again!.includes(m.id)) ? { ...s, turn: "running", rested: undefined } : cap(withOpening({ ...s, turn: "running" }, turnMessages<ChatMessage>({ id: ev.uuid, role: "user", text: stripRef(ev.text), toolIds: [], ...atOf(ev.at), ...(ev.images?.length ? { images: ev.images } : {}) }, ev.parts)));
    case "notice": return cap({ ...s, messages: [...s.messages, { id: `notice:${s.messages.length}`, role: "notice", text: ev.text, toolIds: [], ...atOf(ev.at) }] });
    case "denied": return cap({ ...s, messages: [...s.messages, { id: `notice:${s.messages.length}`, role: "notice", text: `${BLOCKED_PREFIX}${ev.tool}`, toolIds: [], ...atOf(ev.at) }] });
    case "retry": return { ...s, retry: { attempt: ev.attempt, max: ev.max, status: ev.status ?? null, error: ev.error } };
    case "lifecycle": return applyLifecycle(s, ev);
    case "turn_end": return cap(mark({ ...applyLinks(applyTurnEnd(withoutCompacting(s), ev), ev.links), lastModels: ev.models ?? null }, ev.userMessageUuid === null ? null : `turn:${ev.userMessageUuid}`));
    case "rate_limit": return { ...s, rateLimit: ev };
    case "task": return ev.phase === "notification" ? applyEnded(s, ev) : s;
    default: return applySystem(s, ev); // system rows; meta, worker are ignored
  }
}

/** Rebuilds the view from a snapshot (the host ring, oldest first); replaces whatever was there. */
export const applySnapshot = (events: readonly unknown[]): ChatState =>
  events.reduce<ChatState>((s, ev) => (isUiEvent(ev) ? applyEvent(s, ev) : s), emptyChat());

const isUiEvent = (v: unknown): v is WireEvent => typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string";

/** Applies live events after a catch-up snapshot: repeats of what the snapshot holds are dropped. */
export const applyEvents = (state: ChatState, events: readonly unknown[]): ChatState =>
  events.reduce<ChatState>((s, ev) => (isUiEvent(ev) ? applyEvent(s, ev) : s), state);

// Badges and the inbox live in managers.inbox.ts; re-exported so existing imports keep working.
export { managerBadge, needsYou, type Badge, type InboxItem, type Tone } from "./managers.inbox.ts";
