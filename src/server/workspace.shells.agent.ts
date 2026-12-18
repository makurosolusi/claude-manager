import { stripAnsi } from "../host/pty.process.ts";
import { MAX_TIN_BYTES } from "./managers.term.ts";
import type { ShellInfo, ShellRegistry } from "./workspace.shells.ts";

// What the MCP terminal tools ask of a project's shells, as pure rules: the last lines as plain text, and typed input turned into the
// bytes to send plus the whole command lines the policy must judge first (workspace.shells.agent.api.ts runs the route).

export const READ_LINES_DEFAULT = 80;
export const READ_LINES_MAX = 400;
/** How much of a typed text the owner sees in the "agent typed" notice. */
export const NOTICE_TEXT_MAX = 40;
/** Longest unsent line kept per shell; a longer one is refused so the policy always sees all of it. */
export const PENDING_MAX = 8192;

/** The bytes a named control key sends. No `up`/`down`: a recalled history line can't be judged before Enter. */
export const CONTROL_KEYS: Readonly<Record<string, string>> = { "ctrl-c": "\x03", enter: "\r", esc: "\x1b", tab: "\t" };

// A terminal executes what it ends up with after erasing keys (\x7f, Ctrl-U, \r rewriting a line, escape sequences, bracketed paste),
// so any control byte but a line break would let the policy judge one text while the shell runs another.
// eslint-disable-next-line no-control-regex -- matching control bytes is the point
const CONTROL_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
const SGR = /\x1b\[[0-9;]*m/g; // stripAnsi turns other CSI into a space; colours must vanish without leaving one

/** The last `lines` lines of raw terminal output as plain text: colours and control codes gone, a rewritten line (`\r`) kept as its final state. Pure. */
export function plainTail(raw: Uint8Array, lines: number): string {
  const text = new TextDecoder().decode(raw).replace(SGR, "").replace(/\r\n/g, "\n"); // stripAnsi drops `\r` too, so rewritten lines are settled first
  const rows = text.split("\n").map((l) => stripAnsi(l.slice(l.lastIndexOf("\r") + 1)).trimEnd());
  while (rows.length && rows[rows.length - 1] === "") rows.pop();
  return rows.slice(-lines).join("\n");
}

/** `{ error, status }` for a refused request; shaped for `fail`. */
export interface Refused { ok: false; error: string }
/** What one typed input does: the bytes, the command lines to judge before sending, the unsent line left afterwards, and the owner-facing text. */
export interface InputPlan { ok: true; data: Buffer; commands: string[]; pending: string; shown: string }

/**
 * Turns `{ text, enter? }` or `{ key }` into a plan, given the line already typed into this shell without Enter (`pending`).
 * Text may hold line breaks but no other control byte. Every completed line (a break, or the Enter) is a command judged whole,
 * pieces typed earlier included; the last unfinished one stays pending. ctrl-c clears the line; tab and esc change it unseen, so tab
 * is refused while a line is pending. Pure.
 */
export function planInput(body: Record<string, unknown>, pending: string): InputPlan | Refused {
  const { text, key, enter } = body;
  if ((text === undefined) === (key === undefined)) return { ok: false, error: "send either text or key" };
  if (enter !== undefined && typeof enter !== "boolean") return { ok: false, error: "enter must be true or false" };
  if (key !== undefined) {
    const bytes = typeof key === "string" && Object.hasOwn(CONTROL_KEYS, key) ? CONTROL_KEYS[key]! : undefined;
    if (bytes === undefined) return { ok: false, error: `key must be one of ${Object.keys(CONTROL_KEYS).join(", ")}` };
    if (key === "tab" && pending) return { ok: false, error: "tab would complete a line typed earlier unseen; finish it with enter or clear it with ctrl-c first" };
    const done = key === "enter";
    return { ok: true, data: Buffer.from(bytes), commands: done && pending.trim() ? [pending.trim()] : [], pending: done || key === "ctrl-c" ? "" : pending, shown: `[${key}]` };
  }
  if (typeof text !== "string" || !text) return { ok: false, error: "text must be a non-empty string" };
  if (CONTROL_RE.test(text)) return { ok: false, error: "text may not hold control characters (only line breaks); send ctrl-c, enter, esc or tab with key" };
  const lines = `${pending}${text}${enter === false ? "" : "\n"}`.split("\n");
  const rest = lines.pop()!;
  if (rest.length > PENDING_MAX) return { ok: false, error: `an unsent line may not be over ${PENDING_MAX} characters` };
  const data = Buffer.from(enter === false ? text : `${text}\r`);
  if (data.byteLength > MAX_TIN_BYTES) return { ok: false, error: `input is over ${MAX_TIN_BYTES} bytes` };
  return { ok: true, data, commands: lines.map((l) => l.trim()).filter(Boolean), pending: rest, shown: text.replace(/\s+/g, " ").trim() };
}

/** The data of one shell's output read: its id, name, liveness, last output time and the last `rawLines` lines as plain text; or why not. */
export function readOutput(registry: ShellRegistry, info: ShellInfo, rawLines: string | null): { ok: true; body: Record<string, unknown> } | Refused {
  const asked = rawLines === null ? READ_LINES_DEFAULT : Number(rawLines);
  if (!Number.isInteger(asked) || asked < 1 || asked > READ_LINES_MAX) return { ok: false, error: `lines must be a whole number from 1 to ${READ_LINES_MAX}` };
  const last = registry.lastOutputAt(info.id);
  return {
    ok: true,
    body: {
      id: info.id, name: info.title, alive: info.state === "running",
      lastOutputAt: last === null ? null : new Date(last).toISOString(),
      lines: asked, text: plainTail(registry.snapshot(info.id)?.data ?? new Uint8Array(), asked),
    },
  };
}
