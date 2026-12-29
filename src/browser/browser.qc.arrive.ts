import type { BrowserDeps } from "./browser.deps.ts";
import { PAGE_LOAD_MS } from "./browser.goto.ts";
import { runPlan, said } from "./browser.qc.batch.ts";
import type { PageRequest } from "./browser.qc.faults.ts";
import { addressOf } from "./browser.qc.report.ts";
import { BLANK_URL } from "./browser.session.ts";

// Opens the page `browser qc` was asked for and makes sure it is that page which is checked. While an address has not
// answered, the page before it is still there, and every command that touches it hangs for half a minute: so the list of
// requests is asked first, which hangs never, and only then the page itself.

/** An address gets this long to answer, counted from the moment it was asked. */
export const ANSWER_MS = 20_000;
const POLL_MS = 200;
/** A request may be stamped slightly before `open` was called. */
const SLACK_MS = 50;
/** `open` ran out of time but the navigation goes on, as browser.goto.ts knows it. */
const STILL_GOING_RE = /waiting for (?:load state|the page to start navigating)/;
const BEGAN_SCRIPT = "JSON.stringify(performance.timeOrigin)";

/** Null once the asked page is there, even if parts of it still load; else what to tell. `began`: when the page before it began. */
export async function openAsked(run: BrowserDeps["run"], id: string, url: string, began: number, answerMs = ANSWER_MS): Promise<string | null> {
  const start = Date.now();
  let why = "";
  const gone = await runPlan(run, id, [{ command: ["open", url], failed: (w) => void (why = w) }], Math.min(PAGE_LOAD_MS, answerMs));
  if (gone) return gone;
  if (!STILL_GOING_RE.test(why)) return why || null;

  /** The document's last request has its answer; a redirect is not one yet. */
  const answered = async () => {
    let last: PageRequest | undefined;
    const broken = await runPlan(run, id, [{ command: ["network", "requests"], take: (r) => void (last = (r.requests as PageRequest[]).filter((q) => q.resourceType === "Document" && q.timestamp >= start - SLACK_MS).at(-1)) }]);
    return !broken && !!last && (!!last.error || (!!last.status && Math.floor(last.status / 100) !== 3));
  };
  let there = await answered();
  while (!there && Date.now() - start < answerMs) {
    await Bun.sleep(POLL_MS);
    there = await answered();
  }
  let now = began;
  if (there) await runPlan(run, id, [{ command: ["eval", BEGAN_SCRIPT], take: (r) => void (now = said<number>(r)) }]);
  if (now !== began) return null;
  // Gives the tab up to an empty page: with the request still open every later command would hang.
  const left = await runPlan(run, id, [{ command: ["open", BLANK_URL], failed: (w) => void (why = w) }], PAGE_LOAD_MS);
  return `${addressOf(url)} did not answer within ${Math.round(answerMs / 1000)} s${left ? `, and the browser could not leave it (${left})` : ""}`;
}
