import { linkFault, linksIn, parseNote } from "./rethink.note.ts";
import type { Note } from "./rethink.types.ts";

// Opens the links of a note once: a page that does not exist is refused, one that only refuses robots is fine.

const LINK_TIMEOUT_MS = 5_000;
const GONE = [404, 410];
/** What fetch says of a site whose name nobody knows. */
const UNKNOWN_HOST = "ENOTFOUND";
const HEADERS = { "user-agent": "Mozilla/5.0 (compatible; link check)", accept: "text/html,*/*" };

export type FetchLink = (url: string, init: RequestInit) => Promise<Response>;

export interface LinkCheck {
  dead: string[];
  /** No link could be reached at all, so there is no network: nothing was checked. */
  unchecked: boolean;
}

type Answer = "fine" | "dead" | "unknown" | "unreachable";

async function open(url: string, fetchLink: FetchLink): Promise<Answer> {
  try {
    const r = await fetchLink(url, { headers: HEADERS, redirect: "follow", signal: AbortSignal.timeout(LINK_TIMEOUT_MS) });
    r.body?.cancel().catch(() => undefined); // only the status counts; a body that is gone already is fine
    return GONE.includes(r.status) ? "dead" : "fine";
  } catch (err) {
    const e = err as { name?: string; code?: string; cause?: { code?: string } };
    if (e.name === "TimeoutError" || e.name === "AbortError") return "fine"; // slow, not gone
    return [e.code, e.cause?.code].includes(UNKNOWN_HOST) ? "unknown" : "unreachable";
  }
}

/** The links whose page or site does not exist, all asked at the same time. One that is not a public https page is never asked. */
export async function deadLinks(urls: readonly string[], fetchLink: FetchLink = fetch): Promise<LinkCheck> {
  const asked = urls.filter((u) => linkFault(u) === null);
  const answers = await Promise.all(asked.map((u) => open(u, fetchLink)));
  if (asked.length && answers.every((a) => a === "unknown" || a === "unreachable")) return { dead: [], unchecked: true };
  return { dead: asked.filter((_, i) => answers[i] === "dead" || answers[i] === "unknown"), unchecked: false };
}

/** The note, or every problem of its text and its links in one answer. */
export async function checkNote(text: string, now: number, fetchLink: FetchLink = fetch): Promise<{ note: Note; linksUnchecked: boolean } | { problems: string[] }> {
  const parsed = parseNote(text, now);
  const { dead, unchecked } = await deadLinks(linksIn(text), fetchLink);
  const problems = [...("problems" in parsed ? parsed.problems : []), ...dead.map((u) => `${u} does not exist: give a page that opens.`)];
  return "note" in parsed && !problems.length ? { note: parsed.note, linksUnchecked: unchecked } : { problems };
}
