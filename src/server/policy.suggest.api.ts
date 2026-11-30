import type { Database } from "bun:sqlite";
import { loadConfig } from "../config/config.store.ts";
import { blockCounts } from "../db/policy.repository.ts";
import { loadManifest, skippedPresets } from "../install/install.manifest.ts";
import { isCapability } from "../policy/policy.presets.ts";
import { readRequests } from "../policy/policy.requests.store.ts";
import { recentStart, suggest, windowStart } from "../policy/policy.suggest.ts";
import type { ApiModule } from "./api.routes.ts";
import { isDismissed, readDismissed, setDismissed } from "./policy.suggest.dismiss.ts";
import { checkWrite } from "./write.guard.ts";

// Policy suggestions: the read works read-only and without the host; the only write is a dismissal (a local file).

export const SUGGESTIONS_PATH = "/api/policy/suggestions";
/** POST `{ row, cap, dismissed? }`: hides a suggestion for a week (`dismissed: false` is the Undo). */
export const SUGGESTIONS_DISMISS_PATH = `${SUGGESTIONS_PATH}/dismiss`;
const HTTP = { badRequest: 400, internal: 500 } as const;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });

/** 200 `{ items }` without the dismissed ones; a config, requests or dismissals file that can't be read is a 500 naming the operation. */
async function listItems(db: Database, at: Date): Promise<Response> {
  try {
    const counts = blockCounts(db, windowStart(at), recentStart(at));
    const dismissed = readDismissed(at);
    const items = suggest(counts, await loadConfig(), readRequests(), at, (row, cap) => isDismissed(dismissed, row, cap), skippedPresets(await loadManifest()));
    return Response.json({ items });
  } catch (err) {
    return fail(HTTP.internal, `GET ${SUGGESTIONS_PATH}: ${(err as Error).message}`);
  }
}

const isWrite = (method: string, p: string) => method === "POST" && clean(p) === SUGGESTIONS_DISMISS_PATH;

/** POST dismiss body → 200 `{ dismissed }`; 400 on a bad body, 500 naming the file when it can't be written. */
function dismiss(b: { row?: unknown; cap?: unknown; dismissed?: unknown }, at: Date): Response {
  if (typeof b.row !== "string" || !b.row) return fail(HTTP.badRequest, "row: expected a role name");
  if (!isCapability(b.cap)) return fail(HTTP.badRequest, "cap: expected a capability");
  if (b.dismissed !== undefined && typeof b.dismissed !== "boolean") return fail(HTTP.badRequest, "dismissed: expected true or false");
  const on = b.dismissed !== false;
  try {
    setDismissed(b.row, b.cap, on, at);
  } catch (err) {
    return fail(HTTP.internal, `POST ${SUGGESTIONS_DISMISS_PATH} ${b.row}.${b.cap}: ${(err as Error).message}`);
  }
  return Response.json({ dismissed: on });
}

/** The module, with the clock injectable for tests. */
export function makePolicySuggestModule(now: () => Date = () => new Date()): ApiModule {
  return {
    matches: (p) => [SUGGESTIONS_PATH, SUGGESTIONS_DISMISS_PATH].includes(clean(p)),
    isWrite,
    read: (db, url) => (clean(url.pathname) === SUGGESTIONS_PATH ? listItems(db, now()) : undefined),
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const b = checked.body as { row?: unknown; cap?: unknown; dismissed?: unknown } | null;
      if (!b || typeof b !== "object") return fail(HTTP.badRequest, "body must be a JSON object");
      return dismiss(b, now());
    },
  };
}

export const policySuggestModule: ApiModule = makePolicySuggestModule();
