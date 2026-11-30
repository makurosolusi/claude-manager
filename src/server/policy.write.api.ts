import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import type { ConfigBuild } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { loadManifest, type Manifest, skippedPresets } from "../install/install.manifest.ts";
import { applyPolicy, policyHome, previewPolicy } from "../policy/policy.apply.ts";
import { assertCells, isProtect, PROTECT_MODES } from "../policy/policy.presets.ts";
import { disablePolicy, setCell, setOverrides, setProtect, setTestCommands } from "../policy/policy.service.ts";
import { errorResponse, fail, managedBlocks, policyResponse, privateChanges, STATUS, trim } from "./policy.api.ts";
import { privatePath } from "./privacy.state.ts";
import { SLEEP_PATH, sleepWrite } from "./policy.sleep.api.ts";
import type { PolicyInput, PolicyPreview, PolicyWriteResult } from "./policy.types.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

const ROW_PATH = /^\/api\/policy\/rows\/([^/]+)$/;
const INPUT_KEYS = new Set(["protect", "overrides", "testCommands"]);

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
  const input = body as Partial<PolicyInput>;
  if (input.protect !== undefined && !isProtect(input.protect)) throw new CliError(`unknown protection "${String(input.protect)}". Use ${PROTECT_MODES.join(", ")}`);
  return (config: Config, manifest: Manifest) => {
    const next = setProtect(config, input.protect ?? config.policy?.protect ?? "off", policyHome(manifest) ?? undefined);
    const withTests = input.testCommands === undefined ? next : setTestCommands(next, input.testCommands);
    return input.overrides === undefined ? withTests : setOverrides(withTests, input.overrides, skippedPresets(manifest), config.policy?.overrides);
  };
}

/** PATCH body → one `setCell` per capability, in order; bad cells are 400 before the row lookup. */
function rowBuild(row: string, body: unknown): ConfigBuild {
  if (!isObject(body) || !Object.keys(body).length) throw new CliError("body must be a JSON object of capability → decision");
  assertCells(body, row);
  return (config: Config, manifest: Manifest) => Object.entries(body).reduce((c, [cap, d]) => setCell(c, row, cap, d as string, skippedPresets(manifest)), config);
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
  const result: PolicyPreview = { changes: privateChanges(plan.changes), settings_path: privatePath(plan.settingsPath ?? ""), rows: plan.rows, etag: plan.etag };
  return Response.json(result);
}

function writeBuild(method: string, path: string, body: unknown): ConfigBuild {
  if (method === "DELETE") return disablePolicy;
  if (method === "PUT") {
    if (!isObject(body) || body.confirm !== true) throw new CliError("PUT /api/policy needs \"confirm\": true");
    return inputBuild(body, ["confirm"]);
  }
  return rowBuild(decodeURIComponent(ROW_PATH.exec(path)![1]!), body);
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
    const build = writeBuild(req.method, path, checked.body);
    if (req.method !== "DELETE") await assertNotBlocked();
    const { plan, etag } = await applyPolicy(build, { expectedEtag: ifMatch });
    const result: PolicyWriteResult = { policy: await policyResponse(db), changes: privateChanges(plan.changes), etag };
    return Response.json(result);
  } catch (err) {
    if (err instanceof URIError) return fail(STATUS.badRequest, `${what}: invalid row encoding`);
    return errorResponse(err, what);
  }
}
