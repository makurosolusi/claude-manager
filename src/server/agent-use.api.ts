import type { Database } from "bun:sqlite";
import { loadConfigSync } from "../config/config.store.ts";
import { agentUse } from "../db/agents.repository.ts";
import { allRoles } from "../roles/roles.registry.ts";
import type { AgentUseResponse } from "./agents.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { filter } from "./dashboard.params.ts";
import { errorResponse, fail, STATUS } from "./policy.api.ts";
import { isPrivacy, maskTitle, privatePath } from "./privacy.state.ts";

// GET /api/agent-use?since= : which sessions started which agent, newest first, read-only.

export const AGENT_USE_PATH = "/api/agent-use";
/** Rows per answer. */
export const MAX_AGENT_USE = 200;
const clean = (p: string) => p.replace(/\/+$/, "") || "/";

/** The newest uses since `since` (default 30 days); privacy mode keeps claude-manager's own agents and masks titles and paths. */
export function routeAgentUse(db: Database, url: URL): Response {
  try {
    const priv = isPrivacy();
    const names = priv ? allRoles(loadConfigSync()).map((r) => r.name) : null;
    const rows = agentUse(db, filter(url).since, MAX_AGENT_USE + 1, names);
    const items = rows.slice(0, MAX_AGENT_USE).map((r) => (priv ? {
      ...r, title: maskTitle(r.title), project_cwd: r.project_cwd === null ? null : privatePath(r.project_cwd),
      main_agent: r.main_agent !== null && names!.includes(r.main_agent) ? r.main_agent : null,
    } : r));
    return Response.json({ items, truncated: rows.length > MAX_AGENT_USE } satisfies AgentUseResponse);
  } catch (err) {
    return errorResponse(err, `GET ${AGENT_USE_PATH}`);
  }
}

export const agentUseModule: ApiModule = {
  matches: (p) => clean(p) === AGENT_USE_PATH,
  isWrite: () => false,
  read: (db, url) => routeAgentUse(db, url),
  write: async () => fail(STATUS.notFound, "Agent use is read-only."),
};
