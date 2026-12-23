import { isSessionId } from "../browser/browser.registry.ts";
import type { NavFrame } from "./browser.nav.ts";
import type { TermWs } from "./managers.term.ts";
import { BROWSER_FRAMES, type BrowserFrame, type ClientFrame } from "./managers.types.ts";

// Which broker action a browser frame on the hub socket goes to (the per-message handling of browser.broker.ts).

const BAD_REQUEST = 400;

export interface BrowserActions {
  refuse: (ws: TermWs, id: string, status: number, error: string) => void;
  join: (ws: TermWs, id: string, mode: unknown, maxFps: unknown) => unknown;
  leave: (ws: TermWs, id: string) => unknown;
  ack: (ws: TermWs, id: string, seq: unknown) => unknown;
  input: (ws: TermWs, id: string, event: unknown) => unknown;
  nav: (ws: TermWs, frame: NavFrame) => unknown;
  tab: (ws: TermWs, frame: { id: string; action?: unknown; tab?: unknown }) => unknown;
  copy: (ws: TermWs, id: string) => unknown;
  dialog: (ws: TermWs, frame: { id: string; accept?: unknown; text?: unknown }) => unknown;
  resize: (ws: TermWs, frame: { id: string; w?: unknown; h?: unknown }) => unknown;
  control: (ws: TermWs, id: string, take: boolean) => unknown;
  chooser: (ws: TermWs, frame: { id: string; cancel?: unknown }) => unknown;
}

/** Sends one browser frame from a socket that passed hello to its action. */
export function runBrowserFrame(a: BrowserActions, ws: TermWs, frame: BrowserFrame) {
  const id = String(frame.id);
  if (!isSessionId(id)) return a.refuse(ws, id, BAD_REQUEST, `${frame.type}: id must be a browser session id`);
  if (frame.type === "bsub") return a.join(ws, id, frame.mode, frame.maxFps);
  if (frame.type === "bunsub") return a.leave(ws, id);
  if (frame.type === "back") return a.ack(ws, id, frame.seq);
  if (frame.type === "binput") return a.input(ws, id, frame.event);
  if (frame.type === "bnav") return a.nav(ws, { id, action: frame.action, url: frame.url });
  if (frame.type === "btab") return a.tab(ws, { id, action: frame.action, tab: frame.tab });
  if (frame.type === "bcopy") return a.copy(ws, id);
  if (frame.type === "bdialog") return a.dialog(ws, { id, accept: frame.accept, text: frame.text });
  if (frame.type === "bresize") return a.resize(ws, { id, w: frame.w, h: frame.h });
  if (frame.type === "bchooser") return a.chooser(ws, { id, cancel: frame.cancel });
  return a.control(ws, id, frame.take);
}

/** One frame from a socket past hello: true when it was a browser frame (handled here, dropped once stopped), false to let the hub go on. */
export function handleBrowserFrame(a: BrowserActions, ws: TermWs, frame: ClientFrame, stopped = false): boolean {
  if (!(BROWSER_FRAMES as readonly string[]).includes(frame.type)) return false;
  if (!stopped) void runBrowserFrame(a, ws, frame as BrowserFrame);
  return true;
}
