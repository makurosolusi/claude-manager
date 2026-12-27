import { openPage } from "../browser/browser.goto.ts";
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
  const tooLong = `url is over ${MAX_NAV_URL_CHARS} characters`;
  if (f.url.length > MAX_NAV_URL_CHARS) return tooLong;
  try {
    const href = checkUrl(f.url).href; // normalizing can lengthen it (percent-encoding)
    return href.length > MAX_NAV_URL_CHARS ? tooLong : ["open", href];
  } catch (err) {
    return redact((err as Error).message);
  }
}

/** One short line for the viewer: no credentials in URLs, no local absolute paths, no stack. */
function redact(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line
    .replace(/(\w+:\/\/)[^\s/@]+@/g, "$1")
    .replace(/(^|[\s("'=])\/[^\s"')]+/g, "$1<path>")
    .slice(0, MAX_ERROR_CHARS);
}

/** The bnav handler of a broker: `nav(ws, frame)` answers the sender with one bnavres. */
export function createNav(h: NavHooks) {
  const busy = new Set<string>();
  const timeoutMs = h.timeoutMs ?? NAV_TIMEOUT_MS;

  /** The CLI call; never rejects: null on success, else the (redacted) first line of why it failed. */
  async function call(id: string, args: string[]): Promise<string | null> {
    try {
      const run = h.run();
      const argv = ["--session", id, ...args];
      const r = args[0] === "open" ? await openPage({ run }, argv) : await run(argv);
      return r.code === 0 ? null : redact(r.err.trim() || r.out.trim() || "no output");
    } catch {
      return `${args[0]} could not run agent-browser`; // the cause may hold paths; the dashboard log has it via the runner
    }
  }

  /** Runs one command: the answer comes at the timeout, but the session stays busy until the CLI call really ended. */
  async function exec(id: string, args: string[]): Promise<string | null> {
    busy.add(id);
    const ran = call(id, args);
    void ran.finally(() => busy.delete(id));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((res) => void (timer = setTimeout(() => res(`${args[0]} timed out after ${timeoutMs} ms`), timeoutMs)));
    try {
      h.setLoading(id, true);
      return await Promise.race([ran, timeout]);
    } finally {
      clearTimeout(timer);
      h.setLoading(id, false); // before the reply: a viewer that sees ok never sees loading after it
    }
  }

  return async function nav(ws: TermWs, f: NavFrame): Promise<void> {
    const { id } = f;
    const reply = (ok: boolean, error?: string) => h.send(ws, { type: "bnavres", id, ok, ...(error ? { error } : {}) });
    try {
      const denied = h.gate(ws, id);
      if (denied) return reply(false, denied.error);
      const args = argsOf(f);
      if (typeof args === "string") return reply(false, args);
      if (busy.has(id)) return reply(false, "busy: another navigation is running");
      const error = await exec(id, args);
      reply(error === null, error ?? undefined);
    } catch (err) {
      console.warn(`dashboard: browser nav of ${id}: ${(err as Error).message}`);
      reply(false, `navigation of ${id} failed`);
    }
  };
}
