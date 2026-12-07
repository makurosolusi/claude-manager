import { isAbsolute } from "node:path";
import type { Database } from "bun:sqlite";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { applyConfig, configEtag, StaleConfigError } from "../config/config.apply.ts";
import { DEFAULT_DIVISION_ID, divisionAgentName, ROSTER_MAX, ROSTER_WARN, rosterWarning } from "../config/config.divisions.ts";
import { type Config, configPath, loadConfig } from "../config/config.store.ts";
import { addDivision, assignAgents, clearProjectDefault, defaultRoster, removeDivision, setProjectDefault, unassignAgents, updateDivision } from "../divisions/divisions.service.ts";
import { DIVISION_TEMPLATES } from "../divisions/divisions.templates.ts";
import { readText } from "../install/install.target.ts";
import { BUILTIN_AGENT_INFO } from "../roles/roles.builtins.ts";
import { allRoles, BUILTIN_AGENTS } from "../roles/roles.registry.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import type { DivisionCreateBody, DivisionsResponse, DivisionView, PoolAgent } from "./divisions.types.ts";
import { maskPaths, pathOfId, privatePath } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// GET|POST /api/divisions, PATCH|DELETE /api/divisions/:id, POST /api/divisions/:id/roster {assign, unassign},
// POST /api/divisions/:id/projects {add?, remove?, force?} (project folders that default to this division; each also gets
// `agent` in its .claude/settings.local.json, `force` replaces one the owner set there).

const BASE = "/api/divisions";
const ITEM = /^\/api\/divisions\/([^/]+)(\/(?:roster|projects))?$/;
const STATUS = { created: 201, badRequest: 400, notFound: 404, stale: 412, noEtag: 428, internal: 500 } as const;
const EDITABLE = ["name", "purpose", "manager", "rules", "scope", "icon", "color"] as const;
const trim = (p: string) => p.replace(/\/+$/, "");
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const fail = (status: number, error: string) => Response.json({ error: maskPaths(error) }, { status });

/** True for the paths of this module (any method). */
export const isDivisionsPath = (p: string): boolean => trim(p) === BASE || ITEM.test(trim(p));

/** True when method + path is POST /api/divisions, PATCH|DELETE /api/divisions/:id or POST /api/divisions/:id/roster|projects. */
export function isDivisionsWriteRoute(method: string, pathname: string): boolean {
  if (trim(pathname) === BASE) return method === "POST";
  const m = ITEM.exec(trim(pathname));
  return !!m && (m[2] ? method === "POST" : method === "PATCH" || method === "DELETE");
}

function errorResponse(err: unknown, what: string): Response {
  if (err instanceof StaleConfigError) return fail(STATUS.stale, err.message);
  if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message);
  return fail(STATUS.internal, `${what}: ${err instanceof Error ? err.message : String(err)}`);
}

function poolOf(config: Config): PoolAgent[] {
  const roles = allRoles(config).map((r): PoolAgent => ({
    name: r.name, kind: r.source === "custom" ? "custom" : "preset", disabled: r.disabled, description: r.description,
    tier: r.tier, model: r.model ?? null,
  }));
  const builtins = BUILTIN_AGENTS.map((name): PoolAgent => ({ name, kind: "builtin", disabled: false, description: BUILTIN_AGENT_INFO[name]!.description, tier: null, model: null }));
  return [...roles, ...builtins];
}

function viewOf(config: Config): DivisionView[] {
  const defaults = config.divisions?.projectDefaults ?? {};
  // Privacy mode shows `~/...` or a `[path …]` name, never the real folder; a write maps it back with pathOfId.
  const projectsOf = (id: string) => Object.entries(defaults).filter(([, v]) => v === id).map(([p]) => privatePath(p));
  const implicit: DivisionView = {
    id: DEFAULT_DIVISION_ID, name: "Default", purpose: "The team of the plain manager. Add or remove agents like any division.",
    manager: "manager", agent: divisionAgentName(DEFAULT_DIVISION_ID), implicit: true, roster: defaultRoster(config),
    rules: "", scope: "", labels: {}, template: null, icon: null, color: null, pack: null, scope_missing: false, warning: null,
    projects: projectsOf(DEFAULT_DIVISION_ID),
  };
  const explicit = (config.divisions?.list ?? []).map((d): DivisionView => ({
    id: d.id, name: d.name, purpose: d.purpose, manager: d.manager, agent: divisionAgentName(d.id), implicit: false, roster: d.roster,
    rules: d.rules ?? "", scope: d.scope ?? "", labels: d.labels ?? {}, template: d.template ?? null, icon: d.icon ?? null, color: d.color ?? null, pack: d.pack ? { ref: d.pack.ref, version: d.pack.version, warnings: d.pack.warnings ?? [] } : null,
    scope_missing: !d.scope && d.roster.some((n) => d.labels?.[n] === "red"), warning: rosterWarning(d) ?? null, projects: projectsOf(d.id),
  }));
  return [implicit, ...explicit];
}

async function snapshot(extra: Pick<DivisionsResponse, "missing" | "warning"> = {}): Promise<DivisionsResponse> {
  // One read of the text: the etag is of the bytes the next write is checked against.
  const text = await readText(configPath());
  const config = await loadConfig();
  const pool = poolOf(config);
  const known = new Set(pool.map((p) => p.name));
  return {
    items: viewOf(config), pool, limits: { warn: ROSTER_WARN, max: ROSTER_MAX }, etag: configEtag(text), ...extra,
    templates: DIVISION_TEMPLATES.map((t) => ({
      id: t.id, name: t.name, purpose: t.purpose, roster: t.roster.filter((n) => known.has(n)),
      slots: [...t.roster, ...(t.slots ?? [])].filter((n) => !known.has(n)), labels: t.labels ?? {},
    })),
  };
}

const names = (v: unknown, field: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((n) => typeof n !== "string")) throw new CliError(`${field} must be an array of agent names`);
  return v as string[];
};

/** The config change a request asks for, plus the `missing`/`warning` it reports. */
function change(method: string, id: string | undefined, sub: string | undefined, body: unknown) {
  const out: Pick<DivisionsResponse, "missing" | "warning"> = {};
  const build = (config: Config): Config => {
    if (method === "DELETE") return removeDivision(config, id!);
    if (!isObject(body)) throw new CliError("body must be a JSON object");
    if (sub === "/projects") {
      const folder = (k: "add" | "remove") => {
        const raw = body[k];
        const v = typeof raw === "string" ? pathOfId(raw) : raw;
        if (v !== undefined && (typeof v !== "string" || !isAbsolute(v))) throw new CliError(`${k} must be an absolute project folder`);
        return v as string | undefined;
      };
      const add = folder("add"), remove = folder("remove");
      if (!add && !remove) throw new CliError("give add or remove: a project folder");
      const next = remove ? clearProjectDefault(config, id!, remove) : config;
      return add ? setProjectDefault(next, id!, add) : next;
    }
    if (sub) {
      const assign = names(body.assign, "assign"), unassign = names(body.unassign, "unassign");
      let next = unassign.length ? unassignAgents(config, id!, unassign) : config;
      if (assign.length) {
        const r = assignAgents(next, id!, assign);
        next = r.config;
        out.warning = r.warning;
      }
      return next;
    }
    if (method === "POST") {
      const r = addDivision(config, body as unknown as DivisionCreateBody);
      out.missing = r.missing;
      out.warning = r.warning;
      return r.config;
    }
    const patch = Object.fromEntries(EDITABLE.filter((k) => k in body).map((k) => [k, body[k]]));
    for (const [k, v] of Object.entries(patch)) if (typeof v !== "string") throw new CliError(`${k} must be a string`);
    return updateDivision(config, id!, patch);
  };
  return { build, out };
}

export const divisionsModule: ApiModule = {
  matches: isDivisionsPath,
  isWrite: isDivisionsWriteRoute,
  async read(_db: Database, url: URL) {
    if (trim(url.pathname) !== BASE) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
    try {
      return Response.json(await snapshot());
    } catch (err) {
      return errorResponse(err, "GET divisions");
    }
  },
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isDivisionsWriteRoute(req.method, pathname) });
    if (!checked.ok) return checked.res;
    const ifMatch = req.headers.get("if-match");
    if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
    const m = ITEM.exec(trim(pathname));
    let id: string | undefined;
    try {
      id = m ? decodeURIComponent(m[1]!) : undefined;
    } catch {
      return fail(STATUS.badRequest, "invalid division id encoding");
    }
    try {
      const { build, out } = change(req.method, id, m?.[2], checked.body);
      const forceAgentSetting = m?.[2] === "/projects" && isObject(checked.body) && checked.body.force === true;
      await applyConfig(build, { expectedEtag: ifMatch, skipUnchanged: true, caller: callerOfRequest(req), forceAgentSetting });
      return Response.json(await snapshot(out), { status: req.method === "POST" && !m?.[2] ? STATUS.created : 200 });
    } catch (err) {
      return errorResponse(err, `${req.method} division${id ? ` "${id}"` : ""}`);
    }
  },
};
