import { stripAnsi } from "../host/pty.process.ts";
import { MAX_TIN_BYTES } from "./managers.term.ts";
import { fail } from "./workspace.http.ts";
import type { ShellInfo, ShellRegistry } from "./workspace.shells.ts";

// What the MCP terminal tools (src/mcp/mcp.terminal.ts) ask of a project's shells: the last lines as plain text, and typed input.
// The same loopback routes as the page; the caller's policy check and audit line happen in the MCP process.

export const READ_LINES_DEFAULT = 80;
export const READ_LINES_MAX = 400;
/** How much of a typed text the owner sees in the "agent typed" notice. */
export const NOTICE_TEXT_MAX = 40;
const NOTICE_BY_MAX = 40;
const HTTP = { badRequest: 400, notFound: 404, conflict: 409 } as const;

/** The bytes a named control key sends. */
export const CONTROL_KEYS: Readonly<Record<string, string>> = {
  "ctrl-c": "\x03", enter: "\r", esc: "\x1b", tab: "\t", up: "\x1b[A", down: "\x1b[B",
};

const SGR = /\x1b\[[0-9;]*m/g; // stripAnsi turns other CSI into a space; colours must vanish without leaving one

/** The last `lines` lines of raw terminal output as plain text: colours and control codes gone, a rewritten line (`\r`) kept as its final state. Pure. */
export function plainTail(raw: Uint8Array, lines: number): string {
  const text = new TextDecoder().decode(raw).replace(SGR, "").replace(/\r\n/g, "\n"); // stripAnsi drops `\r` too, so rewritten lines are settled first
  const rows = text.split("\n").map((l) => stripAnsi(l.slice(l.lastIndexOf("\r") + 1)).trimEnd());
  while (rows.length && rows[rows.length - 1] === "") rows.pop();
  return rows.slice(-lines).join("\n");
}

/** A read of one shell's output: GET `?id=<id or name>&lines=<n>`. */
export function readOutput(registry: ShellRegistry, info: ShellInfo, rawLines: string | null): Response {
  const asked = rawLines === null ? READ_LINES_DEFAULT : Number(rawLines);
  if (!Number.isInteger(asked) || asked < 1 || asked > READ_LINES_MAX) return fail(HTTP.badRequest, `lines must be a whole number from 1 to ${READ_LINES_MAX}`);
  const snap = registry.snapshot(info.id);
  const last = registry.lastOutputAt(info.id);
  return Response.json({
    id: info.id, name: info.title, alive: info.state === "running",
    lastOutputAt: last === null ? null : new Date(last).toISOString(),
    lines: asked, text: plainTail(snap?.data ?? new Uint8Array(), asked),
  }, { headers: { "Cache-Control": "no-store" } });
}

/** The bytes a typed-input body stands for, or the reason it is refused. `text` gets Enter unless `enter` is false; `key` is a control key by name. */
export function inputBytes(body: Record<string, unknown>): { ok: true; data: Buffer } | { ok: false; error: string } {
  const { text, key, enter } = body;
  if ((text === undefined) === (key === undefined)) return { ok: false, error: "send either text or key" };
  if (enter !== undefined && typeof enter !== "boolean") return { ok: false, error: "enter must be true or false" };
  let data: string;
  if (key !== undefined) {
    const bytes = typeof key === "string" ? CONTROL_KEYS[key] : undefined;
    if (bytes === undefined) return { ok: false, error: `key must be one of ${Object.keys(CONTROL_KEYS).join(", ")}` };
    data = bytes;
  } else {
    if (typeof text !== "string" || !text) return { ok: false, error: "text must be a non-empty string" };
    data = enter === false ? text : `${text}\r`;
  }
  const buf = Buffer.from(data);
  return buf.byteLength > MAX_TIN_BYTES ? { ok: false, error: `input is over ${MAX_TIN_BYTES} bytes` } : { ok: true, data: buf };
}

/** Writes typed input to a shell and tells its viewers who typed what (the first `NOTICE_TEXT_MAX` characters). */
export function sendInput(registry: ShellRegistry, info: ShellInfo, body: Record<string, unknown>): Response {
  const input = inputBytes(body);
  if (!input.ok) return fail(HTTP.badRequest, input.error);
  if (info.state !== "running" || !registry.write(info.id, input.data)) return fail(HTTP.conflict, `terminal ${info.title}: not running`);
  const by = typeof body.by === "string" && body.by.trim() ? body.by.trim().slice(0, NOTICE_BY_MAX) : "an agent";
  const shown = typeof body.text === "string" ? body.text : `[${String(body.key)}]`;
  registry.announce(info.id, { kind: "agent-input", by, text: shown.replace(/\s+/g, " ").trim().slice(0, NOTICE_TEXT_MAX) });
  return Response.json({ sent: true, id: info.id, name: info.title, bytes: input.data.byteLength });
}

export const notFoundShell = (id: string): Response => fail(HTTP.notFound, `terminal ${id || "(none)"}: not found in this project`);
