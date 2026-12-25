// The lock of a message turn (#294): while a manager answers a message from another device, `host/message-turn/<id>.json` exists and
// its tools are shut. The host alone writes and removes it. Two layers read or carry the same rule and neither needs the other: the
// PreToolUse hook (hook.message.ts) reads this file, and Claude Code itself gets MESSAGE_DENY as deny rules (manager.message.ts). The
// MCP server reads the file too, so peer_send stays in the one thread, and is off for Central. Kept light: every tool call's hook imports it.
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

// The sign that outside text is in the conversation and the owner has not spoken since: `<id>.after`, beside the lock. The host writes
// it before a message's text is sent and removes it with the owner's next words; prompt-context reads it (T-1406).
const signOf = (id: string): string | null => (ID_RE.test(id) ? join(dir(), `${id}.after`) : null);

export function markNoOrder(id: string): void {
  const path = signOf(id);
  if (!path) throw new Error("mark message no order: bad manager id");
  assertTestWriteSafe(path);
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  writeFileSync(path, "", { mode: 0o600 });
}

export function dropNoOrder(id: string): void {
  const path = signOf(id);
  if (path) rmSync(path, { force: true });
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
