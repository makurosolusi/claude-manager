/**
 * Pure mapping from `claude` stream-json stdout lines to UI events (spec §5.2, plus `command_lifecycle` from the
 * spike). Results, background tasks, `/compact` and permission prompts match real claude 2.1.332 captures (PLAN/13 §2).
 * Deltas, api_retry and permission_denied still follow the Agent SDK protocol only (PLAN/11 "synthetic").
 * The task and `/compact` parts live in `chat.events.tasks.ts`; worker, stream and user lines in `chat.events.map.ts`.
 */
import { apiStatusOf, callUsageOf, contextPctOf, mapStream, mapUser, mapWorker, num, str, textOf, toolUsesOf, type Json } from "./chat.events.map.ts";
import { saidBlocks } from "../managers/said.blocks.ts";
import { takeBlockMarks, type TopicMark } from "../managers/topic.mark.ts";
import { COMPACT_TEXT, mapCompactBoundary, mapTask, TASK_PHASES, TASK_SUMMARY_MAX } from "./chat.events.tasks.ts";
import { mapRateLimit, turnModelsOf, type RateLimitEvent, type TurnModel } from "./chat.events.usage.ts";
import type { TurnParts } from "../managers/turn.parts.ts";
import type { CutBy, ManagerRecord } from "./manager.record.ts";
import type { ChangeEntry } from "./shadow.types.ts";
import type { EventImage } from "../attachments/attachments.blocks.ts";
import type { KeptTurn } from "./host.condense.store.ts";
import type { TurnLinks } from "./turn.links.ts";

export type { RateLimitEvent, TurnModel };
export { contextPctOf, TOOL_RESULT_PREVIEW_MAX } from "./chat.events.map.ts";
export { COMPACT_SUMMARY_MAX } from "./chat.events.tasks.ts";
export { COMPACT_TEXT, TASK_SUMMARY_MAX };

/** A tool call the assistant started. */
export interface ToolUse {
  id: string;
  name: string;
  input: unknown;
}

/** A subagent's tool call. `input` is host-only (see `publicEvent`). */
export interface WorkerToolUse {
  id: string;
  name: string;
  input?: unknown;
}

export type TaskPhase = "started" | "progress" | "updated" | "notification";
/** A task's final status, normalized from the CLI's (`killed` → `stopped`); absent while it runs. */
export type TaskStatus = "completed" | "failed" | "stopped";

/** One event the host fans out to clients (through `publicEvent`). */
export type UiEvent =
  /**
   * `memoryDir` = init's `memory_paths.auto`, the project's auto memory dir, when Claude Code reports it. `slashCommands`,
   * `skills` and `permissionMode` are init's `slash_commands`, `skills` and `permissionMode` (real, claude 2.1.335).
   * `/clear` ends in a new init, so a new `sessionId` here is the cleared conversation.
   */
  | { type: "meta"; sessionId: string; model: string; toolsCount: number; capabilities: string[]; cwd: string; unknown: number; memoryDir?: string; slashCommands?: string[]; skills?: string[]; permissionMode?: string; claudeVersion?: string }
  /** The permission mode changed (`system/status` with `permissionMode`, e.g. after an "always" with a `setMode` suggestion, or the host's own switch). */
  | { type: "mode"; permissionMode: string }
  | { type: "lifecycle"; commandUuid: string; state: string }
  | { type: "delta"; msgId: string; kind: "text" | "thinking"; text: string }
  /** `status`: the HTTP status of the API failure an `error` message reports (`apiStatusOf`). */
  /** `marks`: where each task's part of `text` begins (topic.mark.ts); absent when none. */
  /** `refs`: what its `[re:…]` marks name (turn.links.ts). */
  | { type: "message"; msgId: string; text: string; toolUses: ToolUse[]; error?: string; status?: number; model?: string; marks?: TopicMark[]; refs?: string[] }
  /** `images`: a tool's screenshots and other images; their base64 `data` is host-only (see `publicEvent`). */
  | { type: "tool_result"; toolUseId: string; isError: boolean; preview: string; images?: EventImage[] }
  /** `images`: what the owner attached, keyed by sha256; their base64 `data` is host-only (see `publicEvent`). `parts`: who wrote which part of `text`, for drawing it only. */
  | { type: "user"; uuid: string; text: string; images?: EventImage[]; parts?: TurnParts;
      /** The host sent this turn again (host.condense.ts): the uuids it was written under before. The page shows the message once. */
      again?: string[] }
  | { type: "notice"; text: string }
  /**
   * A subagent line (it carries `parent_tool_use_id`). `toolUses` keep their inputs for the host worker registry only:
   * the host never fans inputs out to clients, and `publicEvent` drops them. `toolResults` = ids of the calls it answered.
   * `apiStatus` = the HTTP status of the API failure this line reports. `toolErrors` = the answered calls that failed.
   * `shellLaunches` = the launch messages of background shells, host-only like the inputs.
   */
  | { type: "worker"; parentToolUseId: string; kind: string; agentId?: string; toolUses?: WorkerToolUse[]; toolResults?: string[]; toolErrors?: string[]; shellLaunches?: { toolUseId: string; preview: string }[]; apiStatus?: number }
  /**
   * `system/task_*` (real shape, PLAN/13 §2.3): a background task the CLI tracks, such as a background Agent.
   * `taskId` is the agentId; `runId` changes when SendMessage revives a stopped task under the same `taskId`.
   */
  | { type: "task"; phase: TaskPhase; taskId: string; runId?: string; toolUseId?: string; agentId?: string; status?: TaskStatus; summary?: string;
      /** Only on a task that is not an Agent (a background shell): what it runs and its `task_type`, so the chat can say "running bun test". */
      description?: string; kind?: string }
  /** A turn or worker entry of the Undo history closed (`changes.list` is the source on reload; never stored in the ring). */
  | { type: "changes"; entry: ChangeEntry }
  | { type: "retry"; attempt: number; max: number; delayMs: number; error: string; status?: number }
  | { type: "denied"; tool: string }
  /**
   * Chat notes. `restored`/`restarted`/`host-restart`/`brain` are made by the host (a vault restore, a crash, a host
   * restart, a checkpoint that changed the brain: "Brain updated · N changes", `switched` a division switch); `compact` maps `system/compact_boundary`
   * and the synthetic summary line after it, which also carries a capped `summary` preview; a third one is the host's own, with how many
   * open things the chat `carried` along (host.condense.ts). `compacting` maps the `system/status` line at its start, `compact-failed` its failure.
   * All `compact` events of one compaction share `tidy`, the boundary's uuid (absent from an older host).
   */
  | { type: "system"; kind: "restored" | "restarted" | "host-restart" | "brain" | "compacting" | "compact" | "compact-failed" | "switched"; text: string; summary?: string; carried?: number; tidy?: string }
  | {
      type: "turn_end";
      subtype: string;
      isError: boolean;
      costUsd: number;
      durationMs: number;
      terminalReason: string | null;
      userMessageUuid: string | null;
      /** Context fill after this turn, 0-100 (estimate, PLAN/12 §6); absent when the result has no usage. */
      contextPct?: number;
      /** This turn's cost per model (from `model_usage_since_last_result`); absent when the result lacks it. */
      models?: TurnModel[];
      /** An error result's own words: its `result` text and `errors` list, capped (turn.error.classify.ts reads them). */
      error?: { text: string; errors: string[] };
      /** Stdout lines of this turn that were not JSON (a garbled stream); absent when none. */
      garbled?: number;
      /** Who interrupted this turn, set by the host (manager.spawn.ts `applyEvent`) when it or the owner did. */
      cut?: CutBy;
      /** The host's own turn (`MapState.quiet`) ended: nobody is told. */
      quiet?: true;
      /** Which of the owner's messages this turn's answers are for (turn.links.ts); absent when there is nothing to show. */
      links?: TurnLinks;
    }
  /** Account rate-limit reading (`rate_limit_event`), host-side and UI-only: never persisted with account info. */
  | RateLimitEvent;

/**
 * Per-child mapping state: the open stream message id, the count of dropped unknown lines, the init model, and an
 * open compaction (from `compact_boundary` to the next result) with its post-compact token count.
 */
export interface MapState {
  msgId: string;
  /** The start of the streamed line, held while it may still be a task marker; null past it; unset at a line's start. */
  held?: string | null;
  /** What came after a sentence in the streamed line, held while it may still be the marker of another task. */
  tail?: string;
  /** The streamed line so far, and the code fence open before it. */
  line?: string;
  fence?: string;
  unknown: number;
  model?: string;
  compact?: { postTokens?: number; tidy?: string };
  /** Usage of the turn's last main-thread API call (its last `assistant` line): the result's context fill (T-877). */
  lastCall?: Json;
  /** Non-JSON stdout lines since the last result (chat.process.ts counts them); reported on the next result or exit. */
  garbled?: number;
  /** Image refs of turns written and not echoed yet, by uuid (no base64), for a child whose echo leaves the images out. */
  sent?: Record<string, EventImage[]>;
  /** The parts of turns written and not echoed yet, by uuid (turn.parts.store.ts). */
  parts?: Record<string, TurnParts>;
  /** Tokens the conversation held at the last turn's end (its last API call, or what a compaction left); unset while unknown. */
  tokens?: number;
  /** The command uuid of the turn that started last. */
  turn?: string;
  /** The turn the host wrote for itself last. Here, so a host restart in the middle still knows all of it. */
  quiet?: QuietTurn;
  /** The plugins changed since this child began: it is told to reload them once it is at rest. */
  reload?: true;
  /** `again` of turns written and not echoed yet, by uuid. */
  again?: Record<string, string[]>;
  flight?: Flight;
}

/** What is in flight (host.condense.ts): a turn refused as too long is sent again from here, also by the host after this one. */
export interface Flight {
  /** Turns written that have not ended, by uuid, as the queue would keep them. */
  sent?: Record<string, KeptTurn>;
  /** The running turn: the messages in it, and whether it answered or did anything yet. */
  run?: { uuids: string[]; worked: boolean };
}

/** The host's own turn (host.condense.ts). Times are ms on the registry's clock. */
export interface QuietTurn {
  uuid: string;
  /** Until its result came, or it took far too long. */
  on: boolean;
  /** When it was written, and when it really began. */
  since: number;
  at?: number;
  /** It reloads plugins; unset: it condenses. */
  reload?: true;
  /** It condensed the conversation. */
  ok?: true;
  /** It was interrupted for taking too long. */
  cut?: true;
  /** What the record said before it, which it changes none of. */
  before?: Pick<ManagerRecord, "lastEventAt" | "ownerStopHeld" | "hostStopHeld">;
}

/** A compaction ended without condensing anything: its "running" line goes. */
export const COMPACT_FAILED: Extract<UiEvent, { type: "system" }> = { type: "system", kind: "compact-failed", text: "" };

export const newMapState =(): MapState => ({ msgId: "", unknown: 0 });

/** The event as clients may see it: a worker's tool inputs and shell launch messages and the base64 of images are dropped. Pure. */
export function publicEvent(ev: UiEvent): UiEvent {
  if ((ev.type === "user" || ev.type === "tool_result") && ev.images) return { ...ev, images: ev.images.map(({ data: _host, ...ref }) => ref) };
  if (ev.type !== "worker" || !(ev.toolUses || ev.shellLaunches)) return ev;
  const { shellLaunches: _host, toolUses, ...rest } = ev;
  return { ...rest, ...(toolUses ? { toolUses: toolUses.map(({ id, name }) => ({ id, name })) } : {}) };
}

/** Caps of an error result's text and of its `errors` list (a turn_end rides the ring and every client). */
export const RESULT_ERROR_MAX = 2000;
export const RESULT_ERRORS_MAX = 5;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((c): c is string => typeof c === "string") : []);

/** Known lines that carry nothing for the UI (control traffic is handled by the process; `conversation_reset` is followed by the new init). */
function isKnownSilent(m: Json): boolean {
  return m.type === "control_request" || m.type === "conversation_reset" || m.type === "control_response" || (m.type === "system" && m.subtype === "status");
}

function mapSystem(m: Json, st: MapState): UiEvent | null {
  switch (m.subtype) {
    case "init": {
      st.model = str(m.model);
      const memoryDir = m.memory_paths?.auto;
      return {
        type: "meta",
        sessionId: str(m.session_id),
        model: str(m.model),
        toolsCount: Array.isArray(m.tools) ? m.tools.length : 0,
        capabilities: strings(m.capabilities),
        cwd: str(m.cwd),
        unknown: st.unknown,
        slashCommands: strings(m.slash_commands),
        skills: strings(m.skills),
        ...(typeof m.permissionMode === "string" && m.permissionMode ? { permissionMode: m.permissionMode } : {}),
        ...(typeof memoryDir === "string" && memoryDir ? { memoryDir } : {}),
        ...(typeof m.claude_code_version === "string" && m.claude_code_version ? { claudeVersion: m.claude_code_version } : {}),
      };
    }
    case "compact_boundary": {
      const e = mapCompactBoundary(m, st);
      st.tokens = st.compact?.postTokens;
      return e;
    }
    case "api_retry":
    case "api_error": {
      // api_error nests the cause: { status, error: { type } }; api_retry has { error_status, error: "code" }.
      const nested = typeof m.error === "object" && m.error !== null ? (m.error as { type?: unknown }) : null;
      const status = num(m.error_status ?? m.status);
      return {
        type: "retry",
        attempt: num(m.attempt),
        max: num(m.max_retries),
        delayMs: num(m.retry_delay_ms),
        error: typeof m.error === "string" ? m.error : typeof nested?.type === "string" ? nested.type : JSON.stringify(m.error ?? m.error_status ?? null),
        ...(status ? { status } : {}),
      };
    }
    case "permission_denied":
      return { type: "denied", tool: str(m.tool_name) };
    default:
      return null;
  }
}

/** The input tokens of one API call; 0 without a usage. */
const inputTokens = (u: Json | undefined): number => num(u?.input_tokens) + num(u?.cache_read_input_tokens) + num(u?.cache_creation_input_tokens);

/** What Claude Code says in the host's own turn is for nobody. */
const SAID: ReadonlySet<UiEvent["type"]> = new Set(["message", "delta", "notice", "tool_result", "retry", "denied"]);

/** `e` as the chat may see it while the host's own turn is open: its command and answers are left out, its end is marked. Another turn still queued ahead of it passes as it is. */
function duringQuiet(e: UiEvent, st: MapState, quiet: QuietTurn): UiEvent | null {
  const { uuid } = quiet;
  if (e.type === "user") return e.uuid === uuid ? null : e;
  if (e.type === "turn_end") {
    if (e.userMessageUuid ? e.userMessageUuid !== uuid : st.turn !== undefined && st.turn !== uuid) return e;
    st.quiet = { ...quiet, on: false };
    st.turn = undefined;
    return { ...e, quiet: true };
  }
  if (e.type === "system" && e.kind === "compact") quiet.ok = true;
  return st.turn === uuid && SAID.has(e.type) ? null : e;
}

/**
 * Maps one parsed stdout line. Returns null for lines with nothing to show; unknown types bump `st.unknown`.
 * Never throws on odd input.
 */
export function mapLine(m: unknown, st: MapState = newMapState()): UiEvent | null {
  const e = mapAny(m, st);
  if (e?.type === "lifecycle" && e.state === "started") st.turn = e.commandUuid;
  if (e?.type === "user" && st.again?.[e.uuid]) {
    e.again = st.again[e.uuid];
    delete st.again[e.uuid];
  }
  // One that ended after the host stopped waiting for it is still nobody's.
  return e && st.quiet && (st.quiet.on || st.turn === st.quiet.uuid) ? duringQuiet(e, st, st.quiet) : e;
}

function mapAny(m: unknown, st: MapState): UiEvent | null {
  if (!m || typeof m !== "object" || Array.isArray(m)) {
    st.unknown++;
    return null;
  }
  const j = m as Json;
  if (j.type === "system" && j.subtype === "status" && typeof j.permissionMode === "string" && j.permissionMode) return { type: "mode", permissionMode: j.permissionMode };
  const phase = j.type === "system" ? TASK_PHASES[str(j.subtype)] : undefined;
  if (phase) {
    const e = mapTask(j, phase);
    if (!e) st.unknown++;
    return e;
  }
  if (typeof j.parent_tool_use_id === "string" && j.parent_tool_use_id) return mapWorker(j);
  if (j.type === "system" && j.subtype === "status" && j.status === "compacting") return { type: "system", kind: "compacting", text: "Compacting" };
  if (j.type === "system" && j.subtype === "status" && typeof j.compact_result === "string" && j.compact_result !== "success") return COMPACT_FAILED;
  if (j.type === "conversation_reset") st.tokens = undefined;
  if (isKnownSilent(j)) return null;
  switch (j.type) {
    case "system": {
      const e = mapSystem(j, st);
      if (!e) st.unknown++;
      return e;
    }
    case "command_lifecycle":
      return { type: "lifecycle", commandUuid: str(j.command_uuid), state: str(j.state) };
    case "stream_event":
      return mapStream(j, st);
    case "assistant": {
      const content = saidBlocks(j);
      const { text, marks, refs } = takeBlockMarks(content.map((b) => textOf([b])), "");
      const e: UiEvent = { type: "message", msgId: str(j.message?.id), text, toolUses: toolUsesOf(content), ...(marks.length ? { marks } : {}), ...(refs ? { refs } : {}) };
      // The message holds the whole block: what is still held must not be streamed after it.
      if (content.some((b) => b?.type === "text")) st.held = st.tail = undefined;
      if (typeof j.error === "string") e.error = j.error;
      const status = apiStatusOf(j);
      if (status) e.status = status;
      const model = j.message?.model;
      if (typeof model === "string" && model && model !== "<synthetic>") e.model = model;
      st.lastCall = callUsageOf(j) ?? st.lastCall;
      return e;
    }
    case "user":
      return mapUser(j, st);
    case "result": {
      const contextPct = contextPctOf(j, st.model, st.compact?.postTokens, st.lastCall);
      const calls = j.usage?.iterations;
      st.tokens = inputTokens((Array.isArray(calls) && calls.at(-1)) || st.lastCall) || st.tokens; // never `usage` itself: it sums every call of the turn
      st.compact = undefined;
      st.lastCall = undefined;
      const models = turnModelsOf(j);
      const garbled = st.garbled ?? 0;
      st.garbled = 0;
      return {
        type: "turn_end",
        subtype: str(j.subtype),
        isError: j.is_error === true,
        costUsd: num(j.total_cost_usd),
        durationMs: num(j.duration_ms),
        terminalReason: typeof j.terminal_reason === "string" ? j.terminal_reason : null,
        userMessageUuid: typeof j.user_message_uuid === "string" ? j.user_message_uuid : null,
        ...(contextPct !== null ? { contextPct } : {}),
        ...(models ? { models } : {}),
        ...(j.is_error === true ? { error: { text: str(j.result).slice(0, RESULT_ERROR_MAX), errors: strings(j.errors).map((e) => e.slice(0, RESULT_ERROR_MAX)).slice(-RESULT_ERRORS_MAX) } } : {}),
        ...(garbled ? { garbled } : {}),
      };
    }
    case "rate_limit_event": {
      const e = mapRateLimit(j);
      if (!e) st.unknown++;
      return e;
    }
    default:
      st.unknown++;
      return null;
  }
}
