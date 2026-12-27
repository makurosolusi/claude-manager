import type { BrowserDeps } from "./browser.deps.ts";
import { PAGE_TIMEOUT_MS } from "./browser.launch.ts";
import { pageState } from "./browser.observe.ts";
import type { RunResult } from "./browser.runner.ts";

// Every page opening goes through here: agent-browser's `open` waits for the load event, which ads can hold back for
// ever, while the page is usable as soon as its document is parsed.

/** How long the first try waits for the load event. */
export const PAGE_LOAD_MS = 5000;
/** How long a committed page may still take to be parsed. */
export const PAGE_PARSE_MS = 20_000;
// The two ways `open` times out in agent-browser 0.45.1: the new document is there but not loaded, or the old page is still shown.
const STILL_LOADING = "waiting for load state";
const NOT_STARTED = "waiting for the page to start navigating";
export const STILL_LOADING_NOTE = "Parts of the page are still loading; if something is missing, use `claude-manager browser wait --text <text>`.";

const timedOut = (r: RunResult, how: string) => r.code !== 0 && `${r.err}\n${r.out}`.includes(how);

/** Runs `argv` (with `--session <id>` and `open`, `goto` or `navigate`) and returns once the new page is parsed. */
export async function openPage(deps: Pick<BrowserDeps, "run">, argv: string[]): Promise<RunResult> {
  let opened = await deps.run(argv, undefined, { pageTimeoutMs: PAGE_LOAD_MS });
  // The old page is still shown: waiting on it would report it as the new one, so the address is opened once more.
  if (timedOut(opened, NOT_STARTED)) opened = await deps.run(argv, undefined, { pageTimeoutMs: PAGE_TIMEOUT_MS });
  if (!timedOut(opened, STILL_LOADING)) return opened;
  const id = argv[argv.indexOf("--session") + 1]!;
  const flags = ["--observe", "--json"].filter((f) => argv.includes(f));
  const parsed = await deps.run(["--session", id, "wait", "--load", "domcontentloaded", "--timeout", String(PAGE_PARSE_MS), ...flags]);
  if (parsed.code !== 0 || argv.includes("--json")) return parsed;
  // The wait's own first line is replaced by the one a normal open prints, which openedTitle reads.
  const { title } = await pageState(id, deps);
  const out = [title && `✓ ${title}`, STILL_LOADING_NOTE, parsed.out.replace(/^✓ .*\n?/, "").trimEnd()].filter(Boolean).join("\n");
  return { ...parsed, out: `${out}\n` };
}
