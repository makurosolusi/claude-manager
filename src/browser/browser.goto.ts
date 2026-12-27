import type { BrowserDeps } from "./browser.deps.ts";
import type { RunResult } from "./browser.runner.ts";

// Every page opening goes through here: agent-browser's `open` waits for the load event, which ads can hold back for
// ever, while the page is usable as soon as its document is parsed. The address is sent once, never a second time: a
// repeated GET can use up a one-time log-in link, or replace what the owner opened after taking over.

/** How long `open` waits for the load event. */
export const PAGE_LOAD_MS = 5000;
/** How long after that the new page may still take to be parsed. */
export const PAGE_PARSE_MS = 20_000;
// The two ways `open` times out in agent-browser 0.45.1. In both the navigation goes on in Chrome.
const STILL_GOING = ["waiting for load state", "waiting for the page to start navigating"];
/** Where Chrome is after a navigation that failed. */
const ERROR_PAGE = "chrome-error://";
const ERROR_PAGE_MESSAGE = "✗ Navigation failed: the page could not be loaded, the browser shows its error page";
export const STILL_LOADING_NOTE = "Parts of the page are still loading; if something is missing, use `claude-manager browser wait --text <text>`.";

/** True once a document that began after `start` is parsed, so the page shown before the open never passes. */
const arrived = (start: number, blank: boolean) =>
  `Date.now() - performance.now() >= ${start}${blank ? "" : " && location.href !== 'about:blank'"} && document.readyState !== 'loading'`;

/** The full address and title, from one call; the failed call itself when it does not work. */
async function shownPage(deps: Pick<BrowserDeps, "run">, id: string): Promise<{ url: string; title: string } | RunResult> {
  const r = await deps.run(["--session", id, "--json", "batch"], JSON.stringify([["get", "url"], ["get", "title"]]));
  if (r.code !== 0) return r;
  try {
    const [first, second] = JSON.parse(r.out) as { result?: { url?: unknown; title?: unknown } | null }[];
    const url = first?.result?.url;
    const title = second?.result?.title;
    if (typeof url === "string") return { url, title: typeof title === "string" ? title : "" };
  } catch {
    // not JSON: reported below
  }
  return { code: 1, out: "", err: `✗ cannot tell which page ${id} shows: agent-browser gave no address` };
}

/** Runs `argv` (with `--session <id>` and `open`, `goto` or `navigate`) and returns once the new page is parsed. */
export async function openPage(deps: Pick<BrowserDeps, "run">, argv: string[]): Promise<RunResult> {
  const start = Date.now();
  const opened = await deps.run(argv, undefined, { pageTimeoutMs: PAGE_LOAD_MS });
  const said = `${opened.err}\n${opened.out}`;
  if (opened.code === 0 || !STILL_GOING.some((m) => said.includes(m))) return opened;
  const id = argv[argv.indexOf("--session") + 1]!;
  const json = argv.includes("--json");
  const flags = ["--observe", "--json"].filter((f) => argv.includes(f));
  const waited = await deps.run(["--session", id, "wait", "--fn", arrived(start, argv.includes("about:blank")), "--timeout", String(PAGE_PARSE_MS), ...flags]);
  if (waited.code !== 0) return waited;
  const page = await shownPage(deps, id);
  if ("code" in page) return page;
  if (page.url.startsWith(ERROR_PAGE)) {
    return json
      ? { code: 1, out: `${JSON.stringify({ success: false, data: null, error: ERROR_PAGE_MESSAGE.slice(2) })}\n`, err: "" }
      : { code: 1, out: "", err: `${ERROR_PAGE_MESSAGE}\n` };
  }
  // The shape a normal open prints: the JSON fields, or the "✓ <title>" line that openedTitle reads in place of the wait's own.
  if (json) return { ...waited, out: `${JSON.stringify({ success: true, data: page, error: null })}\n` };
  const out = [page.title && `✓ ${page.title}`, `  ${page.url}`, STILL_LOADING_NOTE, waited.out.replace(/^(?:✓ .*|true)\n?/, "").trimEnd()].filter(Boolean).join("\n");
  return { ...waited, out: `${out}\n` };
}
