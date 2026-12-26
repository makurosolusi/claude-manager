import type { Database } from "bun:sqlite";
import { cleanLine } from "../nodes/nodes.text.ts";
import { assertAlias } from "../nodes/nodes.ssh.ts";
import { explainSsh } from "../nodes/ssh.explain.ts";
import { sshHostNames } from "../nodes/ssh.hosts.ts";
import { isPrivacy } from "./privacy.state.ts";
import type { SshTestResult } from "../nodes/nodes.view.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { refuseNodes } from "./nodes.api.ts";
import { BAD, nodesApiDeps } from "./nodes.read.api.ts";
import { errorResponse, fail } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/remotes/_test {alias}: runs `nodes status --json` over ssh and explains the outcome in plain words.
// Owner only, like every remotes write. The remote's reply is untrusted: it is size-capped, shape-checked and only ever returned as short plain strings.
// POST /api/remotes/_hosts: the `Host` names of the owner's ssh config, to pick one to test. POST so the same guards apply.

const PATH = "/api/remotes/_test";
const HOSTS_PATH = "/api/remotes/_hosts";
const METHOD_NOT_ALLOWED = 405;
/** Largest reply of the remote that is looked at; anything bigger is not a status. */
export const TEST_REPLY_MAX_BYTES = 64 * 1024;
const VERSION_MAX = 40;
const PORT_MAX = 65535;
/**
 * Longer than STATUS_TIMEOUT_MS (15 s) for the add wizard's first connection: a bogus or slow alias can take ssh 18 s to 75 s to fail
 * (resolver retries, then connect), so a 15 s kill left empty stderr and showed "did not answer in time" instead of the real cause.
 */
export const TEST_TIMEOUT_MS = 45_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What the remote said about itself, cleaned to plain strings; null when the reply is too big, not JSON, or not a status object. */
export function parseTestReply(stdout: string): NonNullable<SshTestResult["status"]> | null {
  if (Buffer.byteLength(stdout) > TEST_REPLY_MAX_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim().split("\n").filter(Boolean).pop() ?? "");
  } catch {
    return null; // not JSON: the caller reports an unexpected answer
  }
  if (!isRecord(raw) || typeof raw.protocol !== "number") return null;
  const port = isRecord(raw.dashboard) ? raw.dashboard.port : null;
  return {
    version: typeof raw.nodeVersion === "string" ? cleanLine(raw.nodeVersion, VERSION_MAX) : null,
    signedIn: typeof raw.claudeSignedIn === "boolean" ? raw.claudeSignedIn : null,
    dashboardPort: Number.isInteger(port) && (port as number) >= 1 && (port as number) <= PORT_MAX ? (port as number) : null,
  };
}

async function test(alias: string): Promise<SshTestResult> {
  const r = await nodesApiDeps.runSsh(alias, ["nodes", "status", "--json"], { timeoutMs: TEST_TIMEOUT_MS });
  const out = explainSsh(r);
  if (!out.ok) return out;
  const status = parseTestReply(r.stdout);
  if (status) return { ...out, status };
  return { ok: false, kind: "unknown", title: "The server answered, but not like claude-manager", fix: "Update claude-manager on that machine, then test again.", detail: Buffer.byteLength(r.stdout) > TEST_REPLY_MAX_BYTES ? "the reply was too large" : "the reply was not a status", status: null };
}

/** Seam for tests: which ssh config the names come from. */
export const sshHostsDeps: { names: () => Promise<string[]> } = { names: () => sshHostNames() };

const pathIs = (p: string, path: string): boolean => p === path || p === `${path}/`;
const matches = (p: string): boolean => pathIs(p, PATH) || pathIs(p, HOSTS_PATH);

/** The /api/remotes/_test and /api/remotes/_hosts routes (POST only, owner only). */
export const remotesTestModule: ApiModule = {
  matches,
  isWrite: (method, p) => method === "POST" && matches(p),
  read: () => Response.json({ error: "Use POST", code: "method" }, { status: METHOD_NOT_ALLOWED }),
  async write(req, _db: Database, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
    if (!checked.ok) return checked.res;
    const refused = refuseNodes(req, port);
    if (refused) return refused;
    // Privacy mode never sends machine names; the file is not even read.
    if (pathIs(pathname, HOSTS_PATH)) return Response.json({ hosts: isPrivacy() ? [] : await sshHostsDeps.names() });
    const alias = (checked.body as { alias?: unknown } | null)?.alias;
    if (typeof alias !== "string") return fail(BAD, "alias is required");
    try {
      return Response.json(await test(assertAlias(alias)));
    } catch (err) {
      return errorResponse(err, "ssh test");
    }
  },
};
