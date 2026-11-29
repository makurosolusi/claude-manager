import type { Database } from "bun:sqlite";
import { localSettingsPath, userSettingsPath, writablePath } from "../claude/claude.paths.ts";
import { projectParam } from "../claude/claude.projects.ts";
import { listCommands, listSkills } from "../claude/md.catalog.ts";
import { createMd } from "../claude/md.write.ts";
import { projectServerNames, readMcp } from "../claude/mcp.read.ts";
import { assertWritableKey, ownedKeys } from "../claude/settings.keys.ts";
import { managedKeysOf, type ReadOpts, readSources } from "../claude/settings.read.ts";
import { MAX_SETTINGS_BYTES, patchSettingsFile } from "../claude/settings.write.ts";
import { etagOf, readTextCapped } from "../claude/text.file.ts";
import { loadManifest } from "../install/install.manifest.ts";
import type { ApiModule } from "./api.routes.ts";
import type { ClaudeProject, McpView, WritableScope } from "./claude.types.ts";
import { HttpError, bad } from "./filter.params.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// Skills, commands and MCP for the Claude settings page (PLAN/17 §4). Reads work read-only; the two writes go through
// checkWrite, If-Match and patchSettingsFile.

const BASE = "/api/claude";
const SKILLS = `${BASE}/skills`;
const OVERRIDE = `${SKILLS}/override`;
const NEW_MD = `${SKILLS}/new`;
const COMMANDS = `${BASE}/commands`;
const MCP = `${BASE}/mcp`;
const MCP_TOGGLE = `${MCP}/project-server`;
const NAME_RE = /^[\w.:-]{1,100}$/;
const OVERRIDE_VALUES = ["on", "off"];
const SCOPES: readonly string[] = ["user", "project", "local"];
type Obj = Record<string, unknown>;

/** The file a skill override or MCP toggle lands in: local settings with a project chosen, else user. */
const defaultPath = (p: ClaudeProject | null) => (p ? localSettingsPath(p.root) : userSettingsPath());
const etagFor = async (path: string) => etagOf(await readTextCapped(path, MAX_SETTINGS_BYTES));
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);

function scopePath(scope: WritableScope, project: ClaudeProject | null): string {
  const path = writablePath(scope, project?.root ?? null);
  if (!path) throw bad(`scope "${scope}" needs ?project=`);
  return path;
}

/** The PLAN/17 §6 step 3 refusal, as PATCH /settings applies it: 409 when managed settings or claude-manager own any of `keys`. */
async function assertUnlocked(scope: WritableScope, path: string, keys: string[], project: ClaudeProject | null, opts: ReadOpts): Promise<void> {
  const [sources, manifest] = await Promise.all([readSources(project?.cwd ?? null, opts), loadManifest()]);
  const managed = managedKeysOf(sources);
  const owned = ownedKeys(manifest, path);
  for (const key of keys) assertWritableKey(scope, key, managed, owned);
}

async function readSkills(project: ClaudeProject | null): Promise<Response> {
  const rows = await listSkills(project);
  return Response.json(rows, { headers: { etag: await etagFor(defaultPath(project)) } });
}

async function readMcpView(project: ClaudeProject | null, opts: ReadOpts = {}): Promise<Response> {
  const view: McpView = { ...(await readMcp(project, opts)), etag: await etagFor(defaultPath(project)) };
  return Response.json(view);
}

async function putOverride(body: unknown, project: ClaudeProject | null, ifMatch: string, opts: ReadOpts): Promise<Response> {
  const b = isObj(body) ? body : {};
  const { scope, name, value } = b;
  if (typeof scope !== "string" || !SCOPES.includes(scope)) throw bad("scope: expected user, project or local");
  if (typeof name !== "string" || !NAME_RE.test(name)) throw bad("name: expected a skill name");
  if (value !== null && !(typeof value === "string" && OVERRIDE_VALUES.includes(value))) throw bad('value: expected "on", "off" or null');
  const path = scopePath(scope as WritableScope, project);
  await assertUnlocked(scope as WritableScope, path, [`skillOverrides.${name}`], project, opts);
  if (!(await listSkills(project)).some((s) => s.name === name && s.scope !== "plugin")) {
    throw new HttpError(STATUS.notFound, `no user or project skill named ${name} (plugin skills are managed by the plugin)`);
  }
  const res = await patchSettingsFile(path, ifMatch, (obj) => {
    const over: Obj = isObj(obj.skillOverrides) ? { ...obj.skillOverrides } : {};
    if (value === null) delete over[name];
    else over[name] = value;
    if (Object.keys(over).length) obj.skillOverrides = over;
    else delete obj.skillOverrides;
  }, { scope: scope as WritableScope });
  return Response.json(await listSkills(project), { headers: { etag: res.etag } });
}

async function putProjectServer(body: unknown, project: ClaudeProject | null, ifMatch: string, opts: ReadOpts): Promise<Response> {
  const { name, enabled } = isObj(body) ? body : ({} as Obj);
  if (!project) throw bad("?project= is required to toggle a .mcp.json server");
  if (typeof name !== "string" || !NAME_RE.test(name)) throw bad("name: expected a server name");
  if (typeof enabled !== "boolean") throw bad("enabled: expected a boolean");
  if (!(await projectServerNames(project)).includes(name)) throw new HttpError(STATUS.notFound, `${name} is not in this project's .mcp.json`);
  const path = localSettingsPath(project.root);
  await assertUnlocked("local", path, ["enabledMcpjsonServers", "disabledMcpjsonServers"], project, opts);
  await patchSettingsFile(path, ifMatch, (obj) => {
    const on = list(obj.enabledMcpjsonServers).filter((n) => n !== name);
    const off = list(obj.disabledMcpjsonServers).filter((n) => n !== name);
    (enabled ? on : off).push(name);
    obj.enabledMcpjsonServers = on;
    obj.disabledMcpjsonServers = off;
  }, { scope: "local" });
  return readMcpView(project, opts);
}

const WRITES: Record<string, (b: unknown, p: ClaudeProject | null, m: string, o: ReadOpts) => Promise<Response>> = { [OVERRIDE]: putOverride, [MCP_TOGGLE]: putProjectServer };

/** The module for skills, commands and MCP, with the managed-settings paths injectable for tests. */
export function makeClaudeExtModule(opts: ReadOpts = {}): ApiModule {
  const isWrite = (m: string, p: string) => (m === "PUT" && trim(p) in WRITES) || (m === "POST" && trim(p) === NEW_MD);
  return {
    matches: (p) => [SKILLS, OVERRIDE, NEW_MD, COMMANDS, MCP, MCP_TOGGLE].includes(trim(p)),
    isWrite,
    read(db: Database, url: URL) {
      const path = trim(url.pathname);
      const view = { [SKILLS]: readSkills, [COMMANDS]: async (p: ClaudeProject | null) => Response.json(await listCommands(p)), [MCP]: (p: ClaudeProject | null) => readMcpView(p, opts) }[path];
      if (!view) return undefined;
      return (async () => view(projectParam(db, url)))().catch((err) => errorResponse(err, `GET ${path}`));
    },
    async write(req, db, pathname, session, port) {
      const path = trim(pathname);
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, path) });
      if (!checked.ok) return checked.res;
      if (path === NEW_MD) {
        // A new file has no etag to match; createMd refuses an existing name (409) under the config lock.
        return createMd(projectParam(db, new URL(req.url)), isObj(checked.body) ? checked.body : {})
          .then((r) => Response.json(r), (err) => errorResponse(err, `POST ${path}`));
      }
      const ifMatch = req.headers.get("if-match");
      if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
      try {
        return await WRITES[path]!(checked.body, projectParam(db, new URL(req.url)), ifMatch, opts);
      } catch (err) {
        return errorResponse(err, `PUT ${path}`);
      }
    },
  };
}

export const claudeExtModule: ApiModule = makeClaudeExtModule();
