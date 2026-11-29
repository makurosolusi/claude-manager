import { loadConfig } from "../config/config.store.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { applyPolicy, currentEtag } from "../policy/policy.apply.ts";
import { delegationOf } from "../policy/policy.delegation.ts";
import { SESSION_ID_RE } from "../policy/policy.agents.ts";
import { setDelegation } from "../policy/policy.service.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostFailure, readAuthority } from "./authority.read.api.ts";
import { actedBy } from "./devices.store.ts";
import { defaultCall, type HostCaller } from "./policy.requests.api.ts";
import { errorResponse, fail, STATUS } from "./policy.api.ts";
import { checkWrite, readCapped } from "./write.guard.ts";

// Manager authority (v0.7.0): the delegation scope the owner sets, the grants managers made, and today's use of them.
// Reads (authority.read.api.ts) work read-only and without the host; writes need the guard.

export type { GrantView, ManagerName } from "./authority.read.api.ts";
export const AUTHORITY_PATH = "/api/authority";
const DELEGATION_PATH = `${AUTHORITY_PATH}/delegation`;
const GRANTS_PATH = `${AUTHORITY_PATH}/grants`;
const ONE_GRANT = /^\/api\/authority\/grants\/([^/]+)\/([^/]+)$/;
const clean = (p: string) => p.replace(/\/+$/, "") || "/";
/** Who revokes from the dashboard, as `grants.revoke` takes it: "owner:loopback" or "owner:<device id>". */
const ownerBy = (req: Request) => `owner:${actedBy(req)}`;


async function putDelegation(body: unknown, ifMatch: string | null): Promise<Response> {
  if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
  try {
    await applyPolicy((config) => setDelegation(config, body), { expectedEtag: ifMatch });
    const config = await loadConfig();
    return Response.json({ delegation: delegationOf(config.policy), etag: await currentEtag(config, await loadManifest()) });
  } catch (err) {
    return errorResponse(err, `PUT ${DELEGATION_PATH}`);
  }
}

/**
 * DELETE /grants needs `{ confirm: true }` (the write guard does not read a DELETE body, so it is read here, capped at
 * MAX_BODY_BYTES like every other body). An oversized or non-JSON body is the same answer as a missing confirm.
 */
async function confirmed(req: Request): Promise<boolean> {
  const bytes = await readCapped(req);
  if (!bytes) return false;
  try {
    return (JSON.parse(new TextDecoder().decode(bytes)) as { confirm?: unknown } | null)?.confirm === true;
  } catch {
    return false; // not JSON: same answer as a missing confirm
  }
}

async function revoke(call: HostCaller, args: Record<string, unknown>, by: string): Promise<number> {
  return ((await call({ verb: "grants.revoke", args: { ...args, by } })) as { revoked: number }).revoked;
}

async function revokeAll(call: HostCaller, by: string): Promise<Response> {
  const { grants } = (await call({ verb: "grants.list", args: {} })) as { grants: Array<{ managerId: string }> };
  let revoked = 0;
  for (const managerId of new Set(grants.map((g) => g.managerId))) revoked += await revoke(call, { managerId, all: true }, by);
  return Response.json({ revoked });
}

/** The module, with the host caller and clock injectable for tests. */
const isWrite = (m: string, p: string) =>
  (m === "PUT" && clean(p) === DELEGATION_PATH) || (m === "DELETE" && (clean(p) === GRANTS_PATH || ONE_GRANT.test(clean(p))));

export function makeGrantsModule(call: HostCaller, now: () => Date = () => new Date()): ApiModule {
  return {
    matches: (p) => clean(p) === AUTHORITY_PATH || clean(p).startsWith(`${AUTHORITY_PATH}/`),
    isWrite,
    read: (db, url) => (clean(url.pathname) === AUTHORITY_PATH ? readAuthority(db, call, now()) : undefined),
    async write(req, _db, pathname, session, port) {
      const path = clean(pathname);
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      if (path === DELEGATION_PATH) return putDelegation(checked.body, req.headers.get("if-match"));
      try {
        if (path === GRANTS_PATH) {
          if (!(await confirmed(req))) return fail(STATUS.badRequest, 'DELETE /api/authority/grants needs { "confirm": true }');
          return await revokeAll(call, ownerBy(req));
        }
        const [, managerId, id] = ONE_GRANT.exec(path)!.map((s) => decodeURIComponent(s!));
        if (!SESSION_ID_RE.test(managerId!)) return fail(STATUS.badRequest, "manager id: expected a session id");
        return Response.json({ revoked: await revoke(call, { managerId, id }, ownerBy(req)) });
      } catch (err) {
        if (err instanceof URIError) return fail(STATUS.badRequest, "invalid path encoding");
        return hostFailure(err);
      }
    },
  };
}

export const grantsModule: ApiModule = makeGrantsModule(defaultCall);
