import { stripAnsi } from "../host/pty.process.ts";
import { MAX_TIN_BYTES } from "./managers.term.ts";
import type { ShellInfo, ShellRegistry } from "./workspace.shells.ts";

// What the MCP terminal tools ask of a project's shells, as pure rules: the last lines as plain text, the bytes of a command run in an
// agent's own terminal, of a suggestion prefilled in any terminal, and of ctrl-c. The route (workspace.shells.agent.api.ts) applies them.

export const READ_LINES_DEFAULT = 80;
export const READ_LINES_MAX = 400;
/** How much of a command the owner sees in the "agent ran / suggests" notice. */
export const NOTICE_TEXT_MAX = 40;
/** Longest command a run or a suggestion may be. */
export const COMMAND_MAX = 8000;
const SUGGEST_MAX = 1000;
const CTRL_U = "\x15"; // clears the line, so what follows is the whole line
const CTRL_C = "\x03";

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

/** POSIX single-quoting: the shell reads back exactly `s`, whatever it holds. */
export const shellQuote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

export type Bytes = { ok: true; data: Buffer; shown: string } | { ok: false; error: string };
const refuse = (error: string): Bytes => ({ ok: false, error });
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The bytes that run `command` in a terminal: the line is cleared, then `command bash -c '<command>'` and Enter. The command is one
 * quoted argument (line breaks inside it included), so the shell parses exactly the text the policy judged: nothing can be joined to an
 * earlier line, recalled from history or expanded by an alias. Only line breaks may be control characters.
 */
export function runBytes(command: unknown): Bytes {
  if (typeof command !== "string" || !command.trim()) return refuse("command must be a non-empty string");
  if (command.length > COMMAND_MAX) return refuse(`command is over ${COMMAND_MAX} characters`);
  if (CONTROL_RE.test(command)) return refuse("command may not hold control characters (tabs included) other than line breaks");
  const data = Buffer.from(`${CTRL_U}command bash -c ${shellQuote(command)}\r`);
  return data.byteLength > MAX_TIN_BYTES ? refuse(`input is over ${MAX_TIN_BYTES} bytes`) : { ok: true, data, shown: oneLine(command) };
}

/** The bytes that prefill `command` on the terminal's line for the owner to read and send: the line is cleared and no Enter follows. One line, no control characters. */
export function suggestBytes(command: unknown): Bytes {
  if (typeof command !== "string" || !command.trim()) return refuse("command must be a non-empty string");
  if (command.length > SUGGEST_MAX) return refuse(`a suggestion is over ${SUGGEST_MAX} characters`);
  if (CONTROL_RE.test(command) || command.includes("\n")) return refuse("a suggestion is one line without control characters");
  return { ok: true, data: Buffer.from(`${CTRL_U}${command}`), shown: oneLine(command) };
}

export const interruptBytes = (): Buffer => Buffer.from(CTRL_C);

/** The data of one shell's output read: its id, name, liveness, last output time and the last `rawLines` lines as plain text; or why not. */
export function readOutput(registry: ShellRegistry, info: ShellInfo, rawLines: string | null): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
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
