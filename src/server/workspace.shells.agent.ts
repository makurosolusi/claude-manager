import { stripAnsi } from "../host/pty.process.ts";
import type { ShellInfo, ShellRegistry } from "./workspace.shells.ts";

// What the MCP terminal tools ask of a project's shells, as pure rules: the last lines of a terminal as plain text, a checked suggestion
// and ctrl-c. The route (workspace.shells.agent.api.ts) applies them. Agents type nothing into a PTY but ctrl-c.

export const READ_LINES_DEFAULT = 80;
export const READ_LINES_MAX = 400;
/** How much of a command the owner sees in the "agent ran / suggests" notice. */
export const NOTICE_TEXT_MAX = 40;
/** Longest command a run may be. */
export const COMMAND_MAX = 8000;
const SUGGEST_MAX = 1000;
const CTRL_C = "\x03";

// Printable ASCII and space only: no control, bidi, zero-width or other format character can make the chip show a command other than the one that runs.
const SUGGESTION_RE = /^[\x20-\x7e]+$/;
const SGR = /\x1b\[[0-9;]*m/g; // stripAnsi turns other CSI into a space; colours must vanish without leaving one

/** The last `lines` lines of raw terminal output as plain text: colours and control codes gone, a rewritten line (`\r`) kept as its final state. Pure. */
export function plainTail(raw: Uint8Array, lines: number): string {
  const text = new TextDecoder().decode(raw).replace(SGR, "").replace(/\r\n/g, "\n"); // stripAnsi drops `\r` too, so rewritten lines are settled first
  const rows = text.split("\n").map((l) => stripAnsi(l.slice(l.lastIndexOf("\r") + 1)).trimEnd());
  while (rows.length && rows[rows.length - 1] === "") rows.pop();
  return rows.slice(-lines).join("\n");
}

/** A suggested command checked: one line of printable ASCII; the owner sees it in a chip and sends it as their own action. */
export function checkSuggestion(command: unknown): { ok: true; command: string } | { ok: false; error: string } {
  if (typeof command !== "string" || !command.trim()) return { ok: false, error: "command must be a non-empty string" };
  if (command.length > SUGGEST_MAX) return { ok: false, error: `a suggestion is over ${SUGGEST_MAX} characters` };
  if (!SUGGESTION_RE.test(command)) return { ok: false, error: "a suggestion is one line of printable ASCII characters (no tabs, control or non-ASCII characters)" };
  return { ok: true, command: command.trim() };
}

/** ctrl-c, the only key an agent sends to a PTY terminal. */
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
