import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { AttachmentRef } from "../attachments/attachments.types.ts";
import { withoutLabels } from "../attachments/picture.marks.ts";
import { claudeDir } from "../app.paths.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { TOOL_RESULT_PREVIEW_MAX } from "../host/chat.events.ts";
import { COMPACT_TEXT, commandLine,LOCAL_OUTPUT_RE, SUMMARY_RE, summaryPreview } from "../host/chat.events.tasks.ts";
import type { RowLink } from "../host/turn.links.ts";
import { parsePick, PICK_MARK, PICK_TOOL } from "../needs/pick.types.ts";
import { parseProof, PROOF_MARK, PROOF_TOOL } from "../proofs/proofs.types.ts";
import { explicitRef } from "../tasks/tasks.link.ts";
import { parentOf } from "../tasks/tasks.mirror.ts";
import { peerText } from "./peer.message.ts";
import { takeBlockMarks, type TopicMark } from "./topic.mark.ts";
import { queuedTurn } from "./transcript.queued.ts";
import { IMAGE_MARK, toolImagesOf, userImagesOf } from "./transcript.images.ts";

/** Bytes read per backwards step; a page never needs the whole file in memory. */
export const CHUNK_BYTES = 64 * 1024;
export const MAX_PAGE_LIMIT = 50;
export const DEFAULT_PAGE_LIMIT = 30;
/** Longest text kept per message; the rest is cut so one huge tool dump cannot bloat a page. */
export const MAX_TEXT_CHARS = 20_000;

const NEWLINE = 0x0a;
/** Raw key of a tool-result entry; inside JSON strings quotes are escaped, so it only matches the key (as ingest's isCandidate). */
const TOOL_RESULT_KEY = '"toolUseResult":';
const ERROR_MARK = '"is_error":true';
// Session ids are UUIDs; anything else never reaches the filesystem.
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface UiMessage {
  /** Entry uuid, or `offset:<n>` when the entry has none. */
  id: string;
  /** On an assistant row: the API's `message.id`, the same live and after a reload. */
  mid?: string;
  /** `notice`: a row nobody said (a compaction); readers of what was said leave it out. */
  role: "user" | "assistant" | "notice";
  ts: string | null;
  text: string;
  /** Set on a `notice`: the compaction row, as the live chat has it. */
  system?: "compact";
  /** Which compaction it is (the boundary's uuid), the live row's key too; unset when the entry names none. */
  tidy?: string;
  /** Capped preview of the compaction summary; unset when user text is not shown. */
  summary?: string;
  /** Where each task's part of `text` begins (topic.mark.ts); absent when none. */
  marks?: TopicMark[];
  /** Names of the tools the assistant called in this entry. */
  tools: string[];
  /** Its Agent/Task calls (hand-offs to a worker), so a reloaded chat still shows who got which task; absent when none. */
  agents?: TranscriptAgentCall[];
  /** Its other tool calls with the one input field a step line shows (path, command, pattern…), cut; absent when none. */
  steps?: TranscriptStep[];
  /** Images the owner attached (refs only, never base64); absent when none. */
  images?: AttachmentRef[];
  /** `text` is the owner's own, whatever it looks like (`turnMessages`); set for the page only. */
  own?: true;
  /** On an assistant row: uuids of the owner's messages it answers (turn.links.ts); set for the page only. */
  answers?: string[];
  /** On his row: what became of it; on an assistant row: `app` when the app began its turn and it names a task. Page only. */
  link?: RowLink;
}

/** True for a row somebody said: not a `notice`. */
export const isSaid = (m: UiMessage): m is UiMessage & { role: "user" | "assistant" } => m.role !== "notice";

/** One non-Agent tool call as a reloaded chat lists it. */
export interface TranscriptStep { id: string; name: string; input: Record<string, string | object[]>; /** The task the call names (`taskOf`). */ task?: number; /** Images its result returned (a screenshot); absent when none. */ images?: AttachmentRef[]; /** Set when the call failed, as on a live one. */ status?: "error"; /** The error of a failed call, or the result line a `proof_share` or pick card is drawn from. */ preview?: string }
/** Input fields a step line may show, first match wins (never a file's content or a prompt). */
const STEP_KEYS = ["command", "file_path", "notebook_path", "pattern", "description", "url", "query"] as const;
const STEP_INPUT_MAX = 300;

/** One hand-off as the transcript recorded it: the call id, and the input fields a worker card shows. */
export interface TranscriptAgentCall {
  id: string;
  input: { subagent_type?: string; description?: string; name?: string };
  /** The task the call names (`taskOf`); read from the brief, which the page never gets. */
  task?: number;
}

export interface TranscriptPage {
  /** Oldest first. */
  items: UiMessage[];
  /** Byte offset to pass as `before` for the previous page; null when the start of the file was reached. */
  before: number | null;
  /** Lines in this page's range that produced no message (unknown types, meta, tool results, bad JSON). */
  skipped: number;
}

export interface PageOptions {
  /** Cursor from a previous page; omit for the newest page. */
  before?: number | null;
  limit?: number;
  /** Show user text; defaults to the dashboard's `storePromptText` setting. */
  showUserText?: boolean;
}

export const isSafeSessionId = (id: unknown): id is string => typeof id === "string" && SESSION_ID.test(id);

/** Finds `<claudeDir>/projects/<project>/<id>.jsonl` by listing, never by building a path from a project key; newest copy wins. */
export function findTranscript(sessionId: string): string | null {
  if (!isSafeSessionId(sessionId)) return null;
  const root = join(claudeDir(), "projects");
  let dirs: string[];
  try {
    dirs = readdirSync(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`list ${root}: ${(err as Error).message}`, { cause: err });
  }
  let best: { path: string; mtime: number } | null = null;
  for (const dir of dirs) {
    const path = join(root, dir, `${sessionId}.jsonl`);
    try {
      const st = statSync(path);
      if (st.isFile() && (!best || st.mtimeMs > best.mtime)) best = { path, mtime: st.mtimeMs };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT" && (err as NodeJS.ErrnoException).code !== "ENOTDIR") {
        throw new Error(`stat ${path}: ${(err as Error).message}`, { cause: err });
      }
    }
  }
  return best?.path ?? null;
}

type Json = Record<string, any>; // transcript entries are untyped, internal to Claude Code and change between versions
const cut = (s: string) => (s.length > MAX_TEXT_CHARS ? `${s.slice(0, MAX_TEXT_CHARS)}...` : s);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Same user-prompt rule as the ingest parser: skip meta, tool results and entries without a uuid. */
function userText(e: Json): string | null {
  if (e.isMeta || e.toolUseResult !== undefined || !str(e.uuid)) return null;
  const c = withoutLabels(e.message?.content);
  if (typeof c === "string") return c;
  if (Array.isArray(c) && !c.some((b: Json) => b?.type === "tool_result")) {
    return c.filter((b: Json) => b?.type === "text").map((b: Json) => String(b.text ?? "")).join("\n");
  }
  return null;
}

/** Parses one transcript entry into a UI message, or null when it is not a user or assistant turn. `sessionId` keys its images. */
export function toMessage(e: Json, offset: number, showUserText: boolean, sessionId = ""): UiMessage | null {
  if (e.isSidechain) return null;
  const id = str(e.uuid) ?? `offset:${offset}`;
  const ts = str(e.timestamp);
  // A peer's message is a meta line (or, sent mid-turn, a queued attachment): kept, with its sender, so a reload shows it.
  const queued = e.attachment?.type === "queued_command";
  const peer = e.type === "user" || queued ? peerText(queued ? e.attachment.origin : e.origin, cut) : null;
  if (peer) return showUserText ? { id, role: "user", ts, text: peer, tools: [] } : null;
  if (queued) {
    const turn = queuedTurn(e);
    return turn ? toMessage(turn, offset, showUserText, sessionId) : null;
  }
  if (e.type === "user") {
    const said = userText(e);
    if (said === null || LOCAL_OUTPUT_RE.test(said)) return null;
    // Claude Code's own words after a compaction; rows from before it marked them are told by how they start.
    if (e.isCompactSummary === true || SUMMARY_RE.test(said)) {
      const tidy = str(e.parentUuid);
      return { id, role: "notice", ts, text: COMPACT_TEXT, tools: [], system: "compact", ...(tidy ? { tidy } : {}), ...(showUserText ? { summary: summaryPreview(said) } : {}) };
    }
    const text = commandLine(said) ?? said;
    const images = userImagesOf(e, sessionId, offset);
    return { id, role: "user", ts, text: showUserText ? cut(text) : "", tools: [], ...(images.length ? { images } : {}) };
  }
  if (e.type !== "assistant" || e.message?.model === "<synthetic>") return null;
  const blocks: Json[] = Array.isArray(e.message?.content) ? e.message.content : [];
  const { text, marks } = takeBlockMarks(blocks.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")), "\n");
  const uses = blocks.filter((b) => b?.type === "tool_use" && str(b.name));
  const tools = uses.map((b) => b.name as string);
  const agents = uses.filter((b) => (b.name === "Agent" || b.name === "Task") && str(b.id)).map((b) => ({ id: b.id as string, input: agentInput(b.input), ...taskOf(b) }));
  const steps = uses.filter((b) => b.name !== "Agent" && b.name !== "Task" && str(b.id)).map((b): TranscriptStep => {
    const i: Json = b.input && typeof b.input === "object" ? b.input : {};
    const k = STEP_KEYS.find((x) => typeof i[x] === "string" && i[x]);
    // A to-do list's line counts its items; their words stay in the transcript.
    const todos = b.name === "TodoWrite" && Array.isArray(i.todos) ? { todos: i.todos.map(() => ({})) } : null;
    return { id: b.id as string, name: b.name as string, input: todos ?? (k ? { [k]: String(i[k]).slice(0, STEP_INPUT_MAX) } : {}), ...taskOf(b) };
  });
  const kept = marks.filter((m) => m.at < MAX_TEXT_CHARS);
  const mid = str(e.message?.id);
  return text || tools.length ? { id, ...(mid ? { mid } : {}), role: "assistant", ts, text: cut(text),...(kept.length ? { marks: kept } : {}), tools,...(agents.length ? { agents } : {}), ...(steps.length ? { steps } : {}) } : null;
}

/** `{ task }` when a tool call names one: `task: T-n` or `parent: T-n` in what it says, else the task a filing merges into. */
function taskOf(call: Json): { task?: number } {
  const i = (call.input && typeof call.input === "object" ? call.input : {}) as Json;
  const said = [i.description, i.prompt, i.message].filter((v) => typeof v === "string").join("\n");
  for (const ref of [explicitRef(said), parentOf(said)]) if (ref && "id" in ref) return { task: ref.id };
  return String(call.name).endsWith("__request_file") && Number.isInteger(i.into) ? { task: i.into } : {};
}

/** The card fields of an Agent/Task input (never the prompt, which can be long and private), each cut like message text. */
function agentInput(input: unknown): TranscriptAgentCall["input"] {
  const i = (input && typeof input === "object" ? input : {}) as Json;
  const out: TranscriptAgentCall["input"] = {};
  for (const k of ["subagent_type", "description", "name"] as const) if (typeof i[k] === "string" && i[k]) out[k] = cut(i[k]);
  return out;
}

/** Each tool result of the entry: its call id, its text, and whether the call failed. */
function resultsOf(e: Json): { id: string; text: string; failed: boolean }[] {
  const blocks: Json[] = Array.isArray(e.message?.content) ? e.message.content : [];
  return blocks.flatMap((b) => {
    if (b?.type !== "tool_result" || !str(b.tool_use_id)) return [];
    const text = Array.isArray(b.content) ? b.content.map((c: Json) => (c?.type === "text" ? String(c.text) : "")).join("") : String(b.content ?? "");
    return [{ id: b.tool_use_id as string, text, failed: b.is_error === true }];
  });
}

/** `m` with what its steps' results returned: images, a failure with its capped error, and a kept result line. */
function withStepResults(m: UiMessage | null, toolImages: Map<string, AttachmentRef[]>, errors: Map<string, string>, kept: Map<string, string>): UiMessage | null {
  if (!m?.steps || !(toolImages.size || errors.size || kept.size)) return m;
  return {
    ...m,
    steps: m.steps.map((s): TranscriptStep => {
      const images = toolImages.get(s.id);
      const error = errors.get(s.id);
      const preview = error ?? (s.name === PROOF_TOOL || s.name === PICK_TOOL ? kept.get(s.id) : undefined);
      return { ...s, ...(images ? { images } : {}), ...(error === undefined ? {} : { status: "error" }), ...(preview ? { preview } : {}) };
    }),
  };
}

function readAt(fd: number, start: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  const n = readSync(fd, buf, 0, length, start);
  return n === length ? buf : buf.subarray(0, n);
}

/** File offset just past the last newline before `end` (0 when there is none), reading backwards CHUNK_BYTES at a time. */
export function lastLineEnd(fd: number, end: number): number {
  for (let pos = end; pos > 0; ) {
    const start = Math.max(0, pos - CHUNK_BYTES);
    const i = readAt(fd, start, pos - start).lastIndexOf(NEWLINE);
    if (i >= 0) return start + i + 1;
    pos = start;
  }
  return 0;
}

/**
 * Newest-first paging over a transcript: `limit` messages ending before byte offset `before` (default: the last complete line).
 * Offsets of earlier bytes never change when the file is appended, so a cursor stays valid.
 */
export function readPage(path: string, opts: PageOptions = {}): TranscriptPage {
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? DEFAULT_PAGE_LIMIT)), MAX_PAGE_LIMIT);
  const showUserText = opts.showUserText ?? loadConfigSync().storePromptText ?? true;
  const fd = openSync(path, "r");
  try {
    const size = statSync(path).size;
    let end = Math.min(opts.before ?? size, size);
    // A line still being written has no newline yet; leave it for the next fetch (found chunk by chunk, not byte by byte).
    if (opts.before == null) end = lastLineEnd(fd, end);
    const found: UiMessage[] = [];
    const sessionId = basename(path, ".jsonl");
    // Tool results come after their call in the file, so reading backwards meets them first; their images wait here for the step.
    const toolImages = new Map<string, AttachmentRef[]>();
    const errors = new Map<string, string>(); // the calls that failed, with their error
    const kept = new Map<string, string>(); // and proof and pick lines, the only other result texts a reload keeps
    let skipped = 0;
    const userIds = new Set<string>(); // a message that waited and also has a user line shows once
    let cursor: number | null = end;
    let carry = Buffer.alloc(0); // bytes of a line whose start is further back
    let pos = end;
    const take = (line: Buffer, offset: number): boolean => {
      if (!line.length) return false;
      let msg: UiMessage | null = null;
      try {
        // A tool result never becomes a message (userText) and is often huge: skip it before parsing, unless it holds an image, a failure, a proof or a pick.
        if (!line.includes(TOOL_RESULT_KEY)) msg = withStepResults(toMessage(JSON.parse(line.toString("utf8")), offset, showUserText, sessionId), toolImages, errors, kept);
        else {
          if (line.includes(IMAGE_MARK)) for (const [id, refs] of toolImagesOf(JSON.parse(line.toString("utf8")), sessionId, offset)) toolImages.set(id, refs);
          if (line.includes(ERROR_MARK) || line.includes(PROOF_MARK) || line.includes(PICK_MARK)) {
            for (const r of resultsOf(JSON.parse(line.toString("utf8")))) {
              if (r.failed) errors.set(r.id, r.text.slice(0, TOOL_RESULT_PREVIEW_MAX));
              else if (parseProof(r.text) || parsePick(r.text)) kept.set(r.id, r.text);
            }
          }
        }
      } catch {
        msg = null; // a bad line is counted in `skipped`, not fatal
      }
      if (msg && !(msg.role === "user" && userIds.has(msg.id))) {
        if (msg.role === "user") userIds.add(msg.id);
        found.push(msg);
      } else skipped++;
      cursor = offset;
      return found.length >= limit;
    };
    let full = false;
    while (pos > 0 && !full) {
      const start = Math.max(0, pos - CHUNK_BYTES);
      const data = Buffer.concat([readAt(fd, start, pos - start), carry]);
      // Offsets of every line start inside `data` (data[0] sits at file offset `start`).
      const starts = [0];
      for (let i = 0; i < data.length; i++) if (data[i] === NEWLINE) starts.push(i + 1);
      const first = start === 0 ? 0 : 1; // without a newline before it, the first piece may be cut off
      for (let k = starts.length - 1; k >= first && !full; k--) {
        const from = starts[k]!;
        const to = k + 1 < starts.length ? starts[k + 1]! - 1 : data.length;
        full = take(data.subarray(from, to), start + from);
      }
      carry = first === 1 ? data.subarray(0, (starts[1] ?? data.length + 1) - 1) : Buffer.alloc(0);
      pos = start;
    }
    return { items: found.reverse(), before: full && cursor ? cursor : null, skipped };
  } finally {
    closeSync(fd);
  }
}
