import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { checkPolicy } from "../commands/doctor.policy.ts";
import { parseSince } from "../commands/stats.command.ts";
import { StaleConfigError } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { auditPage, auditSummary } from "../db/policy.repository.ts";
import { POLICY_AUDIT_DAYS } from "../ingest/policy.audit.ingest.ts";
import { loadManifest, type Manifest, skippedPresets } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { currentEtag, type SettingsChange } from "../policy/policy.apply.ts";
import { canApplyHook, hookSource } from "../policy/policy.hook.ts";
import { effectivePolicy } from "../policy/policy.effective.ts";
import { listOrders } from "../policy/policy.orders.ts";
import { blockingKeys, managedSettingsPaths } from "../policy/policy.managed.ts";
import type { HookGroup } from "../install/settings.hooks.ts";
import { MAX_QUERY_CHARS } from "./dashboard.params.ts";
import { bad, HttpError, listParam } from "./filter.params.ts";
import { SLEEP_REPORT_PATH, sleepReport, sleepView } from "./policy.sleep.api.ts";
import { ownerConflicts } from "../policy/policy.conflicts.owner.ts";
import { isPrivacy, maskKnown, maskPaths, privatePath } from "./privacy.state.ts";
import type { AuditResponse, PolicyConfig, PolicyConflict, PolicyResponse, PolicyRow, PolicyStatus } from "./policy.types.ts";

/** GET: CLAUDE.md lines that contradict the manager's matrix row. */
export const CONFLICTS_PATH = "/api/policy/conflicts";

export const STATUS = { ok: 200, badRequest: 400, notFound: 404, conflict: 409, stale: 412, noEtag: 428, internal: 500 } as const;
const POLICY_PATH = /^\/api\/policy(?:\/.*)?$/;
const AUDIT_DEFAULT_SIZE = 50;
const AUDIT_MAX_SIZE = 100;

export const fail = (status: number, error: string) => Response.json({ error: maskPaths(error) }, { status });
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

async function status(config: Config, manifest: Manifest): Promise<{ status: PolicyStatus; reasons: string[]; warnings: string[] }> {
  const blocked = await managedBlocks();
  if (!config.policy) return { status: "not_set_up", reasons: [], warnings: blocked };
  if (!config.policy.enabled) return { status: "disabled", reasons: [], warnings: blocked };
  if (blocked.length) return { status: "blocked", reasons: blocked, warnings: [] };
  if (!manifest.policy) return { status: "drift", reasons: ["policy is on in config.json but was never written to settings"], warnings: [] };
  const checks = await checkPolicy(config, manifest, { managed: [] });
  const reasons = checks.filter((c) => c.ok === false).map((c) => c.label);
  const warnings = checks.filter((c) => c.ok === "warn").map((c) => c.label);
  return { status: reasons.length ? "drift" : "enforced", reasons, warnings };
}

const since30d = () => parseSince(`${POLICY_AUDIT_DAYS}d`);

/** Rows as a response may carry them: in privacy mode the `extraPaths` globs are replaced by their count. */
export const privateRows = (rows: PolicyRow[]): PolicyRow[] =>
  !isPrivacy() ? rows : rows.map((r) => (r.extraPaths ? { ...r, extraPaths: { globs: [], source: r.extraPaths.source, hidden: r.extraPaths.globs.length } } : r));

/** The stored policy, without `extraPaths` in privacy mode. */
function privateConfig(policy: PolicyConfig | undefined): PolicyConfig | undefined {
  if (!policy || !isPrivacy()) return policy;
  const { extraPaths: _hidden, ...rest } = policy;
  const at = <T extends { projectDir?: string }>(o: T): T => (o.projectDir ? { ...o, projectDir: privatePath(o.projectDir) } : o);
  const asleep = <T extends NonNullable<PolicyConfig["sleep"]>>({ restore: _dir, ...s }: T) => at(s as T);
  return { ...at(rest), ...(rest.sleep ? { sleep: asleep(rest.sleep) } : {}), ...(rest.lastSleep ? { lastSleep: asleep(rest.lastSleep) } : {}) };
}

/** Settings changes with their file paths shortened in privacy mode. */
export const privateChanges = (changes: SettingsChange[]): SettingsChange[] =>
  !isPrivacy() ? changes : changes.map((c) => ({ ...c, path: privatePath(c.path), value: JSON.parse(maskPaths(JSON.stringify(c.value ?? null))) }));

/** Full GET /api/policy body from fresh config and manifest; audit counts are whatever the dashboard sync loop last ingested (no ingest here: it would share a connection with sync's open transaction). */
export async function policyResponse(db: Database): Promise<PolicyResponse> {
  const [config, manifest] = await Promise.all([loadConfig(), loadManifest()]);
  const rec = manifest.policy;
  const hook = (rec?.hook?.group as HookGroup | undefined)?.hooks?.[0];
  const now = await status(config, manifest);
  const known = [...(rec ? [rec.settingsPath, rec.compiledPath] : []), ...(hook ? [hook.command] : [])];
  const text = (s: string) => maskKnown(s, known);
  const sleep = sleepView(db, config.policy);
  return {
    ...now,
    reasons: now.reasons.map(text),
    warnings: now.warnings.map(text),
    config: privateConfig(config.policy) ?? null,
    ...(isPrivacy() ? { globs_hidden: true as const } : {}),
    rows: privateRows(effectivePolicy(config, skippedPresets(manifest))),
    settings_path: rec ? privatePath(rec.settingsPath) : null,
    hook_command: hook ? text([hook.command, ...(hook.args ?? [])].join(" ")) : null,
    hook_source: hookSource(),
    can_apply: canApplyHook(),
    installed_scopes: [...new Set(Object.values(manifest.installs).map((i) => i.scope))],
    audit_summary: auditSummary(db, since30d()),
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

function audit(db: Database, url: URL): AuditResponse {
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
  const filter = { q, since, roles: listParam(url, "role"), decisions: listParam(url, "decision"), tools: listParam(url, "tool"), caps: listParam(url, "cap") };
  const pq = { page: +page, pageSize: size(url) };
  const { items, total, facets } = auditPage(db, filter, pq);
  return { items: items.map(({ agent_id: _a, ...row }) => row), total, page: pq.page, size: pq.pageSize, facets };
}

/** GET /api/policy, /api/policy/audit, /api/policy/conflicts and /api/policy/sleep/report; works in read-only mode. */
export async function routePolicyRead(db: Database, url: URL): Promise<Response> {
  const path = trim(url.pathname);
  try {
    if (path === "/api/policy") return Response.json(await policyResponse(db));
    if (path === "/api/policy/audit") return Response.json(audit(db, url));
    if (path === CONFLICTS_PATH) {
      const list = ownerConflicts(await loadConfig());
      // Privacy mode: the owner's rule text stays off the page; the count and where each line is stay.
      return Response.json((isPrivacy() ? list.map((c) => ({ ...c, quote: "", file: privatePath(c.file) })) : list) satisfies PolicyConflict[]);
    }
    if (path === SLEEP_REPORT_PATH) return Response.json(sleepReport(url, (await loadConfig()).policy));
    return fail(STATUS.notFound, `unknown endpoint ${path}`);
  } catch (err) {
    return errorResponse(err, `GET ${path}`);
  }
}
