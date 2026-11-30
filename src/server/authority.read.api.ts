import type { Database } from "bun:sqlite";
import { dayStart } from "../budget/budget.eval.ts";
import { loadConfig } from "../config/config.store.ts";
import { delegatedUses } from "../db/policy.repository.ts";
import { countGrantsSince } from "../host/approvals.audit.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { currentEtag } from "../policy/policy.apply.ts";
import { delegationOf } from "../policy/policy.delegation.ts";
import { nodePolicyFs } from "../policy/policy.eval.paths.ts";
import { readOverlays } from "../policy/policy.overlays.ts";
import { hostDownResponse } from "./host.down.ts";
import { errorResponse, fail } from "./policy.api.ts";

// GET /api/authority: the delegation scope, the active overlays (read from the file, so it works without the host),
// and today's counts.

/** Host errors as HTTP: down → 503 + start-host, the host's own 4xx pass through, anything else is a bug and rethrows. */
export function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return fail(err.status, err.message);
  throw err;
}

/** GET /api/authority at `at` (today = since local midnight). */
export async function readAuthority(db: Database, at: Date): Promise<Response> {
  try {
    const config = await loadConfig();
    const since = dayStart(at);
    const overlays = readOverlays(nodePolicyFs).filter((o) => Date.parse(o.until) > at.getTime());
    // From the audit file, so grants that already expired (or were revoked) still count.
    const granted = await countGrantsSince(since);
    const used = delegatedUses(db, since).reduce((n, r) => n + r.count, 0);
    const etag = await currentEtag(config, await loadManifest());
    return Response.json({ delegation: delegationOf(config.policy), policyEnabled: !!config.policy?.enabled && config.policy.protect !== "off", overlays, today: { granted, used }, etag });
  } catch (err) {
    return errorResponse(err, "GET /api/authority");
  }
}
