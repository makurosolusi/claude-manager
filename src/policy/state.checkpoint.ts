import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { brainDir, ensureBrainDir } from "../brain/brain.paths.ts";
import { listTasks } from "../tasks/tasks.store.ts";
import { OPEN_STATUSES } from "../tasks/tasks.types.ts";
import { appDir } from "../app.paths.ts";
import { listRecords } from "../verify/verify.store.ts";
import { CHECKPOINT_LIST_MAX, type CheckpointFile } from "../verify/verify.types.ts";
import { projectKeyOf } from "../host/pins.ts";
import { beatKey } from "./heartbeat.ts";
import { commandSummary } from "./secret.redact.ts";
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

/** The manager's open tasks from tasks.db (read-only); [] when the store is missing or unreadable (the caller falls back). */
export function storeTasks(managerId: string, path = join(appDir(), "tasks", "tasks.db")): string[] {
  if (!existsSync(path)) return [];
  // Loaded here, not at the top: sqlite stays off the hook's start path and is paid only when a task store exists.
  const { Database } = createRequire(import.meta.url)("bun:sqlite") as typeof import("bun:sqlite");
  const db = new Database(path, { readonly: true });
  try {
    return listTasks(db, { managerId, status: [...OPEN_STATUSES], limit: CHECKPOINT_LIST_MAX }).items.map((t) => cut(t.title));
  } finally {
    db.close();
  }
}

/** The last `TAIL_BYTES` of a file; the first, partial line fails the JSON parse and is skipped by the callers. */
function tail(path: string): string {
  const size = statSync(path).size;
  const len = Math.min(size, TAIL_BYTES);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf8");
}

/** Open todos (the last TodoWrite list, or the TaskCreate subjects after it) and edited files from the transcript's tail. */
export function transcriptTail(path: string): { tasks: string[]; refs: string[] } {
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
    }
  }
  return { tasks: [...todos, ...created].slice(-CHECKPOINT_LIST_MAX), refs: [...new Set(edited.reverse())].slice(0, REFS_MAX) };
}

/**
 * Ids of this manager's newest decisions (newest first), from the tail of decisions.jsonl. Read here, not through
 * decisions.log.ts: that module pulls the secret masker and the server types onto the hook's start path.
 */
export function decisionIds(managerId: string, path = join(appDir(), "decisions.jsonl")): string[] {
  if (!existsSync(path)) return [];
  const ids: string[] = [];
  for (const line of tail(path).split("\n").reverse()) {
    try {
      const d = JSON.parse(line) as { id?: unknown; managerId?: unknown };
      if (d.managerId === managerId && typeof d.id === "string") ids.push(d.id);
    } catch {
      continue; // the cut first line or one still being written
    }
  }
  return ids.slice(0, CHECKPOINT_LIST_MAX);
}

/** Longest owner order kept, in characters. */
export const ORDER_MAX = 300;

/** A checkpoint with the owner's latest order, which the frozen file shape has no field for: it is carried in the printed text only. */
export type CheckpointView = CheckpointFile & { order?: string };

/** The owner's last typed prompt in the transcript's tail (injected `<…>` blocks and tool results skipped), secrets masked, ≤ ORDER_MAX; "" when none. */
export function lastOrder(transcript: string | null | undefined): string {
  if (!transcript) return "";
  let text: string;
  try {
    text = tail(transcript);
  } catch (err) {
    process.stderr.write(`claude-manager hook: owner order skipped (${(err as Error).message})\n`);
    return "";
  }
  for (const line of text.split("\n").reverse()) {
    try {
      const e = JSON.parse(line) as { type?: unknown; isMeta?: unknown; message?: { content?: unknown } };
      if (e.type !== "user" || e.isMeta === true) continue;
      const c = e.message?.content;
      const t = (typeof c === "string" ? c : Array.isArray(c) && !c.some((b) => b?.type === "tool_result") ? c.filter((b) => b?.type === "text").map((b) => String(b.text)).join(" ") : "").trim();
      if (t && !t.startsWith("<")) return commandSummary(t, ORDER_MAX);
    } catch {
      continue; // the cut first line or one still being written
    }
  }
  return "";
}

/** Builds the checkpoint from the task store (else the transcript tail), the verify store and the decision log. */
export function buildCheckpoint(s: CheckpointSource): CheckpointFile {
  let fromTail: { tasks: string[]; refs: string[] } = { tasks: [], refs: [] };
  try {
    if (s.transcript) fromTail = transcriptTail(s.transcript);
  } catch (err) {
    process.stderr.write(`claude-manager hook: transcript tail skipped (${(err as Error).message})\n`);
  }
  let openTasks: string[] = [];
  try {
    openTasks = storeTasks(s.managerId);
  } catch (err) {
    process.stderr.write(`claude-manager hook: task store skipped (${(err as Error).message})\n`);
  }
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
