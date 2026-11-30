import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { gitRoot } from "../commands/policy.command.apply.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { loadManifest, type Manifest, skippedPresets } from "../install/install.manifest.ts";
import { applyPolicy, previewPolicy } from "../policy/policy.apply.ts";
import { assertCells, isPresetName, PRESET_NAMES } from "../policy/policy.presets.ts";
import { assertExtraPaths } from "../policy/policy.extrapaths.ts";
import { applyPreset, disablePolicy, setCell, setExtraPaths, setHandbackGuard, setMainUsesAgentRow, setOverrides, setWorkersAskManager } from "../policy/policy.service.ts";
import { errorResponse, fail, managedBlocks, policyResponse, privateChanges, privateRows, STATUS, trim } from "./policy.api.ts";
import { privatePath } from "./privacy.state.ts";
import { SLEEP_PATH, sleepWrite } from "./policy.sleep.api.ts";
import type { PolicyInput, PolicyPreview, PolicyWriteResult } from "./policy.types.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

const ROW_PATH = /^\/api\/policy\/rows\/([^/]+)$/;
const INPUT_KEYS = new Set(["preset", "scope", "overrides", "defaultMode", "testCommands", "workersAskManager", "mainUsesAgentRow", "handbackGuard"]);

/** True for POST /api/policy/preview, PUT|DELETE /api/policy, PUT|DELETE /api/policy/sleep, PATCH /api/policy/rows/:row (§4.2 `isPolicyWriteRoute`). */
export function isPolicyWriteRoute(method: string, pathname: string): boolean {
  const path = trim(pathname);
  if (path === "/api/policy") return method === "PUT" || method === "DELETE";
  if (path === SLEEP_PATH) return method === "PUT" || method === "DELETE";
  if (path === "/api/policy/preview") return method === "POST";
  return method === "PATCH" && ROW_PATH.test(path);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Validates a PolicyInput body (400s) and returns the config transform; `extra` names keys allowed on top (PUT's `confirm`). */
function inputBuild(body: unknown, extra: string[] = []): ConfigBuild {
  if (!isObject(body)) throw new CliError("body must be a JSON object");
  const unknown = Object.keys(body).find((k) => !INPUT_KEYS.has(k) && !extra.includes(k));
  if (unknown) throw new CliError(`unknown field "${unknown}"`);
  const input = body as unknown as PolicyInput;
  if (!isPresetName(input.preset)) throw new CliError(`unknown preset "${String(input.preset)}". Use ${PRESET_NAMES.join(", ")}`);
  if (input.scope !== "user" && input.scope !== "project") throw new CliError(`invalid scope "${String(input.scope)}": use "user" or "project"`);
  const workers = input.workersAskManager;
  if (workers !== undefined && typeof workers !== "boolean") throw new CliError("workersAskManager: expected true or false");
  const mainRow = input.mainUsesAgentRow;
  if (mainRow !== undefined && typeof mainRow !== "boolean") throw new CliError("mainUsesAgentRow: expected true or false");
  const handback = input.handbackGuard;
  if (handback !== undefined && typeof handback !== "boolean") throw new CliError("handbackGuard: expected true or false");
  const projectDir = input.scope === "project" ? gitRoot() : undefined;
  return (config: Config, manifest: Manifest) => {
    const next = applyPreset(config, input.preset, input.scope, { projectDir, defaultMode: input.defaultMode, testCommands: input.testCommands });
    const withWorkers = workers === undefined ? next : setWorkersAskManager(next, workers);
    const withMain = mainRow === undefined ? withWorkers : setMainUsesAgentRow(withWorkers, mainRow);
    const withFlags = handback === undefined ? withMain : setHandbackGuard(withMain, handback);
    return input.overrides === undefined ? withFlags : setOverrides(withFlags, input.overrides, skippedPresets(manifest), config.policy?.overrides);
  };
}

/** What the last `extraPaths` PATCH replaced, and the etag it returned (a later write changes the etag, so it can't be used then). */
interface Replaced { row: string; globs: string[] | null; etag: string }
// ponytail: one entry in this process's memory; after a dashboard restart "previous" answers 409. Persist it if that matters.
let replaced: Replaced | null = null;

/** Extra effect of a row PATCH: `before` is the row's stored globs, set when the build ran. */
interface RowWrite { row: string; before?: string[] | null }

/** PATCH body → one `setCell` per capability, in order, then `extraPaths` (globs, null = default, or "previous"); bad cells are 400 before the row lookup. */
function rowBuild(row: string, body: unknown, ifMatch: string, seen: RowWrite): ConfigBuild {
  if (!isObject(body) || !Object.keys(body).length) throw new CliError("body must be a JSON object of capability → decision");
  const { extraPaths, ...cells } = body;
  assertCells(cells, row);
  const previous = extraPaths === "previous" && replaced?.row === row && replaced.etag === ifMatch ? replaced : null;
  if (extraPaths === "previous") {
    if (!previous) throw new CliError(`${row}.extraPaths: nothing to put back; the policy changed since, or the dashboard restarted`, 1, "conflict");
  } else if (extraPaths !== undefined && extraPaths !== null) assertExtraPaths(extraPaths, row);
  return (config: Config, manifest: Manifest) => {
    const skipped = skippedPresets(manifest);
    const next = Object.entries(cells).reduce((c, [cap, d]) => setCell(c, row, cap, d as string, skipped), config);
    if (!Object.hasOwn(body, "extraPaths")) return next;
    seen.before = Object.hasOwn(config.policy?.extraPaths ?? {}, row) ? config.policy!.extraPaths![row]! : null;
    return setExtraPaths(next, row, previous ? previous.globs : extraPaths, skipped);
  };
}

/** 409 when managed settings would make an enabled policy ineffective (§5). */
async function assertNotBlocked(): Promise<void> {
  const [reason] = await managedBlocks();
  if (reason) throw new CliError(reason, 1, "conflict");
}

async function preview(body: unknown): Promise<Response> {
  const build = inputBuild(body);
  await assertNotBlocked();
  const plan = await previewPolicy(await build(await loadConfig(), await loadManifest()));
  const result: PolicyPreview = { changes: privateChanges(plan.changes), settings_path: privatePath(plan.settingsPath ?? ""), rows: privateRows(plan.rows), etag: plan.etag };
  return Response.json(result);
}

function writeBuild(method: string, path: string, body: unknown, ifMatch: string, seen: RowWrite): ConfigBuild {
  if (method === "DELETE") return disablePolicy;
  if (method === "PUT") {
    if (!isObject(body) || body.confirm !== true) throw new CliError("PUT /api/policy needs \"confirm\": true");
    return inputBuild(body, ["confirm"]);
  }
  seen.row = decodeURIComponent(ROW_PATH.exec(path)![1]!);
  return rowBuild(seen.row, body, ifMatch, seen);
}

/** Policy writes (Host check already done): write guard, If-Match, validate, then `applyPolicy` under the config lock. */
export async function routePolicyWrite(req: Request, db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isPolicyWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const path = trim(pathname);
  const what = `${req.method} ${path}`;
  try {
    if (path === "/api/policy/preview") return await preview(checked.body);
    const ifMatch = req.headers.get("if-match");
    if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
    if (path === SLEEP_PATH) {
      const { plan, etag } = await sleepWrite(req.method, checked.body, ifMatch);
      return Response.json({ policy: await policyResponse(db), changes: privateChanges(plan.changes), etag } satisfies PolicyWriteResult);
    }
    const seen: RowWrite = { row: "" };
    const build = writeBuild(req.method, path, checked.body, ifMatch, seen);
    if (req.method !== "DELETE") await assertNotBlocked();
    const { plan, etag } = await applyPolicy(build, { expectedEtag: ifMatch });
    // Same etag = nothing was replaced (Off again from another tab): Undo still has the earlier value to put back.
    if (seen.before !== undefined && etag !== ifMatch) replaced = { row: seen.row, globs: seen.before, etag };
    const result: PolicyWriteResult = { policy: await policyResponse(db), changes: privateChanges(plan.changes), etag };
    return Response.json(result);
  } catch (err) {
    if (err instanceof URIError) return fail(STATUS.badRequest, `${what}: invalid row encoding`);
    return errorResponse(err, what);
  }
}
