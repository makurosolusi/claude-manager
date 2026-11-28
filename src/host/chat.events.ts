/**
 * Pure mapping from `claude` stream-json stdout lines to UI events (spec §5.2, plus `command_lifecycle` from the
 * spike). Shapes marked "synthetic" in PLAN/11 (deltas, api_retry, permission_denied) follow the Agent SDK protocol
 * and are unverified against a logged-in run.
 */

/** A tool call the assistant started. */
export interface ToolUse {
  id: string;
  name: string;
  input: unknown;
}

/** One event the host fans out to clients. */
export type UiEvent =
  | { type: "meta"; sessionId: string; model: string; toolsCount: number; capabilities: string[]; cwd: string; unknown: number }
  | { type: "lifecycle"; commandUuid: string; state: string }
  | { type: "delta"; msgId: string; kind: "text" | "thinking"; text: string }
  | { type: "message"; msgId: string; text: string; toolUses: ToolUse[]; error?: string }
  | { type: "tool_result"; toolUseId: string; isError: boolean; preview: string }
  | { type: "user"; uuid: string; text: string }
  | { type: "notice"; text: string }
  | { type: "worker"; parentToolUseId: string; kind: string }
  | { type: "retry"; attempt: number; max: number; delayMs: number; error: string }
  | { type: "denied"; tool: string }
  /** Made by the host, never mapped from stdout: a resume restored the vault copy, followed a crash, or a host restart. */
  | { type: "system"; kind: "restored" | "restarted" | "host-restart"; text: string }
  | {
      type: "turn_end";
      subtype: string;
      isError: boolean;
      costUsd: number;
      durationMs: number;
      terminalReason: string | null;
      userMessageUuid: string | null;
    };

/** Per-child mapping state: the open stream message id and the count of dropped unknown lines. */
export interface MapState {
  msgId: string;
  unknown: number;
}

export const newMapState = (): MapState => ({ msgId: "", unknown: 0 });

/** Max tool_result preview, in characters. */
export const TOOL_RESULT_PREVIEW_MAX = 2048;

type Json = Record<string, any>;

const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Joins the text of a string or a content-block array. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
}

const preview = (s: string) => (s.length > TOOL_RESULT_PREVIEW_MAX ? s.slice(0, TOOL_RESULT_PREVIEW_MAX) + "…" : s);

/** Known lines that carry nothing for the UI (control traffic is handled by the process, not here). */
function isKnownSilent(m: Json): boolean {
  return m.type === "control_request" || m.type === "control_response" || (m.type === "system" && m.subtype === "status");
}

function mapStream(m: Json, st: MapState): UiEvent | null {
  const ev = m.event ?? {};
  if (ev.type === "message_start") {
    st.msgId = str(ev.message?.id);
    return null;
  }
  if (ev.type !== "content_block_delta") return null; // block start/stop and message stop add nothing
  const d = ev.delta ?? {};
  if (d.type === "text_delta") return { type: "delta", msgId: st.msgId, kind: "text", text: str(d.text) };
  if (d.type === "thinking_delta") return { type: "delta", msgId: st.msgId, kind: "thinking", text: str(d.thinking) };
  return null; // input_json_delta etc.: the full tool_use arrives in the `assistant` line
}

function mapUser(m: Json): UiEvent | null {
  const content = m.message?.content;
  if (m.isReplay) return { type: "user", uuid: str(m.uuid), text: textOf(content) };
  const tr = Array.isArray(content) ? content.find((b) => b?.type === "tool_result") : undefined;
  if (tr) {
    return { type: "tool_result", toolUseId: str(tr.tool_use_id), isError: tr.is_error === true, preview: preview(textOf(tr.content)) };
  }
  const text = textOf(content);
  return text ? { type: "notice", text } : null; // e.g. "[Request interrupted by user]"
}

function mapSystem(m: Json, st: MapState): UiEvent | null {
  switch (m.subtype) {
    case "init":
      return {
        type: "meta",
        sessionId: str(m.session_id),
        model: str(m.model),
        toolsCount: Array.isArray(m.tools) ? m.tools.length : 0,
        capabilities: Array.isArray(m.capabilities) ? m.capabilities.filter((c: unknown) => typeof c === "string") : [],
        cwd: str(m.cwd),
        unknown: st.unknown,
      };
    case "api_retry":
      return {
        type: "retry",
        attempt: num(m.attempt),
        max: num(m.max_retries),
        delayMs: num(m.retry_delay_ms),
        error: typeof m.error === "string" ? m.error : JSON.stringify(m.error ?? m.error_status ?? null),
      };
    case "permission_denied":
      return { type: "denied", tool: str(m.tool_name) };
    default:
      return null;
  }
}

/**
 * Maps one parsed stdout line. Returns null for lines with nothing to show; unknown types bump `st.unknown`.
 * Never throws on odd input.
 */
export function mapLine(m: unknown, st: MapState = newMapState()): UiEvent | null {
  if (!m || typeof m !== "object" || Array.isArray(m)) {
    st.unknown++;
    return null;
  }
  const j = m as Json;
  if (typeof j.parent_tool_use_id === "string" && j.parent_tool_use_id) {
    return { type: "worker", parentToolUseId: j.parent_tool_use_id, kind: str(j.type) };
  }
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
      const content: Json[] = Array.isArray(j.message?.content) ? j.message.content : [];
      const toolUses = content
        .filter((b) => b?.type === "tool_use")
        .map((b) => ({ id: str(b.id), name: str(b.name), input: b.input ?? null }));
      const e: UiEvent = { type: "message", msgId: str(j.message?.id), text: textOf(content), toolUses };
      if (typeof j.error === "string") e.error = j.error;
      return e;
    }
    case "user":
      return mapUser(j);
    case "result":
      return {
        type: "turn_end",
        subtype: str(j.subtype),
        isError: j.is_error === true,
        costUsd: num(j.total_cost_usd),
        durationMs: num(j.duration_ms),
        terminalReason: typeof j.terminal_reason === "string" ? j.terminal_reason : null,
        userMessageUuid: typeof j.user_message_uuid === "string" ? j.user_message_uuid : null,
      };
    default:
      st.unknown++;
      return null;
  }
}
