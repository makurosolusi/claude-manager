import type { Database } from "bun:sqlite";
import { basename } from "node:path";
import { loadConfig } from "../config/config.store.ts";
import { delegatedUses } from "../db/policy.repository.ts";
import { countGrantsSince } from "../host/approvals.audit.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { currentEtag } from "../policy/policy.apply.ts";
import { delegationOf } from "../policy/policy.delegation.ts";
import type { Grant } from "../policy/policy.types.ts";
import { hostDownResponse } from "./host.down.ts";
import type { HostCaller } from "./policy.requests.api.ts";
import { errorResponse, fail } from "./policy.api.ts";

// GET /api/authority (split out of grants.api.ts): the delegation scope, the host's active grants and managers, and
// today's counts. Works read-only and without the host (grants and managers then come back empty with `hostDown: true`).

export type GrantView = Grant & { managerId: string; project?: string };
/** Every manager the host knows, by project folder name (the per-manager override list offers all of them). */
export interface ManagerName { id: string; project: string }

const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).toISOString();

/** Active grants from the host, each with its manager's project folder name (when the manager is still known), and the managers. */
async function hostGrants(call: HostCaller): Promise<{ grants: GrantView[]; managers: ManagerName[] }> {
  const { grants } = (await call({ verb: "grants.list", args: {} })) as { grants: Array<Grant & { managerId: string }> };
  const list = (await call({ verb: "list", args: {} })) as { managers: Array<{ id: string; cwd: string }> };
  const managers = list.managers.map((m) => ({ id: m.id, project: basename(m.cwd) }));
  const names = new Map(managers.map((m) => [m.id, m.project]));
  return { grants: grants.map((g) => ({ ...g, project: names.get(g.managerId) })), managers };
}

/** Host errors as HTTP: down → 503 + start-host, the host's own 4xx pass through, anything else is a bug and rethrows. */
export function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return fail(err.status, err.message);
  throw err;
}

/** GET /api/authority at `at` (today = since local midnight). */
export async function readAuthority(db: Database, call: HostCaller, at: Date): Promise<Response> {
  try {
    const config = await loadConfig();
    const since = midnight(at);
    let host: Awaited<ReturnType<typeof hostGrants>> = { grants: [], managers: [] };
    let hostDown = false;
    try {
      host = await hostGrants(call);
    } catch (err) {
      if (!(err instanceof HostDownError)) return hostFailure(err);
      hostDown = true;
    }
    // From the audit file, so grants that already expired (or were revoked) still count, and it works with the host down.
    const granted = await countGrantsSince(since);
    const used = delegatedUses(db, since).reduce((n, r) => n + r.count, 0);
    const etag = await currentEtag(config, await loadManifest());
    return Response.json({
      delegation: delegationOf(config.policy), policyEnabled: !!config.policy?.enabled, ...host, hostDown, today: { granted, used }, etag,
    });
  } catch (err) {
    return errorResponse(err, "GET /api/authority");
  }
}
