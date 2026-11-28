import type { ExitReason, ManagerRecord } from "../../host/host.types.ts";
import type { Approval } from "../../host/approvals.ts";
import type { ToolUse, UiEvent } from "../../host/chat.events.ts";
import type { PolicyRequest } from "../../policy/policy.types.ts";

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
  /** Kind of a host `system` row (`restored`, `restarted`, `host-restart`); unset for other messages. */
  system?: string;
}
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  status: "running" | "done" | "error";
  preview?: string;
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
  /** Cost the last `turn_end` reported, in USD. */
  costUsd: number;
  /** Context window used, in percent, as the last `turn_end` reported it; null until the host sends one (older hosts never do). */
  contextPct: number | null;
  retry: { attempt: number; max: number } | null;
  /** Keys of turn ends and event ids already applied. */
  seen: string[];
}

/** A host event as the server relays it; `id` and `offset` are optional extras used for duplicate detection. */
export type WireEvent = UiEvent & { id?: string; offset?: number };

export const emptyChat = (): ChatState => ({ messages: [], streaming: {}, tools: {}, turn: "idle", pending: [], costUsd: 0, contextPct: null, retry: null, seen: [] });

/** Host `system` kinds that carry no text of their own get this one (`brain` always arrives with its change count). */
const SYSTEM_FALLBACK: Record<string, string> = { compact: "Context compacted" };

const openTool = (t: ToolUse): ToolCall => ({ id: t.id, name: t.name, input: t.input, status: "running" });

function cap(s: ChatState): ChatState {
  const extra = s.messages.length - HISTORY_MAX;
  if (extra <= 0 && s.seen.length <= SEEN_MAX) return s;
  const dropped = s.messages.slice(0, Math.max(extra, 0));
  const tools = { ...s.tools };
  for (const m of dropped) for (const id of m.toolIds) delete tools[id];
  return { ...s, messages: s.messages.slice(dropped.length), tools, seen: s.seen.slice(-SEEN_MAX) };
}

/** True when this event was already applied (same event id, a replayed message/user/tool result, or a replayed turn end). */
function isDuplicate(s: ChatState, ev: WireEvent): boolean {
  if (ev.id !== undefined && s.seen.includes(`id:${ev.id}`)) return true;
  switch (ev.type) {
    case "message": return s.messages.some((m) => m.id === ev.msgId);
    case "user": return s.messages.some((m) => m.id === ev.uuid);
    case "tool_result": return s.tools[ev.toolUseId]?.status !== "running";
    case "turn_end": return ev.userMessageUuid !== null && s.seen.includes(`turn:${ev.userMessageUuid}`);
    case "delta": return s.messages.some((m) => m.id === ev.msgId); // its full message already landed (catch-up overlap)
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

function applyMessage(s: ChatState, ev: Extract<UiEvent, { type: "message" }>): ChatState {
  const { [ev.msgId]: _done, ...streaming } = s.streaming;
  const tools = { ...s.tools };
  for (const t of ev.toolUses) tools[t.id] ??= openTool(t);
  const msg: ChatMessage = { id: ev.msgId, role: "assistant", text: ev.text, toolIds: ev.toolUses.map((t) => t.id), ...(ev.error ? { error: ev.error } : {}) };
  return { ...s, streaming, tools, retry: null, turn: "running", messages: [...s.messages, msg] };
}

function applyResult(s: ChatState, ev: Extract<UiEvent, { type: "tool_result" }>): ChatState {
  const t = s.tools[ev.toolUseId];
  if (!t) return s;
  return { ...s, tools: { ...s.tools, [t.id]: { ...t, status: ev.isError ? "error" : "done", preview: ev.preview } } };
}

/**
 * A host `system` event (`restored`, `restarted`, `host-restart`) becomes a centered notice row tagged with its kind.
 * ponytail: the host's UiEvent union has no `system` member yet, so it is read loosely; replays are only dropped when the event has an `id`.
 */
function applySystem(s: ChatState, ev: WireEvent): ChatState {
  const sys = ev as unknown as { type: string; kind?: string; text?: string };
  const text = sys.text || SYSTEM_FALLBACK[sys.kind ?? ""];
  if (sys.type !== "system" || !text) return s;
  // `/compact` sends the boundary and then the summary line, both `compact`: one row.
  if (sys.kind === "compact" && s.messages.at(-1)?.system === "compact") return s;
  // A restore or restart means the child that owned the open turns is gone.
  if (sys.kind === "restored" || sys.kind === "restarted" || sys.kind === "host-restart") s = { ...s, pending: [] };
  return cap({ ...s, messages: [...s.messages, { id: `system:${s.messages.length}`, role: "notice", text, toolIds: [], system: sys.kind ?? "system" }] });
}

/** `queued`/`started` opens an owner turn; any other state (`completed`, `cancelled`) closes it. The turn flag is left to `turn_end`. */
function applyLifecycle(s: ChatState, ev: Extract<UiEvent, { type: "lifecycle" }>): ChatState {
  const open = ev.state === "queued" || ev.state === "started";
  const has = s.pending.includes(ev.commandUuid);
  if (open === has || !ev.commandUuid) return s;
  return { ...s, pending: open ? [...s.pending, ev.commandUuid] : s.pending.filter((u) => u !== ev.commandUuid) };
}

/** Applies one event to the chat view; returns the same object for a duplicate or an event the view ignores. */
export function applyEvent(state: ChatState, ev: WireEvent): ChatState {
  if (isDuplicate(state, ev)) return state;
  const mark = (s: ChatState, key: string | null): ChatState => (key === null ? s : { ...s, seen: [...s.seen, key] });
  const s = mark(state, ev.id === undefined ? null : `id:${ev.id}`);
  switch (ev.type) {
    case "delta": return cap(addDelta(s, ev));
    case "message": return cap(applyMessage(s, ev));
    case "tool_result": return applyResult(s, ev);
    case "user": return cap({ ...s, turn: "running", messages: [...s.messages, { id: ev.uuid, role: "user", text: ev.text, toolIds: [] }] });
    case "notice": return cap({ ...s, messages: [...s.messages, { id: `notice:${s.messages.length}`, role: "notice", text: ev.text, toolIds: [] }] });
    case "denied": return cap({ ...s, messages: [...s.messages, { id: `notice:${s.messages.length}`, role: "notice", text: `Blocked by policy: ${ev.tool}`, toolIds: [] }] });
    case "retry": return { ...s, retry: { attempt: ev.attempt, max: ev.max } };
    case "lifecycle": return applyLifecycle(s, ev);
    case "turn_end": {
      const pending = s.pending.filter((u) => u !== ev.userMessageUuid);
      const turn = pending.length ? "running" : "idle";
      return cap(mark({ ...s, turn, pending, retry: null, costUsd: ev.costUsd, contextPct: ev.contextPct ?? s.contextPct, streaming: {} }, ev.userMessageUuid === null ? null : `turn:${ev.userMessageUuid}`));
    }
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

export type Tone = "ok" | "info" | "warn" | "bad" | "muted";
export interface Badge {
  label: string;
  tone: Tone;
  /** Why it ended, for crashed and crash-loop. */
  reason?: string;
}

const CRASH: Partial<Record<ExitReason, string>> = { crash: "crashed", "crash-loop": "crash-loop", "crash-unsafe": "crashed", "startup-failed": "crashed" };

/** Status label and tone for a manager row: working, needs_you, idle, suspended, exited, crashed or crash-loop. */
export function managerBadge(m: Pick<ManagerRecord, "status" | "exit">): Badge {
  switch (m.status) {
    case "working": return { label: "working", tone: "info" };
    case "starting": return { label: "starting", tone: "info" };
    case "needs_you": return { label: "needs_you", tone: "warn" };
    case "waiting": return { label: "idle", tone: "ok" };
    case "stuck": return { label: "stuck", tone: "warn" };
    case "suspended": return { label: "suspended", tone: "muted" };
    case "exited": {
      const crash = m.exit ? CRASH[m.exit.reason] : undefined;
      if (!crash) return { label: "exited", tone: "muted" };
      return { label: crash, tone: "bad", reason: m.exit?.detail ?? m.exit?.reason };
    }
  }
}

export interface InboxItem {
  kind: "approval" | "policy" | "manager";
  id: string;
  managerId: string | null;
  title: string;
  createdAt: string;
  /** The one button the card shows. */
  action: { verb: "review" | "open"; label: string };
}

/** Everything waiting for the owner, oldest first: pending approvals, pending policy requests, and needs_you managers with neither. */
export function needsYou(approvals: readonly Approval[], policyRequests: readonly PolicyRequest[], managers: readonly ManagerRecord[]): InboxItem[] {
  const withApproval = new Set<string>();
  const items: InboxItem[] = [];
  for (const a of approvals) {
    if (a.status !== "pending") continue;
    withApproval.add(a.managerId);
    items.push({ kind: "approval", id: a.id, managerId: a.managerId, title: `${a.tool} wants approval`, createdAt: a.createdAt, action: { verb: "review", label: "Review" } });
  }
  for (const r of policyRequests) {
    if (r.status !== "pending") continue;
    items.push({ kind: "policy", id: r.id, managerId: r.managerId ?? null, title: r.reasons.at(-1) ?? "Policy change requested", createdAt: r.createdAt, action: { verb: "review", label: "Review" } });
  }
  for (const m of managers) {
    if (m.status !== "needs_you" || withApproval.has(m.id)) continue;
    items.push({ kind: "manager", id: m.id, managerId: m.id, title: "Needs your attention", createdAt: m.lastEventAt ?? m.createdAt, action: { verb: "open", label: "Open" } });
  }
  return items.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}
