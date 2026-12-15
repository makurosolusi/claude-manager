import { HEADLESS_WINDOW } from "../browser/browser.launch.ts";
import type { Runner } from "../browser/browser.runner.ts";
import type { TabAction } from "./browser.tabs.ts";
import type { TermWs } from "./managers.term.ts";
import type { ServerFrame } from "./managers.types.ts";

// btab, bcopy, bdialog and bresize: the owner's page operations of the live view (v2 plan wave 3), each through the
// same gate as binput/bnav and the same agent-browser CLI (`tab`, `eval --json`, `dialog accept|dismiss`, `set viewport`).
// Each frame is answered with one bopres to its sender; tab, copy and dialog run one at a time per session and kind.
// Resize follows the owner's pane while the owner holds control and goes back to the launch size on hand-back
// (agent-browser has no viewport reset: spike WAVE3.md §4).

/** Selected text longer than this is cut (eval has no limit of its own). */
export const COPY_MAX_CHARS = 100_000;
/** Longest prompt answer, in characters. */
export const DIALOG_TEXT_MAX_CHARS = 10_000;
/** A resize waits this long for the pane to stop changing. */
export const RESIZE_DEBOUNCE_MS = 400;
/** The page size the owner's pane is clamped to, in CSS pixels. */
export const VIEWPORT_LIMITS = { minW: 500, maxW: 1440, minH: 300, maxH: 900 } as const;
/** Window height minus page height of the headless launch window (1440x900 window, 1440x813 page: spike WAVE3.md §4). */
export const HEADLESS_CHROME_GAP_PX = 87;
const [LAUNCH_W, LAUNCH_H] = (/(\d+),(\d+)/.exec(HEADLESS_WINDOW) ?? []).slice(1).map(Number);
/** The size the page goes back to on hand-back: the launch window's own page size, the view the agent had before. */
export const AGENT_VIEWPORT = { w: LAUNCH_W!, h: LAUNCH_H! - HEADLESS_CHROME_GAP_PX } as const;
const MAX_ERROR_CHARS = 200;
const TAB_ACTIONS: readonly string[] = ["switch", "new", "close"];

/** The selection of the focused input or textarea, else the page's; cut in the page so a huge one never crosses the CLI. */
export const COPY_SCRIPT = `(() => { const a = document.activeElement; const s = a && typeof a.value === "string" && typeof a.selectionStart === "number" && typeof a.selectionEnd === "number" ? a.value.slice(a.selectionStart, a.selectionEnd) : ""; return (s || String(getSelection() ?? "")).slice(0, ${COPY_MAX_CHARS}); })()`;

type Op = "tab" | "copy" | "dialog" | "resize";
type Refusal = { status: number; error: string } | null;

export interface OpsHooks {
  send: (ws: TermWs, frame: ServerFrame) => void;
  run: () => Runner;
  /** Null when this socket may drive this session, else the refusal (as for binput). */
  gate: (ws: TermWs, id: string) => Refusal;
  tabAction: (run: Runner, id: string, action: TabAction, tab?: string) => Promise<{ ok: boolean; error?: string }>;
  /** True while the owner holds the session; checked again when a debounced resize fires. */
  ownerHolds: (id: string) => boolean;
  /** A dialog answer went through: the page is no longer waiting on it. */
  answered?: (id: string) => void;
  debounceMs?: number;
}

/** One short line for the viewer: no credentials in URLs, no local absolute paths, no stack (as browser.nav.ts). */
export function redact(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line
    .replace(/(\w+:\/\/)[^\s/@]+@/g, "$1")
    .replace(/(^|[\s("'=])\/[^\s"')]+/g, "$1<path>")
    .slice(0, MAX_ERROR_CHARS);
}

/** The text of an `eval --json` answer (`{success, data: {result}}`), or why there is none. */
export function clipOf(out: string): { text: string } | { error: string } {
  let j: { success?: unknown; data?: { result?: unknown }; error?: unknown };
  try {
    j = JSON.parse(out) as typeof j;
  } catch {
    return { error: "copy: the browser's answer was not JSON" };
  }
  if (j?.success !== true) return { error: redact(typeof j?.error === "string" ? j.error : "copy failed") };
  const r = j.data?.result;
  return typeof r === "string" ? { text: r.slice(0, COPY_MAX_CHARS) } : { error: "copy: the page gave no text" };
}

/** The dialog command of an answer, or a short error. Any text is allowed: dialogCall sends it as one literal batch argument. */
export function dialogArgs(accept: unknown, text: unknown): string[] | string {
  if (typeof accept !== "boolean") return "accept must be a boolean";
  if (text === undefined) return accept ? ["dialog", "accept"] : ["dialog", "dismiss"];
  if (typeof text !== "string") return "text must be a string";
  if (!accept) return "text goes with accept only";
  if (text.length > DIALOG_TEXT_MAX_CHARS) return `text is over ${DIALOG_TEXT_MAX_CHARS} characters`;
  return ["dialog", "accept", text];
}

/**
 * The agent-browser call of a dialog command: `batch --bail` with the command as JSON on stdin. On argv, `dialog accept
 * --help` or `--json` is read as a flag (agent-browser 0.45.1, checked on real Chrome); in a batch item it is the
 * prompt's text, and the answer (maybe a password) stays off the process list.
 */
export const dialogCall = (cmd: string[]) => ({ args: ["batch", "--bail"], stdin: JSON.stringify([cmd]) });

/** The pane size clamped to VIEWPORT_LIMITS and rounded, or a short error. */
export function viewportOf(w: unknown, h: unknown): { w: number; h: number } | string {
  if (typeof w !== "number" || typeof h !== "number" || !Number.isFinite(w) || !Number.isFinite(h)) return "w and h must be numbers";
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
  return { w: clamp(w, VIEWPORT_LIMITS.minW, VIEWPORT_LIMITS.maxW), h: clamp(h, VIEWPORT_LIMITS.minH, VIEWPORT_LIMITS.maxH) };
}

interface PendingResize {
  w: number;
  h: number;
  waiting: Set<TermWs>;
  timer: ReturnType<typeof setTimeout>;
}

/** The page operations of a broker. `handBack(id)` restores the agent's size; `end(id)` forgets a closed session. */
export function createOps(h: OpsHooks) {
  const busy = new Set<string>();
  const pending = new Map<string, PendingResize>();
  /** Sessions whose viewport the owner changed during this hold. */
  const resized = new Set<string>();
  /** Viewport changes per session, one at a time and in order (a restore never lands before an earlier resize). */
  const chains = new Map<string, Promise<void>>();
  const debounceMs = h.debounceMs ?? RESIZE_DEBOUNCE_MS;
  const reply = (ws: TermWs, id: string, op: Op, error: string | null) => h.send(ws, { type: "bopres", id, op, ok: error === null, ...(error === null ? {} : { error }) });

  /** The CLI call; never rejects. */
  async function call(id: string, args: string[], stdin?: string): Promise<{ out: string } | { error: string }> {
    try {
      const r = await h.run()(["--session", id, ...args], stdin);
      return r.code === 0 ? { out: r.out } : { error: redact(r.err.trim() || r.out.trim() || "no output") };
    } catch {
      return { error: `${args[0]} could not run agent-browser` }; // the cause may hold paths; the runner logs it
    }
  }
  const errorOf = async (id: string, args: string[], stdin?: string) => {
    const r = await call(id, args, stdin);
    return "error" in r ? r.error : null;
  };

  /** Gate, one at a time per session and kind, one bopres; `work` returns null on success or a short error. */
  async function runOp(ws: TermWs, id: string, op: Op, work: () => Promise<string | null>): Promise<void> {
    const key = `${id} ${op}`;
    try {
      const denied = h.gate(ws, id);
      if (denied) return reply(ws, id, op, denied.error);
      if (busy.has(key)) return reply(ws, id, op, `busy: another ${op} is running`);
      busy.add(key);
      try {
        reply(ws, id, op, await work());
      } finally {
        busy.delete(key);
      }
    } catch (err) {
      console.warn(`dashboard: browser ${op} of ${id}: ${(err as Error).message}`);
      reply(ws, id, op, `${op} of ${id} failed`);
    }
  }

  function chain(id: string, work: () => Promise<void>) {
    const next = (chains.get(id) ?? Promise.resolve()).then(work);
    chains.set(id, next);
    void next.finally(() => chains.get(id) === next && chains.delete(id));
    return next;
  }

  /** Runs the newest size of a session once the pane stopped changing; every socket that asked gets the outcome. */
  function fire(id: string) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    const answer = (error: string | null) => p.waiting.forEach((ws) => reply(ws, id, "resize", error));
    if (!h.ownerHolds(id)) return answer(`the owner no longer holds ${id}`);
    resized.add(id); // from now on: a hand-back while this call runs must still restore (it queues behind it)
    return chain(id, async () => answer(await errorOf(id, ["set", "viewport", String(p.w), String(p.h)])));
  }

  function cancel(id: string, why: string) {
    const p = pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(id);
    p.waiting.forEach((ws) => reply(ws, id, "resize", why));
  }

  return {
    tab: (ws: TermWs, f: { id: string; action?: unknown; tab?: unknown }) =>
      runOp(ws, f.id, "tab", async () => {
        if (!TAB_ACTIONS.includes(f.action as string)) return `action must be one of ${TAB_ACTIONS.join(", ")}`;
        if (f.tab !== undefined && typeof f.tab !== "string") return "tab must be a string like t1";
        const r = await h.tabAction(h.run(), f.id, f.action as TabAction, f.tab as string | undefined);
        return r.ok ? null : redact(r.error ?? `tab ${String(f.action)} failed`);
      }),

    copy: (ws: TermWs, id: string) =>
      runOp(ws, id, "copy", async () => {
        const r = await call(id, ["eval", "--json", COPY_SCRIPT]);
        if ("error" in r) return r.error;
        const clip = clipOf(r.out);
        if ("error" in clip) return clip.error;
        h.send(ws, { type: "bclip", id, text: clip.text });
        return null;
      }),

    dialog: (ws: TermWs, f: { id: string; accept?: unknown; text?: unknown }) =>
      runOp(ws, f.id, "dialog", async () => {
        const cmd = dialogArgs(f.accept, f.text);
        if (typeof cmd === "string") return cmd;
        const { args, stdin } = dialogCall(cmd);
        const error = await errorOf(f.id, args, stdin);
        if (error === null) h.answered?.(f.id);
        return error;
      }),

    resize(ws: TermWs, f: { id: string; w?: unknown; h?: unknown }) {
      const { id } = f;
      try {
        const denied = h.gate(ws, id);
        if (denied) return reply(ws, id, "resize", denied.error);
        const size = viewportOf(f.w, f.h);
        if (typeof size === "string") return reply(ws, id, "resize", size);
        const p = pending.get(id);
        if (p) clearTimeout(p.timer);
        const waiting = (p?.waiting ?? new Set<TermWs>()).add(ws);
        pending.set(id, { ...size, waiting, timer: setTimeout(() => void fire(id), debounceMs) });
      } catch (err) {
        console.warn(`dashboard: browser resize of ${id}: ${(err as Error).message}`);
        reply(ws, id, "resize", `resize of ${id} failed`);
      }
    },

    /** Control went back to the agent: a waiting resize is dropped and a changed page goes back to the launch size. */
    handBack(id: string) {
      cancel(id, `${id} was handed back`);
      if (!resized.delete(id)) return Promise.resolve();
      return chain(id, async () => {
        const error = await errorOf(id, ["set", "viewport", String(AGENT_VIEWPORT.w), String(AGENT_VIEWPORT.h)]);
        if (error !== null) console.warn(`dashboard: browser ${id}: restore the agent's page size: ${error}`);
      });
    },

    /** The session is gone: nothing to restore. */
    end(id: string) {
      cancel(id, `browser session ${id} was closed`);
      resized.delete(id);
    },

    stop() {
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
    },

    /** Waits until the viewport changes queued now have run (tests). */
    settled: () => Promise.all([...chains.values()]).then(() => undefined),
  };
}

export type Ops = ReturnType<typeof createOps>;
