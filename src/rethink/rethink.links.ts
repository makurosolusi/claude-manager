import { lookup } from "node:dns/promises";
import { isInside, linkFault, linksIn, parseNote } from "./rethink.note.ts";
import type { Note } from "./rethink.types.ts";

// Opens the links of a note once: a page that does not exist is refused, one that only refuses robots is fine.

/** For one link, all its redirects together. */
const LINK_TIMEOUT_MS = 5_000;
const HOPS_MAX = 5;
const GONE = [404, 410];
/** What fetch says of a site whose name nobody knows. */
const UNKNOWN_HOST = "ENOTFOUND";
const HEADERS = { "user-agent": "Mozilla/5.0 (compatible; link check)", accept: "text/html,*/*" };

export type FetchLink = (url: string, init: RequestInit) => Promise<Response>;
/** Every address a name stands for. */
export type LookupHost = (host: string) => Promise<{ address: string }[]>;

const systemLookup: LookupHost = (host) => lookup(host, { all: true });
/** Whoever brings a fetch of its own reaches the network its own way: names are looked up only for the real one. */
const lookupFor = (fetchLink: FetchLink): LookupHost => (fetchLink === fetch ? systemLookup : async () => []);

export interface LinkCheck {
  dead: string[];
  /** No link could be reached at all, so there is no network: nothing was checked. */
  unchecked: boolean;
  /** One sentence for each link that leads to an address that must not be opened. */
  faults?: string[];
}

type Answer = "fine" | "dead" | "unknown" | "unreachable" | { fault: string };

/** Where a redirect leads; null for any other answer. */
function nextHop(r: Response, from: string): string | null {
  const to = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
  return to === null ? null : (URL.parse(to, from)?.href ?? to);
}

/** `work`, given up when `signal` fires: a look-up takes no signal of its own. */
function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

/** Asks for the page, following redirects by hand: each address and what its name stands for is judged before it is opened, so a public page cannot lead into this network. */
async function open(url: string, fetchLink: FetchLink, lookupHost: LookupHost): Promise<Answer> {
  const signal = AbortSignal.timeout(LINK_TIMEOUT_MS);
  try {
    let at = url;
    for (let hops = 0; hops <= HOPS_MAX; hops++) {
      const addresses = await within(lookupHost(new URL(at).hostname), signal);
      if (addresses.some((a) => isInside(a.address))) return { fault: `${url}${at === url ? "" : ` leads elsewhere: ${at}`} is an address inside this network: give a page on the internet.` };
      const r = await fetchLink(at, { headers: HEADERS, redirect: "manual", signal });
      r.body?.cancel().catch(() => undefined); // only the status counts; a body that is gone already is fine
      const next = nextHop(r, at);
      if (next === null) return GONE.includes(r.status) ? "dead" : "fine";
      const fault = linkFault(next);
      if (fault) return { fault: `${url} leads elsewhere: ${fault}` };
      at = next;
    }
    return "fine"; // sites send a reader without cookies round and round; the page itself is there
  } catch (err) {
    const e = err as { name?: string; code?: string; cause?: { code?: string } };
    if (e.name === "TimeoutError" || e.name === "AbortError") return "fine"; // slow, not gone
    return [e.code, e.cause?.code].includes(UNKNOWN_HOST) ? "unknown" : "unreachable";
  }
}

/** The links whose page or site does not exist, all asked at the same time. One that is not a public https page is never asked. */
export async function deadLinks(urls: readonly string[], fetchLink: FetchLink = fetch, lookupHost = lookupFor(fetchLink)): Promise<LinkCheck> {
  const asked = urls.filter((u) => linkFault(u) === null);
  const answers = await Promise.all(asked.map((u) => open(u, fetchLink, lookupHost)));
  if (asked.length && answers.every((a) => a === "unknown" || a === "unreachable")) return { dead: [], unchecked: true };
  const faults = answers.flatMap((a) => (typeof a === "object" ? [a.fault] : []));
  return { dead: asked.filter((_, i) => answers[i] === "dead" || answers[i] === "unknown"), unchecked: false, ...(faults.length ? { faults } : {}) };
}

/** The note, or every problem of its text and its links in one answer. */
export async function checkNote(text: string, now: number, fetchLink: FetchLink = fetch, lookupHost?: LookupHost): Promise<{ note: Note; linksUnchecked: boolean } | { problems: string[] }> {
  const parsed = parseNote(text, now);
  const { dead, unchecked, faults = [] } = await deadLinks(linksIn(text), fetchLink, lookupHost);
  const problems = [...("problems" in parsed ? parsed.problems : []), ...faults, ...dead.map((u) => `${u} does not exist: give a page that opens.`)];
  return "note" in parsed && !problems.length ? { note: parsed.note, linksUnchecked: unchecked } : { problems };
}
