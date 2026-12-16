// Grant-time check of a prompt order (v1.0.0, D1): UserPromptSubmit also fires for turns no human typed (a background
// subagent reporting back, another session's message, a scheduled task: hooks docs, checked 2026-11-29) and its input
// says nothing about the source. The transcript does: the order is honoured only when the user record of the hook's
// `prompt_id` (the record's `promptId`, RND/02) carries the prompt's text and is a human typed turn. Runs until the
// caller caches a verdict. Bounded, sync, never throws.
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { realPath } from "../storage/path.real.ts";

/** Only the transcript's tail is read: the prompt was just submitted, so its record is near the end. */
export const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
/** Present on a record Claude Code started itself (ingest.parser.ts reads the same fields): deny by presence. */
const DELIVERED_FIELDS = ["turnOrigin", "toolUseResult"];

/** sha256 of the trimmed prompt text: what the order file stores and the transcript check compares. */
export const promptHash = (text: string): string => createHash("sha256").update(text.trim()).digest("hex");

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** The text forms the hook may have received for a user record: the string, or the text blocks (joined, and each). */
function textForms(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content) || content.some((b) => isRecord(b) && b.type === "tool_result")) return [];
  const texts = content.filter((b): b is Json => isRecord(b) && b.type === "text" && typeof b.text === "string").map((b) => b.text as string);
  return texts.length ? [texts.join("\n"), ...texts] : [];
}

/**
 * A turn the owner typed, by a positive marker (fail closed): `origin.kind` "human" or `promptSource` "typed", with no
 * other origin kind (task-notification, ...) and no other prompt source (`suggestion_accepted` is model text, `sdk`,
 * cross-session); and no delivered-turn field, not meta, not a sidechain (subagent) record.
 */
function typedTurn(rec: Json): boolean {
  const origin = rec.origin, source = rec.promptSource;
  if (origin !== undefined && !(isRecord(origin) && origin.kind === "human")) return false;
  if (source !== undefined && source !== "typed") return false;
  if (origin === undefined && source === undefined) return false;
  return !DELIVERED_FIELDS.some((f) => Object.hasOwn(rec, f)) && rec.isMeta !== true && rec.isSidechain !== true;
}

/** The last TRANSCRIPT_TAIL_BYTES of `path`, from the first whole line. */
function readTail(path: string): string {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    const n = readSync(fd, buf, 0, buf.length, start);
    const text = buf.subarray(0, n).toString("utf8");
    return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } finally {
    closeSync(fd);
  }
}

/** realpath, or null when the path is missing; other errors throw. */
function realOrNull(p: string): string | null {
  try {
    return realPath(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * true: the newest user record with `promptId` whose text hashes to `hash` is a typed turn. A record with the same text
 * but another promptId (an old typed turn replayed) never decides. false: it is a delivered turn, there is no prompt id
 * (unverifiable), or the path is missing or outside Claude Code's projects dir. null: undecided (no matching record yet,
 * since the transcript is written asynchronously, or a read error); not honoured this time, checked again next time.
 */
export function verifyPrompt(transcriptPath: string | undefined, hash: string | undefined, promptId: string | undefined): boolean | null {
  if (!transcriptPath || !hash || !promptId || !isAbsolute(transcriptPath) || !transcriptPath.endsWith(".jsonl")) return false;
  let text: string;
  try {
    const root = realOrNull(join(claudeDir(), "projects"));
    const real = realOrNull(transcriptPath);
    if (!root) return false;
    if (!real) return null;
    const rel = relative(root, real);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
    text = readTail(real);
  } catch (err) {
    process.stderr.write(`claude-manager policy: order transcript check could not read the transcript (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); the order is not honoured\n`);
    return null;
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"user"')) continue;
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue; // a torn line: Claude Code may be appending while we read
    }
    if (!isRecord(rec) || rec.type !== "user" || rec.promptId !== promptId || !isRecord(rec.message)) continue;
    if (textForms(rec.message.content).some((t) => promptHash(t) === hash)) return typedTurn(rec);
  }
  return null;
}
