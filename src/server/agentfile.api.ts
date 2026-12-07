import { type AgentFilePlan, agentFileBuild, planAgentFile } from "../agentfile/agentfile.install.ts";
import { exportAgentFile } from "../agentfile/agentfile.export.ts";
import { AGENT_FILE_MAX_BYTES } from "../agentfile/agentfile.parse.ts";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { UPDATE_ACTIONS, type UpdateAction } from "../market/market.update.ts";
import type { MarketDeps } from "../market/market.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { flag, need, noEtag, str } from "./market.write.api.ts";
import { errorResponse, trim } from "./policy.api.ts";
import { maskPaths } from "./privacy.state.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Sharing an agent as one `.agent` file (design: SCH/06-agent-file-design.md).
//   POST /api/agent-file/install {text, dryRun?, name?, divisions?, acceptCode?, action?, acceptNewTools?, acceptCodeChange?, allowDowngrade?}
//        dryRun answers {plan}; the real call needs If-Match and answers 201 {name, kind, applied, etag, backed_up, skill_backup?}
//   GET  /api/agents/:name/export   the file as an attachment (owner only, page token); a note (edits left out) is in X-Agent-Note

const INSTALL = "/api/agent-file/install";
const EXPORT = /^\/api\/agents\/([^/]+)\/export$/;
const CREATED = 201;
const FORBIDDEN = 403;
/** The file travels as a JSON string inside a JSON body, so its escapes can double its size; the parser still enforces the 4 MiB on the file itself. */
const BODY_SLACK = 64 * 1024;
const BODY_MAX = 2 * AGENT_FILE_MAX_BYTES + BODY_SLACK;
export const NOTE_HEADER = "x-agent-note";
export const AGENT_FILE_REFUSED = "An agent may not export agents; the owner exports from the dashboard.";

const isInstall = (pathname: string) => trim(pathname) === INSTALL;

/** What the page may see of a plan: never `hire` or `update`, which hold the verified bytes. */
export const planView = ({ kind, name, signed, message, hint, preview, needsSkills }: AgentFilePlan) => ({ kind, name, signed, message, hint, preview, needsSkills });

/** `errorResponse`, plus the machine `code` of a refusal (`revoked`, `bad-signature`, `too-big`…) so the page never matches message text. */
function failure(err: unknown, what: string): Response {
  if (err instanceof CliError && err.code) return Response.json({ error: maskPaths(err.message), code: err.code }, { status: REASON_STATUS[err.reason] });
  return errorResponse(err, what);
}

async function install(body: Record<string, unknown>, ifMatch: string | null, req: Request, deps: MarketDeps): Promise<Response> {
  const dry = flag(body.dryRun, "dryRun");
  if (!dry && ifMatch === null) return noEtag();
  const as = str(body.name, "name");
  const plan = await planAgentFile(need(body.text, "text"), { as, deps });
  if (dry) return Response.json({ plan: planView(plan) });
  const action = str(body.action, "action") as UpdateAction | undefined;
  if (action !== undefined && !UPDATE_ACTIONS.includes(action)) throw new CliError(`action must be one of ${UPDATE_ACTIONS.join(", ")}`);
  const caller = callerOfRequest(req);
  const { build, done } = agentFileBuild(plan, {
    as, divisions: body.divisions, acceptCode: flag(body.acceptCode, "acceptCode"), action, acceptNewTools: flag(body.acceptNewTools, "acceptNewTools"),
    acceptCodeChange: flag(body.acceptCodeChange, "acceptCodeChange"), allowDowngrade: flag(body.allowDowngrade, "allowDowngrade"), caller,
  });
  const { applied, etag } = await applyConfig(build, { expectedEtag: ifMatch!, caller });
  return Response.json({ name: done.name, kind: plan.kind, applied, etag, backed_up: done.backup !== undefined, skill_backup: done.bundleBackup }, { status: CREATED });
}

async function download(encoded: string, deps: MarketDeps): Promise<Response> {
  let name: string;
  try {
    name = decodeURIComponent(encoded);
  } catch {
    throw new CliError("invalid agent name encoding");
  }
  const { filename, text, note } = await exportAgentFile(await loadConfig(), name, deps);
  // octet-stream and nosniff keep browsers from renaming it to .json or showing it.
  return new Response(text, {
    headers: {
      "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${filename}"`,
      "x-content-type-options": "nosniff", "cache-control": "no-store", ...(note ? { [NOTE_HEADER]: encodeURIComponent(note) } : {}),
    },
  });
}

/** The module; `deps` (fetch, clock) are injectable so tests run with a fake market. */
export function makeAgentFileModule(deps: MarketDeps = {}): ApiModule {
  return {
    matches: (p) => isInstall(p) || EXPORT.test(trim(p)),
    isWrite: (method, p) => method === "POST" && isInstall(p),
    read(_db, url, req, session) {
      const m = EXPORT.exec(trim(url.pathname));
      if (!m) return undefined;
      const denied = (req && callerOfRequest(req)?.agent ? Response.json({ error: AGENT_FILE_REFUSED }, { status: FORBIDDEN }) : undefined) ?? checkRead(req, session);
      if (denied) return denied;
      return download(m[1]!, deps).catch((err: unknown) => failure(err, "export agent"));
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isInstall(pathname) && req.method === "POST", maxBytes: BODY_MAX });
      if (!checked.ok) return checked.res;
      try {
        const body = checked.body;
        if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CliError("body must be a JSON object");
        return await install(body as Record<string, unknown>, req.headers.get("if-match"), req, deps);
      } catch (err) {
        return failure(err, "install agent file");
      }
    },
  };
}

export const agentFileModule: ApiModule = makeAgentFileModule();
