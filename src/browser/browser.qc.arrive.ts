import type { BrowserDeps } from "./browser.deps.ts";
import { PAGE_LOAD_MS } from "./browser.goto.ts";
import { runPlan, said } from "./browser.qc.batch.ts";
import type { PageRequest } from "./browser.qc.faults.ts";
import { addressOf } from "./browser.qc.report.ts";
import { BLANK_URL } from "./browser.session.ts";

// Opens the page `browser qc` was asked for and makes sure it is that page which is checked. `open` alone waits for the load
// event, which adverts hold back: it is left as soon as the page is asked for, and what is on the page is waited for there
// (browser.qc.page.ts). While an address has not answered, the page before it is still there, and every command that touches it
// hangs for half a minute: so the list of requests is asked first, which hangs never, and only then the page itself.

type Run = BrowserDeps["run"];

/** An address gets this long to answer, counted from the moment it was asked. */
export const ANSWER_MS = 20_000;
/** `open` asks for the address at once; what comes of it is looked up afterwards. */
const ASK_MS = 150;
const POLL_MS = 50;
/** A request may be stamped slightly before `open` was called. */
const SLACK_MS = 50;
/** `open` ran out of time but the navigation goes on, as browser.goto.ts knows it. */
const STILL_GOING_RE = /waiting for (?:load state|the page to start navigating)/;
/** When the page now shown began; 0 for the empty page a browser starts with. */
const SHOWN_SCRIPT = `JSON.stringify(location.href===${JSON.stringify(BLANK_URL)}?0:performance.timeOrigin)`;
/** No failure by itself: a page that sends itself on at once ends its own request too. */
const ABORTED = "net::ERR_ABORTED";
const SILENT = Symbol("no answer yet");

const plainOf = (url: string) => new URL(url).href.split("#")[0]!;

/** Null once the asked page is there, even if parts of it still load; else why it can't be. `began`: when the page before it began. */
async function seek(run: Run, id: string, url: string, start: number, began: number, waitMs: number): Promise<string | null | typeof SILENT> {
  for (;;) {
    let last: PageRequest | undefined;
    await runPlan(run, id, [{
      command: ["network", "requests"],
      take: (r) => {
        const asked = (r.requests as PageRequest[]).filter((q) => q.resourceType === "Document" && q.timestamp >= start - SLACK_MS);
        // Frames are documents too, and one that never answers says nothing about the page. A redirect keeps the number.
        const first = asked.find((q) => q.url === plainOf(url)) ?? asked[0];
        last = asked.filter((q) => q.requestId === first?.requestId).at(-1);
      },
    }]);
    const error = last?.error?.split(" ")[0];
    if (error && error !== ABORTED) return `Navigation failed: ${error}`;
    if (error || (last?.status && Math.floor(last.status / 100) !== 3)) {
      let isNew = false;
      await runPlan(run, id, [{ command: ["eval", SHOWN_SCRIPT], take: (r) => { const now = said<number>(r); isNew = now !== 0 && now !== began; } }]);
      if (isNew) return null;
      if (error) return `Navigation failed: ${error}`;
    }
    if (Date.now() - start >= waitMs) return SILENT;
    await Bun.sleep(POLL_MS);
  }
}

/** Null once the asked page is there; else what to tell. */
export async function openAsked(run: Run, id: string, url: string, began: number, answerMs = ANSWER_MS): Promise<string | null> {
  const start = Date.now();
  let why = "";
  const gone = await runPlan(run, id, [{ command: ["open", url], failed: (w) => void (why = w) }], ASK_MS);
  if (gone) return gone;
  if (!STILL_GOING_RE.test(why)) return why || null;
  const lost = await seek(run, id, url, start, began, answerMs);
  if (lost !== SILENT) return lost;
  // Gives the tab up to an empty page: with the request still open every later command would hang.
  const left = await runPlan(run, id, [{ command: ["open", BLANK_URL], failed: (w) => void (why = w) }], PAGE_LOAD_MS);
  return `${addressOf(url)} did not answer within ${Math.round(answerMs / 1000)} s${left ? `, and the browser could not leave it (${left})` : ""}`;
}

/** `run` for opening the check's own browser: its `open` ends once the page is there, or when it would have without this. */
export const openingEarly = (run: Run): Run => async (argv, stdin, opts) => {
  if (argv.at(-2) !== "open") return run(argv, stdin, opts);
  const start = Date.now();
  const r = await run(argv, stdin, { ...opts, pageTimeoutMs: ASK_MS });
  if (r.code === 0 || !STILL_GOING_RE.test(`${r.err}\n${r.out}`)) return r;
  const lost = await seek(run, argv[argv.indexOf("--session") + 1]!, argv.at(-1)!, start, 0, opts?.pageTimeoutMs ?? PAGE_LOAD_MS);
  return typeof lost === "string" ? { code: 1, out: "", err: `✗ ${lost}\n` } : r;
};
