// The lock of a message turn (#294): while a manager answers a message from another device, `host/message-turn/<id>.json` exists and
// its tools are shut. The host alone writes and removes it. Two layers read or carry the same rule and neither needs the other: the
// PreToolUse hook (hook.message.ts) reads this file, and Claude Code itself gets MESSAGE_DENY as deny rules (manager.message.ts). The
// MCP server reads the file too, so peer_send stays in the one thread, and is off for Central. Kept light: every tool call's hook imports it.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";

/** One message as stored here: the sending device and the message id. */
export interface MessageRef { device: string; id: string }
/** `readOnly`: Central's turn, which may not answer. Missing means an ordinary one; any other value makes the lock "broken". */
export interface MessageLock { turn: string; thread: string; at: number; msgs: MessageRef[]; readOnly?: true }
/** null: no message turn. "broken": there is one, but the file can't be read, so nothing is allowed. */
export type LockState = MessageLock | "broken" | null;

/** What a manager may use in a message turn, as Claude Code names the tools. */
export const MESSAGE_TOOLS = ["mcp__cm__peer_send", "mcp__cm__peer_read", "mcp__cm__peer_ask_owner"] as const;
/** What is left of them for Central, which reads messages and does not answer them (#326). */
export const READ_TOOLS: readonly string[] = MESSAGE_TOOLS.filter((t) => t !== "mcp__cm__peer_send");
export const messageTools = (readOnly?: boolean): readonly string[] => (readOnly ? READ_TOOLS : MESSAGE_TOOLS);
export const READ_ONLY_NOTE = "Central only reads messages from other devices, it does not answer them. In this turn only peer_read for its thread and peer_ask_owner work; end it with one short line for the owner.";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const dir = () => join(appDir(), "host", "message-turn");
const pathOf = (id: string): string | null => (ID_RE.test(id) ? join(dir(), `${id}.json`) : null);
const isRef = (v: unknown): v is MessageRef => typeof (v as MessageRef | null)?.device === "string" && typeof (v as MessageRef).id === "string";

/** The lock of manager `id`. Never throws: whatever stops the read, other than "no such file", is "broken". */
export function readMessageLock(id: string | null | undefined): LockState {
  try {
    const path = id ? pathOf(id) : null;
    if (!path) return null; // not a host manager, or an id the host never writes a file for
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<MessageLock> | null;
    return typeof v?.turn === "string" && typeof v.thread === "string" && typeof v.at === "number" && Array.isArray(v.msgs) && v.msgs.every(isRef) && (v.readOnly === undefined || v.readOnly === true) ? (v as MessageLock) : "broken";
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? null : "broken";
  }
}

export function writeMessageLock(id: string, lock: MessageLock): void {
  const path = pathOf(id);
  if (!path) throw new Error("write message lock: bad manager id");
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, JSON.stringify(lock), { mode: 0o600 });
  renameSync(tmp, path);
}

export function dropMessageLock(id: string): void {
  const path = pathOf(id);
  if (path) rmSync(path, { force: true });
}

// The sign that outside text is in the conversation and the owner's words have not been read since: `<id>.after`, beside the lock.
// The host writes it before a message's text is sent; it holds the hashes of the turns with his words sent after that, and
// prompt-context removes it when one of them arrives (T-1406).
const signOf = (id: string): string | null => (ID_RE.test(id) ? join(dir(), `${id}.after`) : null);
/** The newest turns with his words remembered while the sign stands. */
const WORDS_MAX = 20;
const hashOf = (text: string) => createHash("sha256").update(text.trim()).digest("hex");

function writeSign(path: string, hashes: readonly string[]): void {
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, JSON.stringify(hashes), { mode: 0o600 });
  renameSync(tmp, path);
}

/** The hashes in the sign; none when it can't be read, so it goes on standing. */
function wordsIn(path: string): string[] {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(v) ? v.filter((h): h is string => typeof h === "string") : [];
  } catch {
    return []; // missing or broken: no words are expected
  }
}

export function markNoOrder(id: string): void {
  const path = signOf(id);
  if (!path) throw new Error("mark message no order: bad manager id");
  writeSign(path, []); // words he sent before this message never end its sign
}

/** `text`, a turn with the owner's own words, is about to be sent: reading it will end the sign, if one stands. */
export function expectOwnerWords(id: string, text: string): void {
  const path = signOf(id);
  if (path && noOrderStands(id)) writeSign(path, [...wordsIn(path), hashOf(text)].slice(-WORDS_MAX));
}

/** True when `prompt` is one of the awaited turns with his words. The sign is removed then; a failure to do so is one stderr line. */
export function ownerWordsRead(id: string, prompt: string): boolean {
  const path = signOf(id);
  if (!path || !wordsIn(path).includes(hashOf(prompt))) return false;
  try {
    rmSync(path, { force: true });
  } catch (err) {
    process.stderr.write(`claude-manager: removing the message sign of ${id} failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
  }
  return true;
}

/** Keeps a standing sign of manager `from` under `to`. */
export function moveNoOrder(from: string, to: string): void {
  const [path, next] = [signOf(from), signOf(to)];
  if (path && next && noOrderStands(from)) renameSync(path, next);
}

/** One stat. A sign that can't be looked at counts as standing. */
export function noOrderStands(id: string): boolean {
  const path = signOf(id);
  if (!path) return false;
  try {
    statSync(path);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** Every character a tool name may hold (built-in names and MCP names, which Claude Code reduces to these). */
const NAME_CHARS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"];

/**
 * Deny rules that cover every tool name except `allowed`. A deny rule beats an allow rule and every permission mode, but it can't
 * be excepted from, so "all but three" is written as each prefix of the three plus every character that leaves them. A tool nobody
 * knows yet, or an MCP server added later, is covered too.
 */
export function denyAllBut(allowed: readonly string[]): string[] {
  const prefixes = new Set(allowed.flatMap((n) => Array.from({ length: n.length + 1 }, (_, i) => n.slice(0, i))));
  return [...prefixes].flatMap((p) => NAME_CHARS.filter((c) => !allowed.some((n) => n.startsWith(p + c))).map((c) => `${p}${c}*`));
}
export const MESSAGE_DENY: readonly string[] = denyAllBut(MESSAGE_TOOLS);
