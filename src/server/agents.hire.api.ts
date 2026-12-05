import type { Database } from "bun:sqlite";
import { buildAgentDetail } from "../agents/agents.catalog.ts";
import { mapUpstream, previewHire, toolRisk } from "../agents/agents.hire.ts";
import { pluginAgents } from "../agents/agents.origin.ts";
import {
  hireBuild, parseRef, requireUpstream, toolsAdded, UPSTREAM_ACTIONS, type UpstreamAction, upstreamBuild, upstreamText,
} from "../agents/agents.upstream.ts";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { applyConfig, StaleConfigError } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { agentUsage } from "../db/agents.repository.ts";
import { callerOfRequest } from "./access.guard.ts";
import { agentUsageSince, privateDetail, routeAgents } from "./agents.api.ts";
import type { AgentWriteResult } from "./agents.types.ts";
import { maskPaths } from "./privacy.state.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// POST /api/agents/hire and POST /api/agents/:name/upstream. Fire is the existing DELETE /api/agents/:name.

const STATUS = { ok: 200, created: 201, badRequest: 400, stale: 412, noEtag: 428, internal: 500 } as const;
const HIRE_PATH = "/api/agents/hire";
const UPSTREAM_PATH = /^\/api\/agents\/([^/]+)\/upstream$/;
const trim = (p: string) => p.replace(/\/+$/, "");

const fail = (status: number, error: string) => Response.json({ error: maskPaths(error) }, { status });

/** True for the paths of this module (any method). */
export const isHirePath = (pathname: string): boolean => trim(pathname) === HIRE_PATH || UPSTREAM_PATH.test(trim(pathname));

/** True when method + path is POST /api/agents/hire or POST /api/agents/:name/upstream. */
export const isHireWriteRoute = (method: string, pathname: string): boolean => method === "POST" && isHirePath(pathname);

function errorResponse(err: unknown, what: string): Response {
  if (err instanceof StaleConfigError) return fail(STATUS.stale, err.message);
  if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message);
  return fail(STATUS.internal, `${what}: ${err instanceof Error ? err.message : String(err)}`);
}

const str = (v: unknown, field: string): string | undefined => {
  if (v !== undefined && typeof v !== "string") throw new CliError(`${field} must be a string`);
  return v;
};

async function hire(body: Record<string, unknown>, ifMatch: string | null, caller: ReturnType<typeof callerOfRequest>, db: Database): Promise<Response> {
  const ref = parseRef(body.ref);
  const asName = str(body.name, "name");
  if (body.dryRun === true) {
    return Response.json({ preview: previewHire(await loadConfig(), ref, await requireUpstream(ref, await pluginAgents([])), asName) });
  }
  if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
  const { build, done } = hireBuild(ref, asName, () => pluginAgents([]), body.divisions);
  const { applied, config, etag } = await applyConfig(build, { expectedEtag: ifMatch, caller });
  const name = done.name;
  const detail = await buildAgentDetail(config, name, agentUsage(db, agentUsageSince()), { cwd: process.cwd() });
  if (!detail) throw new Error(`agent "${name}" missing after hire`);
  const { dropped, droppedTools } = done.mapped!;
  const result: AgentWriteResult & { dropped: string[]; dropped_tools: string[] } = {
    agent: { ...privateDetail(detail), etag }, applied, etag, dropped, dropped_tools: droppedTools,
  };
  return Response.json(result, { status: STATUS.created });
}

async function upstream(name: string, body: Record<string, unknown>, ifMatch: string | null, caller: ReturnType<typeof callerOfRequest>, db: Database): Promise<Response> {
  const action = body.action as UpstreamAction;
  if (!UPSTREAM_ACTIONS.includes(action)) throw new CliError(`action must be one of ${UPSTREAM_ACTIONS.join(", ")}`);
  if (body.dryRun === true) {
    if (action !== "take") throw new CliError("dryRun only applies to action take");
    const config = await loadConfig();
    const mapped = mapUpstream(await upstreamText(config, name, await pluginAgents([])));
    return Response.json({
      preview: { tools: mapped.tools?.map(toolRisk) ?? null, dropped: mapped.dropped, droppedTools: mapped.droppedTools, tools_added: toolsAdded(config, name, mapped) },
    });
  }
  if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
  const { applied, config, etag } = await applyConfig(upstreamBuild(name, action, () => pluginAgents([])), { expectedEtag: ifMatch, caller });
  const detail = await buildAgentDetail(config, name, agentUsage(db, agentUsageSince()), { cwd: process.cwd() });
  if (!detail) throw new Error(`agent "${name}" missing after ${action}`);
  const result: AgentWriteResult = { agent: { ...privateDetail(detail), etag }, applied, etag };
  return Response.json(result);
}

/** Handles the hire and upstream POSTs (Host check already done): guard, then If-Match + transform + write under the config lock. */
export async function routeHireWrite(req: Request, db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isHireWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const body = checked.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail(STATUS.badRequest, "body must be a JSON object");
  const m = UPSTREAM_PATH.exec(trim(pathname));
  let name: string | undefined;
  try {
    name = m ? decodeURIComponent(m[1]!) : undefined;
  } catch {
    return fail(STATUS.badRequest, "invalid agent name encoding");
  }
  const ifMatch = req.headers.get("if-match");
  const caller = callerOfRequest(req);
  try {
    return name === undefined ? await hire(body as Record<string, unknown>, ifMatch, caller, db) : await upstream(name, body as Record<string, unknown>, ifMatch, caller, db);
  } catch (err) {
    return errorResponse(err, name === undefined ? "hire agent" : `upstream of "${name}"`);
  }
}

/**
 * The API module entry for api.routes.ts; register it before the agents module, whose /api/agents/:name would match first.
 * A GET of /api/agents/hire is still the agent named "hire", so reads go to the agents reader.
 */
export const hireModule = { matches: isHirePath, isWrite: isHireWriteRoute, read: (db: Database, url: URL) => routeAgents(db, url.pathname), write: routeHireWrite };
