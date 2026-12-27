import { hostPath } from "./browser.audit.ts";
import type { BrowserDeps } from "./browser.deps.ts";

/** Most characters of agent-browser's observation (the page tree after an action) shown to the agent. */
export const OBSERVE_MAX_CHARS = 2500;
const OBSERVE_FLAG = "--observe";
const TITLE_MAX_CHARS = 80;
/** Verbs after which agent-browser 0.45.1 can attach a snapshot diff (`--observe`). */
const OBSERVE_VERBS = new Set(["click", "dblclick", "fill", "type", "press", "check", "uncheck", "select", "hover", "scroll", "back", "forward", "reload", "open", "goto", "navigate", "drag", "upload", "wait"]);
/** The header agent-browser prints before the tree: "observation r3 full" (or unchanged, or a delta). */
const OBSERVATION_RE = /^observation r\d+ (\S+)[^\n]*$/m;

/** The argv with `--observe` added for a verb that changes the page; unchanged for any other verb, under --json, or when it is there already. */
export function withObserve(rest: string[], verb: string, verbAt: number): string[] {
  if (!OBSERVE_VERBS.has(verb) || verbAt < 0 || rest.includes(OBSERVE_FLAG) || rest.includes("--json")) return rest;
  const end = rest.indexOf("--", verbAt);
  const at = end === -1 ? rest.length : end; // before any `--`, so it is read as a flag, never as text
  return [...rest.slice(0, at), OBSERVE_FLAG, ...rest.slice(at)];
}

/** How agent-browser's observation block says the page went: "full", "unchanged" or a delta; null when the output has none. */
export const observationKind = (out: string): string | null => OBSERVATION_RE.exec(out)?.[1] ?? null;

/**
 * How many failed requests and uncaught page errors an observation lists. The lines, as agent-browser 0.45.1 prints them:
 * `network: failed GET 127.0.0.1:1/x net::ERR_UNSAFE_PORT`, `network: failed GET /missing404 404`, `page error: Error: boom`.
 * Only the counts are kept; the text can quote the page.
 */
export function observedSignals(out: string): { net: number; pageErr: number } {
  return { net: out.match(/^network: failed /gm)?.length ?? 0, pageErr: out.match(/^page error: /gm)?.length ?? 0 };
}

/** The title from the "✓ <title>" line a launch `open` prints; undefined when there is none (the caller then asks `get title`). */
export const openedTitle = (out: string): string | undefined => /^✓ (.+)$/m.exec(out)?.[1]?.trim();

/** The page the agent is on now: host+path and the title, each null when it could not be read. */
export interface PageState {
  url: string | null;
  title: string | null;
}

/** One agent-browser call (a batch of `get url` and `get title`) for the page's address and title; nulls when it fails, so callers fall back. */
export async function pageState(id: string, deps: Pick<BrowserDeps, "run">): Promise<PageState> {
  const r = await deps.run(["--session", id, "--json", "batch"], JSON.stringify([["get", "url"], ["get", "title"]]));
  if (r.code !== 0) return { url: null, title: null };
  try {
    const steps = JSON.parse(r.out) as { result?: { url?: unknown; title?: unknown } | null }[];
    const url = steps[0]?.result?.url;
    const title = steps[1]?.result?.title;
    return { url: typeof url === "string" && url ? hostPath(url) : null, title: typeof title === "string" ? title : null };
  } catch {
    return { url: null, title: null }; // an agent-browser that does not answer in JSON: the stored page stands in
  }
}

/** `page: host/path "Title"`, the title cut to 80 characters. */
export const pageLine = (url: string, title: string | null): string => `page: ${url}${title ? ` "${title.length > TITLE_MAX_CHARS ? `${title.slice(0, TITLE_MAX_CHARS)}…` : title}"` : ""}`;

/** The observation tree cut to the cap at a line end, with how much was left out and how to read it. */
function capped(body: string): string {
  if (body.length <= OBSERVE_MAX_CHARS) return body;
  const cut = body.lastIndexOf("\n", OBSERVE_MAX_CHARS);
  const shown = body.slice(0, cut > 0 ? cut : OBSERVE_MAX_CHARS);
  return `${shown}\n… ${body.length - shown.length} chars cut; narrow it with \`claude-manager browser snapshot -i -s "#main"\``;
}

/**
 * What a page-changing verb prints: agent-browser's own first line, the page line, then the change (the observation
 * tree, capped; or a "no change" line when nothing changed). Output with no observation gets the page line only.
 */
export function renderObserved(out: string, page: string, label: string): string {
  const m = OBSERVATION_RE.exec(out);
  if (!m) return [out.trimEnd(), page].filter(Boolean).join("\n");
  const head = out.slice(0, m.index).trimEnd();
  const body = out.slice(m.index + m[0].length).trim();
  // A wait that matched is a success: its own line says what matched, so "no change, refs may be stale" would mislead.
  const same = m[1] === "unchanged" && !/^wait\b/.test(label);
  const note = same ?`no change after ${label}. Next: claude-manager browser snapshot -i (refs may be stale)` : "";
  return [head, page, capped(body), note].filter(Boolean).join("\n");
}
