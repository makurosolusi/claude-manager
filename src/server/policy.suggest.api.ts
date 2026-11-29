import type { Database } from "bun:sqlite";
import { loadConfig } from "../config/config.store.ts";
import { blockCounts } from "../db/policy.repository.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { isCapability, isDecision } from "../policy/policy.presets.ts";
import { readRequests } from "../policy/policy.requests.store.ts";
import { cellValue } from "../policy/policy.service.ts";
import { nextStep, recentStart, SUGGEST_WINDOW_DAYS, suggest, suggestReason, windowStart } from "../policy/policy.suggest.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostDownResponse } from "./host.down.ts";
import { defaultCall, type HostCaller } from "./policy.requests.api.ts";
import { checkWrite } from "./write.guard.ts";

// Policy suggestions: the read works read-only and without the host; filing goes to the host as the owner.

export const SUGGESTIONS_PATH = "/api/policy/suggestions";
export const SUGGESTIONS_FILE_PATH = `${SUGGESTIONS_PATH}/file`;
/** Manager id of a request the owner filed from the dashboard (no manager gets a turn for it). */
export const OWNER_ID = "owner";
const HTTP = { badRequest: 400, conflict: 409, internal: 500 } as const;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });

/** Host errors as HTTP: host down → 503 + start-host, the host's own 4xx pass through, anything else is a bug and rethrows. */
function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return fail(err.status, err.message);
  throw err;
}

/** 200 `{ items }`; a config or requests file that can't be read is a 500 naming the operation. */
async function listItems(db: Database, at: Date): Promise<Response> {
  try {
    const counts = blockCounts(db, windowStart(at), recentStart(at));
    return Response.json({ items: suggest(counts, await loadConfig(), readRequests(), at) });
  } catch (err) {
    return fail(HTTP.internal, `GET ${SUGGESTIONS_PATH}: ${(err as Error).message}`);
  }
}

/** The module, with the host caller and clock injectable for tests. */
const isWrite = (method: string, p: string) => method === "POST" && clean(p) === SUGGESTIONS_FILE_PATH;

export function makePolicySuggestModule(call: HostCaller, now: () => Date = () => new Date()): ApiModule {
  return {
    matches: (p) => clean(p) === SUGGESTIONS_PATH || clean(p) === SUGGESTIONS_FILE_PATH,
    isWrite,
    read: (db, url) => (clean(url.pathname) === SUGGESTIONS_PATH ? listItems(db, now()) : undefined),
    async write(req, db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const b = checked.body as { row?: unknown; cap?: unknown; decision?: unknown } | null;
      if (!b || typeof b !== "object" || typeof b.row !== "string" || !b.row) return fail(HTTP.badRequest, "row: expected a role name");
      if (!isCapability(b.cap)) return fail(HTTP.badRequest, "cap: expected a capability");
      if (!isDecision(b.decision)) return fail(HTTP.badRequest, "decision: expected allow, ask, deny or default");
      const { row, cap, decision } = { row: b.row, cap: b.cap, decision: b.decision };
      const at = now();
      const n = blockCounts(db, windowStart(at), recentStart(at))
        .filter((c) => c.role === row && c.cap === cap)
        .reduce((sum, c) => sum + c.denied + c.escalated + c.asked, 0);
      if (!n) return fail(HTTP.conflict, `${row}.${cap} has no blocks in the last ${SUGGEST_WINDOW_DAYS} days, so there is nothing to suggest`);
      // Only the step the list offers for this cell (ask → allow, deny → ask), never a jump the dashboard did not suggest.
      const from = cellValue(await loadConfig(), row, cap);
      const step = from && nextStep(from);
      if (decision !== step) return fail(HTTP.badRequest, `decision: ${row}.${cap} is ${from ?? "unset"}; the suggested next step is ${step ?? "none"}`);
      try {
        const args = { managerId: OWNER_ID, changes: [{ row, capability: cap, decision }], reason: suggestReason(n) };
        return Response.json(await call({ verb: "policy.request", args }));
      } catch (err) {
        return hostFailure(err);
      }
    },
  };
}

export const policySuggestModule: ApiModule = makePolicySuggestModule(defaultCall);
