import { checkUrl } from "../browser/browser.session.ts";
import type { Runner } from "../browser/browser.runner.ts";
import type { TermWs } from "./managers.term.ts";
import type { ServerFrame } from "./managers.types.ts";

// bnav: back, forward, reload or go to a URL in the session the owner controls (v2 plan wave 2). It runs the same
// agent-browser CLI as every other command (`--session <id> back|forward|reload|open <url>`). One command at a time per
// session: a bnav that arrives while one runs is refused with ok:false "busy" (no queue; the page's buttons wait for loading).

/** A navigation that takes longer than this ends with ok:false; the page's own load may still finish. */
export const NAV_TIMEOUT_MS = 30_000;
/** Longest URL a goto accepts, in characters. */
export const MAX_NAV_URL_CHARS = 2048;
const MAX_ERROR_CHARS = 200;
const ACTIONS = ["back", "forward", "reload", "goto"];

export interface NavFrame {
  id: string;
  action?: unknown;
  url?: unknown;
}

export interface NavHooks {
  send: (ws: TermWs, frame: ServerFrame) => void;
  run: () => Runner;
  /** Null when this socket may drive this session, else the refusal (as for binput). */
  gate: (ws: TermWs, id: string) => { status: number; error: string } | null;
  setLoading: (id: string, loading: boolean) => void;
  timeoutMs?: number;
}

/** The agent-browser args for a nav frame, or a short error. */
function argsOf(f: NavFrame): string[] | string {
  if (!ACTIONS.includes(f.action as string)) return `action must be one of ${ACTIONS.join(", ")}`;
  if (f.action !== "goto") return [f.action as string];
  if (typeof f.url !== "string" || !f.url) return "goto needs a url";
  if (f.url.length > MAX_NAV_URL_CHARS) return `url is over ${MAX_NAV_URL_CHARS} characters`;
  try {
    return ["open", checkUrl(f.url).href];
  } catch (err) {
    return (err as Error).message.slice(0, MAX_ERROR_CHARS);
  }
}

/** The bnav handler of a broker: `nav(ws, frame)` answers the sender with one bnavres. */
export function createNav(h: NavHooks) {
  const busy = new Set<string>();
  const timeoutMs = h.timeoutMs ?? NAV_TIMEOUT_MS;

  async function exec(id: string, args: string[]): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((res) => void (timer = setTimeout(() => res(`${args[0]} timed out after ${timeoutMs} ms`), timeoutMs)));
    const ran = h.run()(["--session", id, ...args]).then(
      (r) => (r.code === 0 ? null : ((r.err.trim() || r.out.trim() || "no output").split("\n")[0]!.slice(0, MAX_ERROR_CHARS))),
      () => `${args[0]} could not run agent-browser`,
    );
    try {
      return await Promise.race([ran, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  return async function nav(ws: TermWs, f: NavFrame): Promise<void> {
    const { id } = f;
    const reply = (ok: boolean, error?: string) => h.send(ws, { type: "bnavres", id, ok, ...(error ? { error } : {}) });
    const denied = h.gate(ws, id);
    if (denied) return reply(false, denied.error);
    const args = argsOf(f);
    if (typeof args === "string") return reply(false, args);
    if (busy.has(id)) return reply(false, "busy: another navigation is running");
    busy.add(id);
    h.setLoading(id, true);
    let error: string | null;
    try {
      error = await exec(id, args);
    } finally {
      busy.delete(id);
      h.setLoading(id, false); // before the reply: a viewer that sees ok never sees loading after it
    }
    reply(error === null, error ?? undefined);
  };
}
