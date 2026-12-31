import type { Database } from "bun:sqlite";
import { displayPath } from "../claude/path.display.ts";
import { knownProjects } from "../claude/claude.projects.ts";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { loadConfig } from "../config/config.store.ts";
import { loadManifest, skippedPresets } from "../install/install.manifest.ts";
import { applyPolicy, currentEtag } from "../policy/policy.apply.ts";
import { canApplyHook } from "../policy/policy.hook.ts";
import { BUILTINS, builtinDef, MODE_TEXT } from "../policy/preset.builtin.ts";
import { type FactDeps, modeOverrides, presetFacts, type PresetFacts } from "../policy/preset.facts.ts";
import { activePreset, createPreset, deletePreset, editPreset, findPreset, type PresetInput, undoPresets, usePreset } from "../policy/preset.service.ts";
import { clearTold, keepTold } from "../policy/preset.settings.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import type { PresetDef } from "../policy/policy.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { privatePath } from "./privacy.state.ts";
import type { PresetsResponse, PresetView } from "./presets.types.ts";
import { checkWrite } from "./write.guard.ts";

// GET|POST /api/policy/presets, GET|PATCH|DELETE /api/policy/presets/:preset, PUT …/:preset/use, POST …/undo.
// POST …/seen: the owner closed the notice about the mode claude-manager set (`told`); an agent is refused. Needs no If-Match: it changes no setting.

const BASE = "/api/policy/presets";
const SEEN = "/api/policy/presets/seen";
const UNDO = "/api/policy/presets/undo";
const ITEM = /^\/api\/policy\/presets\/([^/]+)$/;
const USE = /^\/api\/policy\/presets\/([^/]+)\/use$/;
const PROJECTS_MAX = 50;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isPresetWrite(method: string, pathname: string): boolean {
  const path = trim(pathname);
  if (method === "POST") return path === BASE || path === UNDO || path === SEEN;
  if (method === "PUT") return USE.test(path);
  return (method === "PATCH" || method === "DELETE") && path !== UNDO && ITEM.test(path);
}

/** Project files that decide the mode, one row per file. */
function projectRows(db: Database, deps: FactDeps): PresetsResponse["projects"] {
  const seen = new Set<string>();
  return knownProjects(db).flatMap(({ cwd, name }) => modeOverrides(cwd, deps.managed).flatMap((o) => {
    if (seen.has(o.path)) return [];
    seen.add(o.path);
    return [{ name, path: privatePath(displayPath(o.path)), effect: o.effect }];
  })).slice(0, PROJECTS_MAX);
}

/** Full GET body from fresh config, manifest and settings files. */
async function presetsResponse(db: Database, deps: FactDeps, facts?: PresetFacts): Promise<PresetsResponse> {
  const [config, manifest, f] = await Promise.all([loadConfig(), loadManifest(), facts ?? presetFacts(deps)]);
  const p = config.policy?.enabled ? config.policy : undefined;
  const { userMode, blocked } = f.env;
  const view = (id: string, name: string, def: PresetDef, over: Pick<PresetView, "ready" | "bestFor" | "notes">): PresetView =>
    ({ id, name, ...def, ...over, itself: MODE_TEXT[def.mode].itself, asks: MODE_TEXT[def.mode].asks, never: MODE_TEXT[def.mode].never, disabled: blocked[def.mode] ?? null });
  const oneProject = config.policy?.scope === "project";
  const why = !canApplyHook() ? "Needs the installed binary: run claude-manager dashboard." : oneProject ? "claude-manager is installed in one project only, and presets set your user settings. Run claude-manager install." : !config.policy ? "claude-manager is not set up yet. Run claude-manager install." : null;
  const builtinNote = !userMode && !f.autoBuiltin && !f.managedMode ? "With no mode set, your Claude Code version starts in Auto only on some plans. Pick Auto to set it." : null;
  const active = activePreset(config, userMode, f.autoBuiltin);
  const set = p?.presets?.active;
  return {
    presets: [
      ...BUILTINS.map((b) => view(b.id, b.name, builtinDef(b), { ready: true, bestFor: b.bestFor })),
      ...(p?.presets?.custom ?? []).map(({ id, name, notes, ...def }) => view(id, name, def, { ready: false, bestFor: "Your own preset.", ...(notes ? { notes } : {}) })),
    ],
    active, ...(set?.told && set.id === active ? { told: set.told } : {}),
    current: { mode: userMode ?? null, label: userMode ? MODE_TEXT[userMode].label : "Claude Code's default", overrides: p?.overrides ?? {} },
    notes: [f.managedMode ? `Your organization set the starting mode to ${MODE_TEXT[f.managedMode].label}; it wins over the preset.` : null, f.autoNote, builtinNote].filter((n): n is string => !!n),
    blocked,
    projects: projectRows(db, deps),
    can_apply: why === null, why, can_undo: !!p?.presets?.undo,
    etag: await currentEtag(config, manifest),
  };
}

/** The config change a request asks for; a bad body is a 400. */
function changeOf(method: string, path: string, body: unknown, { env }: PresetFacts): ConfigBuild {
  if (method !== "DELETE" && !isObject(body)) throw new CliError("body must be a JSON object");
  const { confirm, use, from, ...input } = (body ?? {}) as PresetInput & { confirm?: unknown; use?: unknown; from?: unknown };
  for (const [k, v] of Object.entries({ confirm, use })) if (v !== undefined && typeof v !== "boolean") throw new CliError(`${k}: expected true or false`);
  if (from !== undefined && typeof from !== "string") throw new CliError("from: expected a preset name");
  const sure = confirm === true;
  if (path === UNDO) return (c) => undoPresets(c, env);
  if (path === BASE) return (c, m) => createPreset(c, input, env, { from: from as string | undefined, use: use === true, confirm: sure, skipped: skippedPresets(m) });
  const key = decodeURIComponent((USE.exec(path) ?? ITEM.exec(path))![1]!);
  if (method === "PUT") return (c) => usePreset(c, key, env, sure);
  if (method === "DELETE") return (c) => deletePreset(c, key, env);
  return (c, m) => editPreset(c, key, input, env, { confirm: sure, skipped: skippedPresets(m) });
}

/** The module, with the machine facts injectable for tests. */
export function makePresetsModule(deps: FactDeps = {}): ApiModule {
  const show = async (db: Database, key: string) => {
    const { id } = findPreset(await loadConfig(), key);
    const all = await presetsResponse(db, deps);
    return { ...all.presets.find((p) => p.id === id)!, active: all.active === id };
  };
  return {
    matches: (p) => trim(p) === BASE || ITEM.test(trim(p)) || USE.test(trim(p)),
    isWrite: isPresetWrite,
    async read(db, url) {
      const path = trim(url.pathname);
      try {
        if (path === BASE) return Response.json(await presetsResponse(db, deps));
        return USE.test(path) ? fail(STATUS.notFound, `unknown endpoint ${path}`) : Response.json(await show(db, decodeURIComponent(ITEM.exec(path)![1]!)));
      } catch (err) {
        return err instanceof URIError ? fail(STATUS.badRequest, "invalid preset name") : errorResponse(err, `GET ${path}`);
      }
    },
    async write(req, db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isPresetWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const path = trim(pathname);
      try {
        if (path === SEEN) {
          ownerOnly(callerOfRequest(req), "close the notice about the permission mode");
          if ((await loadConfig()).policy?.presets?.active?.told) await applyPolicy(clearTold);
          return Response.json(await presetsResponse(db, deps));
        }
        const ifMatch = req.headers.get("if-match");
        if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
        const facts = await presetFacts(deps);
        const change = changeOf(req.method, path, checked.body, facts);
        const caller = callerOfRequest(req);
        await applyPolicy(caller?.agent ? async (c, m) => keepTold(c, await change(c, m)) : change, { expectedEtag: ifMatch, caller });
        return Response.json(await presetsResponse(db, deps));
      } catch (err) {
        return err instanceof URIError ? fail(STATUS.badRequest, "invalid preset name") : errorResponse(err, `${req.method} ${path}`);
      }
    },
  };
}

export const presetsModule: ApiModule = makePresetsModule();
