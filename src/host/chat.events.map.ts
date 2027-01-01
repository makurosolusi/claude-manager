/** Line mappers for `chat.events.ts`: subagent, stream and user lines, and the context fill of a result. Pure. */
import { eventImageOf, imagesOfContent, type EventImage } from "../attachments/attachments.blocks.ts";
import { withoutLabels } from "../attachments/picture.marks.ts";
import { parsePeer, peerText } from "../managers/peer.message.ts";
import { fenceAfter, heldBack, tailHeld, tailWithoutMarks, takeMarks } from "../managers/topic.mark.ts";
import { stripRef } from "../tasks/reply.line.ts";
import { TURN_END_PREFIX } from "../policy/turn.end.ts";
import { GATE_FEEDBACK_PREFIX } from "../verify/verify.types.ts";
import { contextWindow } from "../server/context.window.ts";
import { mapCommandUser } from "./chat.events.tasks.ts";
import { SHELL_LAUNCHED_RE } from "./shells.types.ts";
import type { MapState, ToolUse, UiEvent } from "./chat.events.ts";

/** Max tool_result preview, in characters. */
export const TOOL_RESULT_PREVIEW_MAX = 2048;

export type Json = Record<string, any>;

export const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
export const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Joins the text of a string or a content-block array. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
}

/** Claude Code's own fixed prefix of an API failure's text ("API Error: 402 Insufficient Balance ..."). */
const API_ERROR_RE = /^API Error: (\d{3})\b/;

/**
 * The HTTP status of an `assistant` line that carries an API error, or undefined. A provider's own refusal (402 from a
 * proxy) has no code of its own: Claude Code writes `error: "unknown"` and the status only here. The transcript keeps it
 * as `apiErrorStatus`; that the stream-json line has the field too is not proven, so without it the number is read from
 * the CLI's own prefix, and only on a line with an `error`: the model quoting such a line is never a failure.
 */
export function apiStatusOf(j: Json): number | undefined {
  if (typeof j.error !== "string") return undefined;
  return num(j.apiErrorStatus ?? j.api_error_status) || Number(API_ERROR_RE.exec(textOf(j.message?.content))?.[1]) || undefined;
}

const cap = (s: string, max: number) => (s.length > max ? s.slice(0, max) + "…" : s);
const preview = (s: string) => cap(s, TOOL_RESULT_PREVIEW_MAX);

export const toolUsesOf = (content: Json[]): ToolUse[] =>
  content.filter((b) => b?.type === "tool_use").map((b) => ({ id: str(b.id), name: str(b.name), input: b.input ?? null }));

/**
 * Context fill of the last request: (input + cache read + cache write) ÷ the window, in percent. The window is
 * `modelUsage[*].contextWindow` (present on every 2.1.332 result, PLAN/13 F11), else estimated from the model id.
 * The request is the result's last `iterations` entry, else `lastCall` (the usage of the turn's last main-thread
 * `assistant` line), else `result.usage`: the CLI sums `result.usage` over every API call of a turn, so a multi-call
 * turn would read far above the real fill (T-877).
 * An all-zero usage (the `/compact` result) counts as `fallbackUsed` when given, else as no usage. Null without usage.
 */
export function contextPctOf(result: Json, model = "", fallbackUsed?: number, lastCall?: Json): number | null {
  const iters = result.usage?.iterations;
  const u = Array.isArray(iters) && iters.length ? iters[iters.length - 1] : lastCall ?? result.usage;
  if (!u || typeof u !== "object") return null;
  const used = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens) || fallbackUsed || 0;
  if (!used && result.local_command) return null; // a local command made no request: 0 would be wrong
  const windows = Object.values(result.modelUsage ?? {}).map((m) => num((m as Json)?.contextWindow)).filter((w) => w > 0);
  const window = windows[0] ?? contextWindow(model || Object.keys(result.modelUsage ?? {})[0] || "", used);
  return Math.min(100, Math.round((used / window) * 1000) / 10);
}

/** The usage of a main-thread `assistant` line (its API call); undefined when it has no input count (a `<synthetic>` line's zeros). */
export const callUsageOf = (j: Json): Json | undefined => {
  const u = j.message?.usage;
  if (!u || typeof u !== "object" || Array.isArray(u)) return undefined;
  return num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens) > 0 ? u : undefined;
};

export function mapWorker(j: Json): UiEvent {
  const ev: Extract<UiEvent, { type: "worker" }> = { type: "worker", parentToolUseId: j.parent_tool_use_id, kind: str(j.type) };
  if (str(j.agent_id)) ev.agentId = j.agent_id;
  const content: Json[] = Array.isArray(j.message?.content) ? j.message.content : [];
  const uses = j.type === "assistant" ? toolUsesOf(content) : [];
  if (uses.length) ev.toolUses = uses;
  const results = j.type === "user" ? content.filter((b) => b?.type === "tool_result") : [];
  if (results.length) ev.toolResults = results.map((b) => str(b.tool_use_id));
  const failed = results.filter((b) => b.is_error === true).map((b) => str(b.tool_use_id));
  if (failed.length) ev.toolErrors = failed;
  const launches = results.map((b) => ({ toolUseId: str(b.tool_use_id), preview: preview(textOf(b.content)) })).filter((l) => SHELL_LAUNCHED_RE.test(l.preview));
  if (launches.length) ev.shellLaunches = launches;
  const status = apiStatusOf(j);
  if (status) ev.apiStatus = status;
  return ev;
}

/** The streamed text that can go out now: a line's start, and what follows a sentence, waits while it may still be a task marker. */
function unmarked(chunk: string, st: MapState): string {
  let out = "";
  for (const c of chunk) {
    st.line = (st.line ?? "") + c;
    // In a code block nothing is a mark.
    if (st.fence) out += c;
    else if (st.held === null) {
      const tail = (st.tail ?? "") + c;
      if (tailHeld(st.line, tail)) st.tail = tail;
      else {
        out += tailWithoutMarks(tail);
        st.tail = undefined;
      }
    } else {
      const line = (st.held ?? "") + c;
      if (c !== "\n" && heldBack(line)) st.held = line;
      else {
        out += takeMarks(line).text;
        st.held = null;
      }
    }
    if (c === "\n") {
      st.fence = fenceAfter(st.line, st.fence);
      st.line = "";
      st.held = undefined;
    }
  }
  return out;
}

/** The next streamed text begins a block, outside any code. */
const newBlock = (st: MapState): void => void (st.held = st.tail = st.fence = st.line = undefined);

const textDelta = (st: MapState, text: string): UiEvent | null => (text ? { type: "delta", msgId: st.msgId, kind: "text", text } : null);

export function mapStream(m: Json, st: MapState): UiEvent | null {
  const ev = m.event ?? {};
  if (ev.type === "message_start") {
    st.msgId = str(ev.message?.id);
    newBlock(st);
    return null;
  }
  if (ev.type === "content_block_stop") {
    const rest = st.held ? takeMarks(st.held).text : (st.tail ?? "");
    newBlock(st);
    return textDelta(st, rest);
  }
  if (ev.type !== "content_block_delta") return null; // block start and message stop add nothing
  const d = ev.delta ?? {};
  if (d.type === "text_delta") return textDelta(st, unmarked(str(d.text), st));
  // Only that it thinks, never what: the words end here. Narration cannot be told from it yet; its `assistant` line brings it.
  if (d.type === "thinking_delta") return { type: "delta", msgId: st.msgId, kind: "thinking", text: "" };
  return null; // input_json_delta etc.: the full tool_use arrives in the `assistant` line
}

/** The harness's resize hint for an image ("[Image: original 390x2976, displayed at 262x2000. Multiply coordinates by 1.49 ...]"): model-facing metadata, never a notice. */
const IMAGE_HINT_RE = /^\[Image: original [^\]\n]*\]$/;
export const isImageHint = (text: string): boolean => {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((l) => IMAGE_HINT_RE.test(l));
};

export function mapUser(m: Json, st: MapState): UiEvent | null {
  const raw = m.message?.content;
  const content = withoutLabels(raw); // the picture labels are the host's words, not the owner's
  const command = mapCommandUser(m, textOf(content), st);
  if (command !== undefined) return command;
  const peer = peerText(m.origin) ?? (parsePeer(textOf(content)) ? textOf(content) : null);
  if (peer) return { type: "user", uuid: str(m.uuid), text: peer };
  if (m.isReplay) {
    const uuid = str(m.uuid);
    // The refs noted at send win: Claude Code echoes a shrunken copy of a large picture, which no row names. The echo's copy
    // only fills an index with no noted ref (a turn the host did not store).
    const found = imagesOfContent(raw).filter((f) => f.toolUseId === null);
    const noted = st.sent?.[uuid] ?? [];
    const images: EventImage[] = [...noted, ...found.slice(noted.length).map(eventImageOf)];
    if (st.sent?.[uuid]) delete st.sent[uuid];
    let parts = st.parts?.[uuid];
    if (parts) delete st.parts![uuid];
    // The ref line is for the manager only. It ends the text, so only the length the parts hold for it changes.
    const said = textOf(content), text = stripRef(said);
    if (parts && parts.len === said.length) parts = { ...parts, len: text.length };
    return { type: "user", uuid, text, ...(images.length ? { images } : {}), ...(parts ? { parts } : {}) };
  }
  const tr = Array.isArray(content) ? content.find((b) => b?.type === "tool_result") : undefined;
  if (tr) {
    const images = imagesOfContent([tr]).map(eventImageOf);
    return { type: "tool_result", toolUseId: str(tr.tool_use_id), isError: tr.is_error === true, preview: preview(textOf(tr.content)), ...(images.length ? { images } : {}) };
  }
  const text = textOf(content);
  // The verify-stop blocks talk to the manager only: it reads them from the hook, the owner's chat shows nothing.
  if (text.includes(GATE_FEEDBACK_PREFIX) || text.includes(TURN_END_PREFIX)) return null;
  return text && !isImageHint(text) ? { type: "notice", text } : null; // e.g. "[Request interrupted by user]"
}
