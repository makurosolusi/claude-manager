import type { Caller } from "../control/control.caller.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { execVerb, type ExecResult } from "./browser.exec.ts";
import { resetLoop } from "./browser.loop.ts";
import { claimNarration } from "./browser.narrate.ts";
import { updateSession } from "./browser.registry.ts";

// T-906: page-level steps shared by `browser scroll --slow` and the browser_page MCP tool. Every step that touches the
// page runs through execVerb (control check, gate, audit); the reads here (scroll position, viewport, focused field) are
// probes like pageState: they change nothing.

/** A slow scroll is cut into this many steps... */
export const SLOW_STEPS = 6;
/** ...spread over about this long (the steps themselves take time too, so it is a floor, not a pace). */
export const SLOW_SCROLL_MS = 2000;
export const SCROLL_DIRS = ["up", "down"] as const;
export type ScrollDir = (typeof SCROLL_DIRS)[number];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One `--json eval` answer's result; undefined when the call failed or did not answer in JSON. */
export async function evalProbe(id: string, js: string, deps: BrowserDeps): Promise<unknown> {
  const r = await deps.run(["--session", id, "--json", "eval", js]);
  if (r.code !== 0) return undefined;
  try {
    return (JSON.parse(r.out) as { data?: { result?: unknown } }).data?.result;
  } catch {
    return undefined;
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
export const scrollYOf = async (id: string, deps: BrowserDeps) => num(await evalProbe(id, "window.scrollY", deps));
export const viewportOf = async (id: string, deps: BrowserDeps) => num(await evalProbe(id, "window.innerHeight", deps));

/** The focused element's type, autocomplete, name, aria-label and placeholder, joined by spaces; "" when nothing is focused. */
export async function focusedField(id: string, deps: BrowserDeps): Promise<string> {
  const js = "(() => { const e = document.activeElement; if (!e || e === document.body) return ''; return [e.type, e.autocomplete, e.name, e.getAttribute('aria-label'), e.placeholder].filter(Boolean).join(' '); })()";
  const v = await evalProbe(id, js, deps);
  return typeof v === "string" ? v : "";
}

/** Speaks one step line (under the session's 3 s narration gap) when the session's wiring has a voice. */
export async function narrateStep(id: string, line: string, deps: BrowserDeps): Promise<void> {
  if (!deps.narrate) return;
  let speak = false;
  updateSession(id, (s) => void (speak = claimNarration(s, deps.now(), deps.ownerAsked)));
  if (speak) await deps.narrate(line);
}

export interface ScrollResult extends ExecResult {
  before: number | null;
  after: number | null;
  /** Steps that ran (1 for a plain scroll). */
  steps: number;
  /** scrollY after each step of a slow scroll. */
  trail: number[];
}

/**
 * Scrolls `px` pixels: one `scroll` verb, or with `slow` SLOW_STEPS smaller ones over about SLOW_SCROLL_MS. Each step is
 * a full execVerb call, so a takeover between steps stops the rest (exit 75). A step that did not move the page ends the
 * scroll (the end of the page); one that did clears the loop count, since a scroll moves the page even when the tree is unchanged.
 */
export async function scrollPage(id: string, dir: ScrollDir, px: number, slow: boolean, caller: Caller, deps: BrowserDeps, wait = sleep): Promise<ScrollResult> {
  const before = await scrollYOf(id, deps);
  const n = slow ? SLOW_STEPS : 1;
  const stepPx = Math.max(1, Math.ceil(px / n));
  const gap = slow ? Math.floor(SLOW_SCROLL_MS / n) : 0;
  const trail: number[] = [];
  let last = before;
  let r: ExecResult = { code: 0, out: "", err: "" };
  let steps = 0;
  for (let i = 0; i < n; i++) {
    const t0 = deps.now();
    r = await execVerb(id, ["scroll", dir, String(stepPx)], caller, deps);
    if (r.code !== 0) break;
    steps++;
    if (!slow) break;
    const y = await scrollYOf(id, deps);
    if (y === null || y === last) break;
    trail.push(y);
    last = y;
    updateSession(id, resetLoop);
    if (i < n - 1) await wait(Math.max(0, gap - (deps.now() - t0)));
  }
  const after = trail.at(-1) ?? (await scrollYOf(id, deps));
  return { ...r, before, after, steps, trail };
}
