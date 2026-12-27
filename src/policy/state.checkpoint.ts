import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withoutLabels } from "../attachments/picture.marks.ts";
import { brainDir, ensureBrainDir } from "../brain/brain.paths.ts";
import { shortBlock } from "../tasks/matter.line.ts";
import { openTitles } from "../tasks/tasks.open.ts";
import { appDir } from "../app.paths.ts";
import { listRecords } from "../verify/verify.store.ts";
import { CHECKPOINT_LIST_MAX, type CheckpointFile } from "../verify/verify.types.ts";
import { projectKeyOf } from "../host/pins.ts";
import { beatKey } from "./heartbeat.ts";
import { ownWords } from "./own.words.ts";
import { commandSummary, redactSecrets } from "./secret.redact.ts";
import type { HookInput } from "./policy.types.ts";

// The deterministic checkpoint of a main session (`brain/<project>/_checkpoint.json`): what a compaction must not lose.
// Written at CHECKPOINT_PCT of the context window and again on PreCompact; nothing here calls a model.

/** Context use (percent) at which the checkpoint is first written. */
export const CHECKPOINT_PCT = 70;
/** Most characters of the checkpoint text in PreCompact stdout. */
export const CHECKPOINT_TEXT_MAX = 2000;
/** How much of the transcript's end is scanned for todos and edited files. */
const TAIL_BYTES = 1024 * 1024;
const REFS_MAX = 10;
const LINE_MAX = 160;

export const checkpointPath = (projectKey: string) => join(brainDir(projectKey), "_checkpoint.json");

export interface CheckpointSource {
  session: string;
  /** The manager's id in tasks.db and the verify store (the host session, else the session id). */
  managerId: string;
  projectKey: string;
  transcript?: string | null;
  contextPct: number;
  by: CheckpointFile["by"];
  now: number;
}

const cut = (s: string, n = LINE_MAX) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The last `bytes` of a file; the first, partial line fails the JSON parse and is skipped by the callers. */
function tail(path: string, bytes = TAIL_BYTES): string {
  const size = statSync(path).size;
  const len = Math.min(size, bytes);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf8");
}

/** Open todos (the last TodoWrite list, or the TaskCreate subjects after it), edited files and shell commands (both newest first) from the transcript's tail. */
export function transcriptTail(path: string): { tasks: string[]; refs: string[]; commands: string[] } {
  const commands: string[] = [];
  let todos: string[] = [];
  const created: string[] = [];
  const edited: string[] = [];
  for (const line of tail(path).split("\n")) {
    let e: { type?: unknown; message?: { content?: unknown } };
    try {
      e = JSON.parse(line);
    } catch {
      continue; // the cut first line, or one still being written
    }
    if (e?.type !== "assistant" || !Array.isArray(e.message?.content)) continue;
    for (const b of e.message.content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
      if (b?.type !== "tool_use" || !b.input) continue;
      if (b.name === "TodoWrite" && Array.isArray(b.input.todos)) {
        todos = (b.input.todos as { content?: unknown; status?: unknown }[]).filter((t) => t.status !== "completed" && typeof t.content === "string").map((t) => cut(String(t.content)));
        created.length = 0;
      } else if (b.name === "TaskCreate" && typeof b.input.subject === "string") created.push(cut(b.input.subject));
      else if (["Edit", "Write", "MultiEdit"].includes(String(b.name)) && typeof b.input.file_path === "string") edited.push(b.input.file_path);
      else if (b.name === "Bash" && typeof b.input.command === "string") commands.push(b.input.command);
    }
  }
  return { tasks: [...todos, ...created].slice(-CHECKPOINT_LIST_MAX), refs: [...new Set(edited.reverse())].slice(0, REFS_MAX), commands: commands.reverse() };
}

/** What the decision log holds of a decision, as far as a hand-over needs it. */
export interface LoggedDecision { id: string; decision?: unknown; worker?: unknown; summary?: unknown; reason?: unknown }

/**
 * This manager's newest decisions (newest first), from the tail of decisions.jsonl. Read here, not through
 * decisions.log.ts: that module pulls the secret masker and the server types onto the hook's start path.
 */
export function decisionsOf(managerId: string, path = join(appDir(), "decisions.jsonl")): LoggedDecision[] {
  if (!existsSync(path)) return [];
  const found: LoggedDecision[] = [];
  for (const line of tail(path).split("\n").reverse()) {
    try {
      const d = JSON.parse(line) as LoggedDecision & { managerId?: unknown };
      if (d.managerId === managerId && typeof d.id === "string") found.push(d);
    } catch {
      continue; // the cut first line or one still being written
    }
  }
  return found.slice(0, CHECKPOINT_LIST_MAX);
}
export const decisionIds = (managerId: string, path?: string): string[] => decisionsOf(managerId, path).map((d) => d.id);

/** Longest owner order kept, in characters. */
export const ORDER_MAX = 300;

/** A checkpoint with the owner's latest order, which the frozen file shape has no field for: it is carried in the printed text only. */
export type CheckpointView = CheckpointFile & { order?: string };

/** How far back his messages are looked for, step by step: one long tool result can fill the first window. */
export const ORDER_WINDOWS: readonly number[] = [TAIL_BYTES, 8 * TAIL_BYTES, 64 * TAIL_BYTES];
// Raw markers: inside JSON strings quotes are escaped, so they only match keys. They keep huge tool results from being parsed.
const USER = '"type":"user"';
const QUEUED = '"type":"queued_command"';
const TOOL_RESULT = '"toolUseResult":';

/** One message of the owner in a transcript, secrets masked. `at`: epoch ms, 0 when the line has no time. */
export interface OwnerMessage { uuid: string; at: number; text: string }
interface Origin { kind?: unknown }
interface UserRow {
  type?: unknown; uuid?: unknown; timestamp?: unknown; isMeta?: unknown; isSidechain?: unknown; isCompactSummary?: unknown; origin?: Origin; message?: { content?: unknown };
  /** A message sent while Claude was working. */
  attachment?: { type?: unknown; prompt?: unknown; isMeta?: unknown; origin?: Origin };
}

/** Takes off what the app put before the first message of a chat (`withoutBriefing`). Passed in: this file is on every hook's start path, which loads nothing of src/control. */
type Strip = (text: string) => string;
const asIs: Strip = (text) => text;

/** The owner's own words in one transcript line, or null: the app's, another agent's and a machine's texts are not his. */
function ownerMessage(line: string, strip: Strip): OwnerMessage | null {
  if (line.includes(TOOL_RESULT) || !(line.includes(USER) || line.includes(QUEUED))) return null;
  let e: UserRow;
  try {
    e = JSON.parse(line) as UserRow;
  } catch {
    return null; // the cut first line or one still being written
  }
  const queued = e.attachment?.type === "queued_command" ? e.attachment : null;
  if ((!queued && e.type !== "user") || e.isMeta || e.isSidechain || e.isCompactSummary || queued?.isMeta) return null;
  const origin = (queued ?? e).origin;
  if (origin && origin.kind !== "human") return null;
  const c = withoutLabels(queued ? queued.prompt : e.message?.content);
  const text = typeof c === "string" ? c : Array.isArray(c) && !c.some((b) => b?.type === "tool_result") ? c.filter((b) => b?.type === "text").map((b) => String(b.text)).join("\n") : "";
  const words = ownWords(strip(text).trim());
  return words ? { uuid: typeof e.uuid === "string" ? e.uuid : "", at: Date.parse(String(e.timestamp)) || 0, text: redactSecrets(shortBlock(words)) } : null;
}

/** The owner's last `max` messages in the transcript, oldest first. Throws when it can't be read. */
export function ownerMessages(transcript: string, max: number, strip = asIs): OwnerMessage[] {
  const size = statSync(transcript).size;
  let found: OwnerMessage[] = [];
  for (const bytes of ORDER_WINDOWS) {
    found = tail(transcript, bytes).split("\n").flatMap((l) => ownerMessage(l, strip) ?? []).slice(-max);
    if (found.length >= max || size <= bytes) break;
  }
  return found;
}

/** The owner's last own message in the transcript on one line, secrets masked, ≤ ORDER_MAX; "" when none. */
export function lastOrder(transcript: string | null | undefined, strip = asIs): string {
  if (!transcript) return "";
  try {
    return commandSummary(ownerMessages(transcript, 1, strip)[0]?.text ?? "", ORDER_MAX);
  } catch (err) {
    process.stderr.write(`claude-manager hook: owner order skipped (${(err as Error).message})\n`);
    return "";
  }
}

/** Builds the checkpoint from the task store (else the transcript tail), the verify store and the decision log. */
export function buildCheckpoint(s: CheckpointSource): CheckpointFile {
  let fromTail: Pick<ReturnType<typeof transcriptTail>, "tasks" | "refs"> = { tasks: [], refs: [] };
  try {
    if (s.transcript) fromTail = transcriptTail(s.transcript);
  } catch (err) {
    process.stderr.write(`claude-manager hook: transcript tail skipped (${(err as Error).message})\n`);
  }
  const openTasks = openTitles("managers", s.managerId, CHECKPOINT_LIST_MAX).map((t) => cut(t));
  return {
    v: 1, session: s.session, at: new Date(s.now).toISOString(), contextPct: s.contextPct, by: s.by,
    openTasks: (openTasks.length ? openTasks : fromTail.tasks).slice(0, CHECKPOINT_LIST_MAX),
    decisions: decisionIds(s.managerId),
    pendingVerifications: listRecords(s.managerId).filter((r) => r.need === "verify" && !r.resolved).map((r) => r.rid).slice(-CHECKPOINT_LIST_MAX),
    refs: fromTail.refs,
  };
}

/** Writes the checkpoint atomically (0600) into the project's brain dir. */
export function writeCheckpoint(projectKey: string, cp: CheckpointFile): void {
  const path = join(ensureBrainDir(projectKey), "_checkpoint.json");
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(cp)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write checkpoint ${path}: ${(err as Error).message}`, { cause: err });
  }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The project's checkpoint, or null when there is none or it is not a v1 file. */
export function readCheckpoint(projectKey: string): CheckpointFile | null {
  let text: string;
  try {
    text = readFileSync(checkpointPath(projectKey), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read checkpoint ${checkpointPath(projectKey)}: ${(err as Error).message}`, { cause: err });
  }
  try {
    const j = JSON.parse(text) as Partial<CheckpointFile> | null;
    if (!j || j.v !== 1 || typeof j.session !== "string") return null;
    return { v: 1, session: j.session, at: String(j.at ?? ""), contextPct: Number(j.contextPct) || 0, by: j.by === "llm" ? "llm" : "deterministic", openTasks: strings(j.openTasks), decisions: strings(j.decisions), pendingVerifications: strings(j.pendingVerifications), refs: strings(j.refs) };
  } catch {
    return null; // a torn file: the next checkpoint rewrites it
  }
}

/** The checkpoint as PreCompact stdout ("" when it holds nothing), at most `max` characters: tasks first, then pending verifications, workers, decisions, files. */
export function checkpointText(cp: CheckpointView, workers: string[], max = CHECKPOINT_TEXT_MAX): string {
  const sections: [string, string[]][] = [
    ["Latest owner order", cp.order ? [cp.order] : []], ["Open tasks", cp.openTasks], ["Pending verifications (clear or label [unverified r-…])", cp.pendingVerifications], ["Running workers", workers],
    ["Decisions this session (ids)", cp.decisions], ["Files in play", cp.refs],
  ];
  let out = `Checkpoint (${cp.by}, context ${cp.contextPct}%):`;
  for (const [title, lines] of sections) {
    if (!lines.length) continue;
    const head = `\n${title}:`;
    if (out.length + head.length + 4 > max) break;
    out += head;
    for (const [i, l] of lines.entries()) {
      const line = `\n- ${l}`;
      if (out.length + line.length > max) {
        out += `\n(${lines.length - i} more)`;
        break;
      }
      out += line;
    }
  }
  return out.includes("\n") ? out.slice(0, max) : ""; // a header with nothing under it says nothing
}

type Env = Record<string, string | undefined>;

/** Builds and writes the checkpoint of the main session in `input` at `pct`; returns it, or null when the input names no project or session. */
export function snapshot(input: HookInput & { transcript_path?: unknown; cwd?: unknown }, env: Env, pct: number, by: CheckpointFile["by"], now = Date.now()): CheckpointFile | null {
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : env.CLAUDE_PROJECT_DIR;
  const session = typeof input.session_id === "string" ? input.session_id : "";
  const managerId = beatKey(input, env) ?? session;
  if (!cwd || !session || !managerId) return null;
  const projectKey = projectKeyOf(cwd);
  const transcript = typeof input.transcript_path === "string" && input.transcript_path ? input.transcript_path : null;
  const cp = buildCheckpoint({ session, managerId, projectKey, transcript, contextPct: Math.round(pct), by, now });
  writeCheckpoint(projectKey, cp);
  return cp;
}
