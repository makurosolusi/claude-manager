import type { ManagerRecord } from "../../host/host.types.ts";
import { call } from "./managers.client.ts";

// Terminal mode on the dashboard (v0.6.2): base64 framing, the view state the `pty.*`/`terror` frames drive, and the mode switch.

export type Mode = ManagerRecord["mode"];

/** Shown in the mode-switch confirm dialog. */
export const MODE_SWITCH_BODY = "Pending approvals are denied and the manager restarts in the other mode.";
/** Menu label for switching away from `mode`. */
export const switchLabel = (mode: Mode): string => (mode === "terminal" ? "Switch to chat" : "Switch to terminal");
export const otherMode = (mode: Mode): Mode => (mode === "terminal" ? "chat" : "terminal");

/** POST /api/managers/:id/mode: restarts the manager in `mode` on the same session. */
export const setMode = (id: string, mode: Mode) => call<ManagerRecord>("POST", `/api/managers/${encodeURIComponent(id)}/mode`, { mode });

/** Decodes a base64 `pty` chunk to the raw bytes xterm.js parses (a chunk can end inside a UTF-8 sequence, so never as text). */
export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Base64 of raw bytes, or of a string as UTF-8 (xterm's `onData`). */
export function bytesToB64(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

/** Holder value while this tab's `tkey take` has no answer yet: shown as held by this tab. */
export const TAKING = "\u0000taking";

export interface TermState {
  /** PTY size from the last snapshot. */
  cols: number;
  rows: number;
  /** Who holds the keyboard (a device id or "loopback"); null = nobody. */
  holder: string | null;
  /** This tab's own holder id from the WS `ready` frame (a device id or "loopback"); null until known or on an older server. */
  you: string | null;
  /** The holder id this tab became by taking the keyboard (`TAKING` until the server says who); null = not this tab. */
  me: string | null;
  /** Why the terminal child ended (`pty.exit`); null while it runs. */
  exit: string | null;
  error: { text: string; status: number } | null;
  /** The server refused input from this client (a phone without `terminalInput: "paired"`). */
  viewOnly: boolean;
  /** A snapshot arrived. */
  live: boolean;
}

export const emptyTerm = (): TermState => ({ cols: 0, rows: 0, holder: null, you: null, me: null, exit: null, error: null, viewOnly: false, live: false });

/** A frame for one manager (`terror` carries `id`, the others `managerId`), or this tab's own `take` click. */
export type TermInput =
  | { type: "pty.snapshot"; cols: number; rows: number; keyboard: string | null }
  | { type: "pty.keyboard"; holder: string | null }
  | { type: "pty.exit"; reason: string }
  | { type: "terror"; error: string; status: number }
  | { type: "you"; you: string | null }
  | { type: "take"; take: boolean }
  | { type: "resubscribe" };

const FORBIDDEN = 403;

/** Applies one frame; `pty` data chunks don't change the state and go straight to xterm. */
export function reduceTerm(s: TermState, f: TermInput): TermState {
  switch (f.type) {
    case "pty.snapshot": return { ...s, cols: f.cols, rows: f.rows, holder: f.keyboard, exit: null, error: null, live: true };
    case "pty.keyboard": return { ...s, holder: f.holder, me: s.me === TAKING ? f.holder : s.me };
    case "pty.exit": return { ...s, exit: f.reason, holder: null, me: null, live: false };
    case "terror": return { ...s, error: { text: f.error, status: f.status }, me: s.me === TAKING ? null : s.me, viewOnly: s.viewOnly || f.status === FORBIDDEN };
    case "you": return { ...s, you: f.you };
    case "take": return { ...s, me: f.take ? TAKING : null, error: null };
    case "resubscribe": return { ...s, exit: null, error: null };
  }
}

/** This tab may type: the holder is this tab's id (`ready.you`), or, on a server that sends none, it took the keyboard and nobody took it over since. */
export const hasKeyboard = (s: TermState): boolean => s.me === TAKING || ((s.you ?? s.me) !== null && (s.you ?? s.me) === s.holder);
