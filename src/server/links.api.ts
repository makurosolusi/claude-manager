import { loadConfigSync } from "../config/config.store.ts";
import { lookedUp, normalAddress } from "../managers/link.titles.ts";
import { findTranscript } from "../managers/transcript.read.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { makePageReader, plainText, type PageInfo } from "./link.page.ts";
import { fail } from "./policy.api.ts";
import { checkRead, type WriteSession } from "./write.guard.ts";

// GET /api/links/card?session=<id>&url=<address>[&page=0] -> LinkCard, what a hover card shows about a web link.
// A page is read only when this chat already looked its address up (link.titles.ts) and `linkPreviews` is on; `page=0`
// answers from the transcript alone. Owner's page only, like the file routes; an agent's request is refused.

const CARD = "/api/links/card";
const FORBIDDEN = 403;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const NOT_ALLOWED = 405;
const AGENT_REFUSED = "Only the owner's page reads link cards; agents use their own tools.";
const TITLE_MAX = 200;

/** `site` may be the name the page claims; `host` is always the real host of the address. */
export interface LinkCard { url: string; host: string; site: string; title?: string; description?: string; icon?: string; from: "address" | "search" | "page" }

const clean = (p: string) => p.replace(/\/+$/, "") || "/";

async function answer(url: URL, req: Request | undefined, session: WriteSession | undefined, read: (address: string) => Promise<PageInfo | null>): Promise<Response> {
  const denied = checkRead(req, session);
  if (denied) return denied;
  if (callerOfRequest(req!)?.agent) return fail(FORBIDDEN, AGENT_REFUSED); // checkRead refused a missing request above
  const asked = url.searchParams.get("url") ?? "";
  const address = normalAddress(asked);
  if (!address) return fail(BAD_REQUEST, "url: expected an http or https address");
  const transcript = findTranscript(url.searchParams.get("session") ?? "");
  if (!transcript) return fail(NOT_FOUND, "session: no such chat");
  const known = lookedUp(transcript).get(address);
  const page = known && url.searchParams.get("page") !== "0" && loadConfigSync().linkPreviews !== false ? await read(address) : null;
  const searched = known?.title ? plainText(known.title, TITLE_MAX) : undefined;
  const host = new URL(address).hostname;
  const card: LinkCard = {
    url: asked,
    host,
    site: host.replace(/^www\./, ""),
    ...(searched ? { title: searched } : {}),
    ...page,
    from: page ? "page" : searched ? "search" : "address",
  };
  return Response.json(card, { headers: { "Cache-Control": "no-store" } });
}

/** The module; the page reader is injectable for tests. */
export function makeLinksModule(read: (address: string) => Promise<PageInfo | null> = makePageReader()): ApiModule {
  return {
    matches: (p) => clean(p) === CARD,
    isWrite: () => false,
    read: (_db, url, req, session) => answer(url, req, session, read),
    write: async () => fail(NOT_ALLOWED, "method not allowed"),
  };
}

export const linksModule: ApiModule = makeLinksModule();
