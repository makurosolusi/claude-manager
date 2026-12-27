import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { writablePath } from "../claude/claude.paths.ts";
import { applyEnv, parseEnvPatch } from "../claude/env.write.ts";
import { knownProjects, projectParam } from "../claude/claude.projects.ts";
import { listHooks, ownedGroups, removeHook } from "../claude/hooks.read.ts";
import { isCentralFolder } from "../jobs/job.central.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import type { Caller } from "../control/control.caller.ts";
import { callerOfRequest } from "./access.guard.ts";
import { AGENT_SAFE_KEYS, assertWritableKey, ownedKeys, settingPath, validateKeyValue } from "../claude/settings.keys.ts";
import { deleteAt, setAt } from "../claude/settings.path.ts";
import { managedKeysOf, type ReadOpts, readSettingsView, readSources, writableEtags } from "../claude/settings.read.ts";
import { patchSettingsFile } from "../claude/settings.write.ts";
import { loadManifest } from "../install/install.manifest.ts";
import type { ApiModule } from "./api.routes.ts";
import type { ClaudeProject, HookRow, SettingsView, WritableScope } from "./claude.types.ts";
import { isPrivacy, maskDeep, pathOfId } from "./privacy.state.ts";
import { HttpError } from "./filter.params.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { checkWrite, MAX_BODY_BYTES, readCapped } from "./write.guard.ts";

// /api/claude/{projects,settings,hooks} (PLAN/17 §4). Reads work read-only and with the host down; writes need the guard.

export const CLAUDE_API = "/api/claude";
const PROJECTS_PATH = `${CLAUDE_API}/projects`;
const SETTINGS_PATH = `${CLAUDE_API}/settings`;
const HOOKS_PATH = `${CLAUDE_API}/hooks`;
const ENV_PATH = `${SETTINGS_PATH}/env`;
const PATHS = [PROJECTS_PATH, SETTINGS_PATH, HOOKS_PATH];
const WRITABLE: readonly WritableScope[] = ["user", "project", "local"];
const EVENT_RE = /^\w{1,64}$/;
const HTTP_TOO_LARGE = 413;

/** GET/DELETE /hooks answer: the rows plus the etag of each writable file (the If-Match a DELETE sends). */
export interface HooksView { hooks: HookRow[]; etags: Partial<Record<WritableScope, string>> }

const bad = (message: string) => new CliError(message);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Body `scope`: managed is a 409 refusal, anything else unknown is 400; project/local need a chosen project. */
function scopePath(scope: unknown, project: ClaudeProject | null): { scope: WritableScope; path: string } {
  if (scope === "managed") throw new CliError("managed settings are read-only", 1, "conflict");
  if (!WRITABLE.includes(scope as WritableScope)) throw bad(`scope: expected one of ${WRITABLE.join(", ")}`);
  const path = writablePath(scope as WritableScope, project?.root ?? null);
  if (!path) throw bad(`scope "${scope}" needs ?project=`);
  return { scope: scope as WritableScope, path };
}

/**
 * The settings answer. A value of an editable key keeps HOME spelled out (the edit dialog prefills it and a save writes back what
 * was read), so in privacy mode its paths are masked here: the API must not carry them (what the dialog prefills is then the masked form).
 */
async function settingsView(project: ClaudeProject | null, opts: ReadOpts): Promise<SettingsView> {
  const view = await readSettingsView(project, opts);
  if (!isPrivacy()) return view;
  return { ...view, effective: view.effective.map((k) => ({ ...k, value: maskDeep(k.value), overridden: k.overridden.map((o) => ({ ...o, value: maskDeep(o.value) })) })) };
}

async function hooksView(project: ClaudeProject | null, opts: ReadOpts): Promise<HooksView> {
  const [sources, manifest] = await Promise.all([readSources(project?.cwd ?? null, opts), loadManifest()]);
  return { hooks: listHooks(sources, manifest), etags: writableEtags(sources, project?.root ?? null) };
}

async function patchSettings(body: unknown, ifMatch: string, project: ClaudeProject | null, opts: ReadOpts, caller: Caller | undefined): Promise<Response> {
  if (!isObj(body)) throw bad("body must be a JSON object");
  const { scope, path } = scopePath(body.scope, project);
  validateKeyValue(body.key, body.value);
  const key = body.key;
  if (!AGENT_SAFE_KEYS.has(key)) ownerOnly(caller, `change the Claude setting ${key} (agents may set: ${[...AGENT_SAFE_KEYS].join(", ")})`);
  if (body.value === undefined) throw bad("value: expected a value, or null to delete the key");
  const [sources, manifest] = await Promise.all([readSources(project?.cwd ?? null, opts), loadManifest()]);
  assertWritableKey(scope, key, managedKeysOf(sources), ownedKeys(manifest, path));
  await patchSettingsFile(path, ifMatch, (obj) => {
    if (body.value === null) deleteAt(obj, settingPath(key));
    else setAt(obj, settingPath(key), body.value);
  }, { scope });
  return Response.json(await settingsView(project, opts));
}

/** PATCH /settings/env: write-only, so the answer says what changed and never carries the value (the page reloads the view). */
async function patchEnv(body: unknown, ifMatch: string, project: ClaudeProject | null, opts: ReadOpts): Promise<Response> {
  if (!isObj(body)) throw bad("body must be a JSON object");
  const { scope, path } = scopePath(body.scope, project);
  const patch = parseEnvPatch(body, scope);
  const [sources, manifest] = await Promise.all([readSources(project?.cwd ?? null, opts), loadManifest()]);
  assertWritableKey(scope, `env.${patch.name}`, managedKeysOf(sources), ownedKeys(manifest, path));
  const res = await patchSettingsFile(path, ifMatch, (obj) => applyEnv(obj, patch), { scope });
  return Response.json({ scope, name: patch.name, changed: res.changed, etag: res.etag });
}

/** The write guard doesn't read a DELETE body, so it is read here with the guard's byte cap (stops reading past it). */
async function deleteBody(req: Request): Promise<unknown> {
  const bytes = await readCapped(req);
  if (!bytes) throw new HttpError(HTTP_TOO_LARGE, `body exceeds ${MAX_BODY_BYTES} bytes`);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw bad("invalid JSON body"); // the parse error says nothing more useful than this
  }
}

async function deleteHook(req: Request, ifMatch: string, project: ClaudeProject | null, opts: ReadOpts): Promise<Response> {
  const body = await deleteBody(req);
  if (!isObj(body)) throw bad("body must be a JSON object");
  if (body.confirm !== true) throw bad('DELETE /api/claude/hooks needs { "confirm": true }');
  const { scope, path } = scopePath(body.scope, project);
  const { event, group, index } = body;
  if (typeof event !== "string" || !EVENT_RE.test(event)) throw bad("event: expected a hook event name");
  if (!Number.isInteger(group) || !Number.isInteger(index) || (group as number) < 0 || (index as number) < 0) throw bad("group, index: expected whole numbers");
  const owned = ownedGroups(await loadManifest(), path);
  await patchSettingsFile(path, ifMatch, (obj) => removeHook(obj, event, group as number, index as number, owned), { scope });
  return Response.json(await hooksView(project, opts));
}

async function read(db: Database, url: URL, opts: ReadOpts): Promise<Response> {
  const path = trim(url.pathname);
  try {
    // `central` marks Central's own folder, which the schedule screens never offer as a project.
    if (path === PROJECTS_PATH) return Response.json(knownProjects(db).map((p) => (isCentralFolder(pathOfId(p.cwd)) ? { ...p, central: true } : p)));
    const project = projectParam(db, url);
    if (path === SETTINGS_PATH) return Response.json(await settingsView(project, opts));
    return Response.json(await hooksView(project, opts));
  } catch (err) {
    return errorResponse(err, `GET ${path}`);
  }
}

/** The module, with the managed-settings paths injectable for tests. */
export function makeClaudeSettingsModule(opts: ReadOpts = {}): ApiModule {
  const isWrite = (m: string, p: string) => (m === "PATCH" && [SETTINGS_PATH, ENV_PATH].includes(trim(p))) || (m === "DELETE" && trim(p) === HOOKS_PATH);
  return {
    matches: (p) => PATHS.includes(trim(p)) || trim(p) === ENV_PATH,
    isWrite,
    read: (db, url) => (PATHS.includes(trim(url.pathname)) ? read(db, url, opts) : undefined),
    async write(req, db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const ifMatch = req.headers.get("if-match");
      if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
      try {
        const project = projectParam(db, new URL(req.url));
        if (req.method === "PATCH" && trim(pathname) === ENV_PATH) return await patchEnv(checked.body, ifMatch, project, opts);
        if (req.method === "PATCH") return await patchSettings(checked.body, ifMatch, project, opts, callerOfRequest(req));
        return await deleteHook(req, ifMatch, project, opts);
      } catch (err) {
        return errorResponse(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const claudeSettingsModule: ApiModule = makeClaudeSettingsModule();
