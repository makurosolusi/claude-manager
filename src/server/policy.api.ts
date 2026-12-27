import { isAbsolute } from "node:path";
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { parseSince } from "../commands/stats.command.ts";
import { StaleConfigError } from "../config/config.apply.ts";
import { loadConfig, logDetailOf } from "../config/config.store.ts";
import { auditPage } from "../db/policy.repository.ts";
import { POLICY_AUDIT_DAYS } from "../ingest/policy.audit.ingest.ts";
import { loadManifest, skippedPresets } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { currentEtag, type SettingsChange } from "../policy/policy.apply.ts";
import { canApplyHook } from "../policy/policy.hook.ts";
import { effectivePolicy } from "../policy/policy.effective.ts";
import { listOrders } from "../policy/policy.orders.ts";
import { blockingKeys, managedSettingsPaths } from "../policy/policy.managed.ts";
import { MAX_QUERY_CHARS } from "./dashboard.params.ts";
import { bad, HttpError, listParam } from "./filter.params.ts";
import { SLEEP_PATH, SLEEP_REPORT_PATH, sleepReport, sleepView } from "./policy.sleep.api.ts";
import { isPrivacy, maskDeep, maskPaths, pathFilter, privatePath } from "./privacy.state.ts";
import type { AuditDetail } from "../policy/audit.detail.ts";
import type { AuditResponse, AuditRow, PolicyConfig, PolicyResponse, SleepState } from "./policy.types.ts";

export const STATUS = { ok: 200, badRequest: 400, notFound: 404, conflict: 409, stale: 412, noEtag: 428, tooMany: 429, internal: 500 } as const;
const POLICY_PATH = /^\/api\/policy(?:\/.*)?$/;
const AUDIT_DEFAULT_SIZE = 50;
const AUDIT_MAX_SIZE = 100;

/** `code` names the refusal for a page that says it in its own words. */
export const fail = (status: number, error: string, code?: string) => Response.json({ error: maskPaths(error), ...(code && { code }) }, { status });
export const trim = (pathname: string) => pathname.replace(/\/+$/, "");
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** True for /api/policy and everything under it. */
export const isPolicyPath = (pathname: string) => POLICY_PATH.test(trim(pathname));

/** Maps a service error to its status; anything unexpected is a 500 that names the operation. */
export function errorResponse(err: unknown, what: string): Response {
  if (err instanceof StaleConfigError) return fail(STATUS.stale, err.message);
  if (err instanceof HttpError) return fail(err.status, err.message);
  if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message);
  return fail(STATUS.internal, `${what}: ${reason(err)}`);
}

/** Managed settings files that block hooks or rules, as reasons; an unreadable managed file is not a block. */
export async function managedBlocks(paths = managedSettingsPaths()): Promise<string[]> {
  const out: string[] = [];
  for (const path of paths.filter((p) => existsSync(p))) {
    const settings = parseSettings(await readText(path), path);
    const keys = blockingKeys(settings);
    if (keys.length) out.push(`Blocked by your organization's managed settings (${path} sets ${keys.join(", ")})`);
  }
  return out;
}

/** The stored policy, its paths shortened in privacy mode. */
function privateConfig(rest: PolicyConfig): PolicyConfig {
  if (!isPrivacy()) return rest;
  const at = <T extends { projectDir?: string }>(o: T): T => (o.projectDir ? { ...o, projectDir: privatePath(o.projectDir) } : o);
  const asleep = <T extends NonNullable<PolicyConfig["sleep"]>>({ restore: _dir, ...s }: T) => at(s as T);
  return { ...at(rest), ...(rest.sleep ? { sleep: asleep(rest.sleep) } : {}), ...(rest.lastSleep ? { lastSleep: asleep(rest.lastSleep) } : {}) };
}

/** Settings changes with their file paths shortened in privacy mode. */
export const privateChanges = (changes: SettingsChange[]): SettingsChange[] =>
  !isPrivacy() ? changes : changes.map((c) => ({ ...c, path: privatePath(c.path), value: maskDeep(c.value) }) as SettingsChange);

/** Full GET /api/policy body from fresh config and manifest. */
export async function policyResponse(db: Database): Promise<PolicyResponse> {
  const [config, manifest] = await Promise.all([loadConfig(), loadManifest()]);
  const sleep = sleepView(db, config.policy);
  return {
    protect: config.policy?.enabled ? (config.policy.protect ?? "off") : "off",
    config: config.policy ? privateConfig(config.policy) : null,
    rows: effectivePolicy(config, skippedPresets(manifest)),
    can_apply: canApplyHook(),
    sleep: sleep && { ...sleep, projectDir: privatePath(sleep.projectDir) },
    orders: listOrders().map(({ session, order }) => ({ session, caps: order.caps, at: order.at })),
    etag: await currentEtag(config, manifest),
  };
}

function size(url: URL): number {
  const raw = url.searchParams.get("size");
  if (raw === null) return AUDIT_DEFAULT_SIZE;
  if (!/^\d+$/.test(raw) || +raw < 1 || +raw > AUDIT_MAX_SIZE) throw bad(`invalid size "${raw}": use an integer from 1 to ${AUDIT_MAX_SIZE}`);
  return +raw;
}

/** A stored detail as the page may see it: parsed, its paths masked in privacy mode (a project-relative target has none). */
function auditDetailView(raw: string | null): AuditDetail | null {
  if (!raw) return null;
  let d: AuditDetail;
  try {
    d = JSON.parse(raw) as AuditDetail;
  } catch (err) {
    throw new Error(`policy audit: stored detail is not JSON (${reason(err)})`, { cause: err });
  }
  if (!isPrivacy()) return d;
  return { ...d, ...(d.project ? { project: isAbsolute(d.project) ? privatePath(d.project) : d.project } : {}),
    ...(d.target ? { target: maskPaths(d.target) } : {}), ...(d.command ? { command: maskPaths(d.command) } : {}) };
}

async function audit(db: Database, url: URL): Promise<AuditResponse> {
  const page = url.searchParams.get("page") ?? "1";
  if (!/^\d+$/.test(page) || +page < 1) throw bad(`invalid page "${page}": use an integer from 1`);
  const q = url.searchParams.get("q")?.trim() || undefined;
  if (q && q.length > MAX_QUERY_CHARS) throw bad(`invalid q: use at most ${MAX_QUERY_CHARS} characters`);
  let since: string;
  try {
    since = parseSince(url.searchParams.get("since") ?? `${POLICY_AUDIT_DAYS}d`);
  } catch (err) {
    throw bad(reason(err).replace("--since", "since"));
  }
  const projects = listParam(url, "project")?.map(pathFilter);
  const filter = { q, since, roles: listParam(url, "role"), decisions: listParam(url, "decision"), tools: listParam(url, "tool"), caps: listParam(url, "cap"), projects, searchDetail: !isPrivacy() };
  const pq = { page: +page, pageSize: size(url) };
  const { items, total, facets } = auditPage(db, filter, pq);
  const shown = isPrivacy() ? { ...facets, project: facets.project.map((f) => ({ ...f, value: isAbsolute(f.value) ? privatePath(f.value) : f.value })) } : facets;
  const rows = items.map(({ agent_id: _a, detail, ...row }): AuditRow => ({ ...row, detail: auditDetailView(detail) }));
  return { items: rows, total, page: pq.page, size: pq.pageSize, facets: shown, logDetail: logDetailOf(await loadConfig()) };
}

/** GET /api/policy/sleep: just the sleep window (current or last under 24 h), the etag to write with, and a managed-settings blocker. */
async function sleepState(db: Database): Promise<SleepState> {
  const [config, manifest, blocks] = await Promise.all([loadConfig(), loadManifest(), managedBlocks()]);
  const sleep = sleepView(db, config.policy);
  return { sleep: sleep && { ...sleep, projectDir: privatePath(sleep.projectDir) }, etag: await currentEtag(config, manifest), blocker: blocks[0] ?? null };
}

/** GET /api/policy, /api/policy/audit, /api/policy/sleep and /api/policy/sleep/report; works in read-only mode. */
export async function routePolicyRead(db: Database, url: URL): Promise<Response> {
  const path = trim(url.pathname);
  try {
    if (path === "/api/policy") return Response.json(await policyResponse(db));
    if (path === "/api/policy/audit") return Response.json(await audit(db, url));
    if (path === SLEEP_PATH) return Response.json(await sleepState(db));
    if (path === SLEEP_REPORT_PATH) return Response.json(sleepReport(url, (await loadConfig()).policy));
    return fail(STATUS.notFound, `unknown endpoint ${path}`);
  } catch (err) {
    return errorResponse(err, `GET ${path}`);
  }
}
