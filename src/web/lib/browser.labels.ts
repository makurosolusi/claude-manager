import type { HistoryOutcome } from "../../browser/browser.history.ts";
import type { LedgerRow } from "../../browser/browser.ledger.ts";

// Plain words for the Browser page: where a session is ("This computer (port 5895)/login", "example.com/pay"), what a history
// step did ("Clicked 'Sign in'", "Waited for text 'Login' — timed out after 25 s") and how a session ended. Old rows
// without `to`, `arg` or `timeoutMs` still read, with the generic wording.

/** Longest path shown after the host; a longer one is cut with an ellipsis. */
export const PLACE_PATH_MAX = 24;
const ELLIPSIS = "…";
const DASH = " — ";
const MS_PER_S = 1000;
/** Hosts that are this machine: shown as "This computer". */
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "0.0.0.0", "[::1]", "::1"]);
const LOCAL_APP = "This computer";

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - ELLIPSIS.length)}${ELLIPSIS}` : text);
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Splits host+path (or a full URL) into host, port and path; the scheme, query and fragment are dropped. */
function partsOf(target: string): { host: string; port: string; path: string } {
  const bare = target.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[?#].*$/, "");
  const slash = bare.indexOf("/");
  const hostPort = slash < 0 ? bare : bare.slice(0, slash);
  const path = slash < 0 ? "" : bare.slice(slash).replace(/\/$/, "");
  const m = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/.exec(hostPort);
  return { host: (m?.[1] ?? hostPort).toLowerCase(), port: m?.[2] ?? "", path };
}

/** Where a page is, for people: this machine reads "This computer (port 5895)/login", any other place its host plus a short path. Empty for none. */
export function placeLabel(target: string | null | undefined): string {
  if (!target) return "";
  const { host, port, path } = partsOf(target);
  if (!host) return "";
  const short = cut(path, PLACE_PATH_MAX);
  if (LOCAL_HOSTS.has(host) || /^127\./.test(host)) return `${LOCAL_APP}${port ? ` (port ${port})` : ""}${short}`;
  return `${host}${port ? `:${port}` : ""}${short}`;
}

/** Why a step failed or was refused, in words: "Timed out after 25 s", "Page closed", "Not found", "Failed (exit 2)". */
export function failureText(r: Pick<LedgerRow, "result" | "reason" | "timeoutMs">): string {
  const reason = r.reason ?? "";
  if (r.result === "denied") {
    if (reason === "paused") return "Held: you had control";
    if (reason === "loop") return "Stopped: the same step repeated";
    return reason ? `Refused (${reason})` : "Refused";
  }
  if (reason === "timeout") return r.timeoutMs ? `Timed out after ${Math.round(r.timeoutMs / MS_PER_S)} s` : "Timed out";
  if (reason === "page-closed") return "Page closed";
  if (reason === "not-found") return "Not found";
  const exit = /^exit-(\d+)$/.exec(reason);
  return exit ? `Failed (exit ${exit[1]})` : "Failed";
}

/** Why the reaper or the cap closed a session. */
const CLOSE_TEXT: Record<string, string> = { idle: "Closed after sitting idle", unreachable: "Closed: the browser stopped answering", cap: "Closed to make room for a new one" };
const NAV_VERBS = new Set(["open", "goto", "navigate"]);
/** Verbs that take no argument worth showing (or whose argument is never kept). */
const PLAIN: Record<string, string> = {
  back: "Went back", forward: "Went forward", reload: "Reloaded the page", snapshot: "Read the page", screenshot: "Took a screenshot",
  fill: "Typed into a field", type: "Typed text", scroll: "Scrolled", hover: "Hovered", select: "Picked an option", check: "Ticked a box",
  uncheck: "Cleared a box", eval: "Ran a script", get: "Read page details", record: "Recorded the screen", "needs-you": "Asked you to take over", upload: "Uploaded a file",
};

/** What the kept argument of a wait was for: text, an address, or an element. */
function waitedFor(arg: string): string {
  const text = /^--text\s+(.+)$/.exec(arg);
  if (text) return ` for text '${text[1]}'`;
  const url = /^--url\s+(.+)$/.exec(arg);
  if (url) return ` for the address ${url[1]}`;
  if (/^--load\b/.test(arg)) return " for the page to load";
  if (/^\d+$/.test(arg)) return ` ${Math.round(Number(arg) / MS_PER_S)} s`;
  const words = arg.split(/\s+/).filter((w) => !w.startsWith("-")).join(" ");
  return words ? ` for '${words}'` : "";
}

/** What the step did, in a sentence ("Opened example.com", "Clicked 'Sign in'"), without how it ended. */
function actionText(r: Pick<LedgerRow, "verb" | "arg" | "target" | "to" | "reason">): string {
  const arg = r.arg?.trim() ?? "";
  if (NAV_VERBS.has(r.verb)) {
    const place = placeLabel(r.to || r.target);
    return place ? `Opened ${place}` : "Opened a page";
  }
  if (r.verb === "close") return CLOSE_TEXT[r.reason ?? ""] ?? "Closed the browser";
  if (r.verb === "wait") return `Waited${arg ? waitedFor(arg) : ""}`;
  if (r.verb === "click") return arg ? `Clicked '${arg.replace(/^--\S+\s+/, "")}'` : "Clicked";
  if (r.verb === "press") return arg ? `Pressed ${arg}` : "Pressed a key";
  if (r.verb === "find") return arg ? `Looked for ${arg}` : "Looked for an element";
  return PLAIN[r.verb] ?? (r.verb ? `${r.verb.charAt(0).toUpperCase()}${r.verb.slice(1)}` : "Step");
}

/** One history step in plain words; a failed or refused one ends with why ("— timed out after 25 s"). */
export function stepLabel(r: Pick<LedgerRow, "verb" | "result" | "reason" | "arg" | "target" | "to" | "timeoutMs">): string {
  const action = actionText(r);
  return r.result === "ok" ? action : `${action}${DASH}${lowerFirst(failureText(r))}`;
}

const OUTCOME_TEXT: Record<HistoryOutcome, string> = { done: "Completed", failed: "Failed", stopped: "Stopped", open: "Open now" };

/** How a session ended, as its chip says it. */
export const outcomeLabel = (o: HistoryOutcome): string => OUTCOME_TEXT[o];
