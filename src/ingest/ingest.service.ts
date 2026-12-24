import type { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { loadConfig, logDetailOf, type Config } from "../config/config.store.ts";
import { CALL_DETAIL_DAYS } from "../db/db.schema.ts";
import { forgottenIds } from "../db/sessions.archive.repository.ts";
import { loadState } from "../host/host.state.ts";
import { readJson } from "../storage/json.file.ts";
import { withWriteLock } from "./ingest.lock.ts";
import { isCandidate, isResultLine, parseEntry, toolResults, type ParseContext, type RequestRow } from "./ingest.parser.ts";
import { listLogFiles, readLines, type LogFile } from "./ingest.scanner.ts";
import { ingestPolicyAudit, type PolicyAuditResult } from "./policy.audit.ingest.ts";
import { loadPricing, ratesFor, requestCost, type Pricing } from "./pricing.service.ts";

export interface SyncResult {
  files: number;
  changed: number;
  newRequests: number;
  badLines: number;
  recomputed: number;
  /** Models seen without known rates (their cost is NULL). */
  unpriced: string[];
  /** Policy audit ingest outcome (spec §2.7); null when it failed, with the cause in `warnings`. */
  policyAudit: PolicyAuditResult | null;
  /** Non-fatal problems to show the user, e.g. an audit file that could not be ingested. */
  warnings: string[];
  ms: number;
}

type SessionAgg = {
  id: string;
  cwd: string | null;
  branch: string | null;
  version: string | null;
  first: string | null;
  last: string | null;
  title: string | null;
  mainAgent: string | null;
  ccCost: number | null;
}

interface AgentMeta {
  agentType?: string;
  description?: string;
  toolUseId?: string;
  spawnDepth?: number;
}

const SQL = {
  file: "SELECT size, mtime_ms, ino, offset FROM files WHERE path = ?",
  saveFile: `INSERT INTO files (path, size, mtime_ms, ino, offset, bad_lines) VALUES ($path, $size, $mtime_ms, $ino, $offset, $bad)
    ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, ino = excluded.ino, offset = excluded.offset,
    bad_lines = CASE WHEN $reset THEN excluded.bad_lines ELSE files.bad_lines + excluded.bad_lines END`,
  // Token fields take the latest streaming copy; session/agent keep the first file that saw the message
  // (resumed/forked transcripts copy old messages, which must not move their attribution).
  request: `INSERT INTO requests (message_id, request_id, session_id, agent_id, ts, model, requested_model, effort, speed, geo, input, cache_5m, cache_1h,
      cache_read, output, thinking, web_search, cost_usd, pricing_version, stop_reason, is_sidechain)
    VALUES ($message_id, $request_id, $session_id, $agent_id, $ts, $model, $requested_model, $effort, $speed, $geo, $input, $cache_5m, $cache_1h,
      $cache_read, $output, $thinking, $web_search, $cost_usd, $pricing_version, $stop_reason, $is_sidechain)
    ON CONFLICT(message_id) DO UPDATE SET input = excluded.input, cache_5m = excluded.cache_5m, cache_1h = excluded.cache_1h,
      cache_read = excluded.cache_read, output = excluded.output, thinking = excluded.thinking, web_search = excluded.web_search,
      cost_usd = excluded.cost_usd, pricing_version = excluded.pricing_version,
      stop_reason = COALESCE(excluded.stop_reason, requests.stop_reason),
      requested_model = COALESCE(excluded.requested_model, requests.requested_model)`,
  // A re-read only fills what is still NULL (rows from before v9, or recorded while `logDetail` was off).
  tool: `INSERT INTO tool_calls (tool_use_id, message_id, session_id, agent_id, ts, name, subagent_type, model, detail)
    VALUES ($tool_use_id, $message_id, $session_id, $agent_id, $ts, $name, $subagent_type, $model, $detail)
    ON CONFLICT(tool_use_id) DO UPDATE SET detail = excluded.detail WHERE tool_calls.detail IS NULL`,
  failed: "UPDATE tool_calls SET failed = $failed WHERE tool_use_id = $tool_use_id AND failed IS NULL",
  expireDetail: "UPDATE tool_calls SET detail = NULL WHERE detail IS NOT NULL AND ts < ?",
  prompt: `INSERT OR IGNORE INTO prompts (uuid, prompt_id, session_id, agent_id, ts, source, text)
    VALUES ($uuid, $prompt_id, $session_id, $agent_id, $ts, $source, $text)`,
  compaction: `INSERT OR IGNORE INTO compactions (uuid, session_id, agent_id, ts, trigger, pre_tokens, post_tokens)
    VALUES ($uuid, $session_id, $agent_id, $ts, $trigger, $pre_tokens, $post_tokens)`,
  session: `INSERT INTO sessions (id, project_cwd, git_branch, title, main_agent, first_ts, last_ts, version, cc_cost_usd)
    VALUES ($id, $cwd, $branch, $title, $mainAgent, $first, $last, $version, $ccCost)
    ON CONFLICT(id) DO UPDATE SET project_cwd = COALESCE(sessions.project_cwd, excluded.project_cwd),
      git_branch = COALESCE(excluded.git_branch, sessions.git_branch), title = COALESCE(excluded.title, sessions.title),
      main_agent = COALESCE(excluded.main_agent, sessions.main_agent), version = COALESCE(excluded.version, sessions.version),
      cc_cost_usd = COALESCE(excluded.cc_cost_usd, sessions.cc_cost_usd),
      first_ts = MIN(COALESCE(sessions.first_ts, excluded.first_ts), COALESCE(excluded.first_ts, sessions.first_ts)),
      last_ts = MAX(COALESCE(sessions.last_ts, excluded.last_ts), COALESCE(excluded.last_ts, sessions.last_ts))`,
  agent: `INSERT INTO agents (id, session_id, agent_type, description, tool_use_id, spawn_depth)
    VALUES ($id, $session_id, $agent_type, $description, $tool_use_id, $spawn_depth)
    ON CONFLICT(id) DO UPDATE SET agent_type = COALESCE(excluded.agent_type, agents.agent_type),
      description = COALESCE(excluded.description, agents.description),
      tool_use_id = COALESCE(excluded.tool_use_id, agents.tool_use_id), spawn_depth = COALESCE(excluded.spawn_depth, agents.spawn_depth)`,
};

const priced = (r: RequestRow, p: Pricing) => ({ ...r, cost_usd: requestCost(r, ratesFor(p.table, r.model)) ?? null, pricing_version: p.version });

function statOrSkip(path: string) {
  try {
    return statSync(path);
  } catch (err) {
    // Claude Code may delete a transcript between listing and stat.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`stat ${path}: ${(err as Error).message}`);
  }
}

/**
 * Ingests one transcript in one transaction; call it under withWriteLock. Rows of forgotten sessions are never inserted again.
 * `backlog` marks a file only a migration asked to read again (`ino = -1`, nothing new in it): it waits when `reread` is false.
 */
async function ingestFile(db: Database, f: LogFile, pricing: Pricing, ctx: ParseContext, reread: boolean): Promise<{ changed: boolean; bad: number; backlog?: boolean }> {
  const st = statOrSkip(f.path);
  if (!st) return { changed: false, bad: 0 };
  const prev = db.query<{ size: number; mtime_ms: number; ino: number; offset: number }, [string]>(SQL.file).get(f.path);
  const mtime = Math.trunc(st.mtimeMs);
  if (prev && prev.size === st.size && prev.mtime_ms === mtime && prev.ino === st.ino) return { changed: false, bad: 0 };
  const backlog = prev?.ino === -1 && prev.size === st.size && prev.mtime_ms === mtime;
  if (backlog && !reread) return { changed: false, bad: 0 };
  // Truncated or replaced file: start over (all inserts are idempotent).
  const reset = !prev || prev.ino !== st.ino || st.size < prev.offset;
  const start = reset ? 0 : prev.offset;

  const sessions = new Map<string, SessionAgg>();
  let bad = 0;
  db.run("BEGIN");
  try {
    // Read inside this file's transaction, not once per sync: a forget committed since the last file (this process's
    // dashboard, or `sessions forget` from another process) must be honoured here.
    const forgotten = forgottenIds(db);
    const q = { request: db.query(SQL.request), tool: db.query(SQL.tool), failed: db.query(SQL.failed), prompt: db.query(SQL.prompt), compaction: db.query(SQL.compaction) };
    const offset = await readLines(f.path, start, st.size, (line) => {
      const candidate = isCandidate(line);
      const result = isResultLine(line);
      if (!candidate && !result) return;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        bad++; // counted and surfaced by `sync`/`doctor`, never silently dropped
        return;
      }
      if (result) for (const r of toolResults(entry)) q.failed.run(r);
      // A line that is only a result (`toolUseResult`) adds nothing else.
      if (!candidate) return;
      const p = parseEntry(entry, ctx);
      // Every row of an entry carries the entry's sessionId, so one check covers request, tools, prompt, compaction and session.
      const sid = p.session?.id ?? p.request?.session_id ?? p.prompt?.session_id ?? p.compaction?.session_id;
      if (sid !== undefined && forgotten.has(sid)) return;
      if (p.request) q.request.run(priced(p.request, pricing));
      for (const t of p.tools ?? []) q.tool.run(t);
      if (p.prompt) q.prompt.run(p.prompt);
      if (p.compaction) q.compaction.run(p.compaction);
      if (p.session) mergeSession(sessions, p.session);
    });
    for (const s of sessions.values()) db.query(SQL.session).run(s);
    if (f.agentId && !forgotten.has(f.sessionId)) await saveAgent(db, f);
    db.query(SQL.saveFile).run({ path: f.path, size: st.size, mtime_ms: mtime, ino: st.ino, offset, bad, reset: reset ? 1 : 0 });
    db.run("COMMIT");
  } catch (err) {
    db.run("ROLLBACK");
    throw new Error(`ingest ${f.path}: ${(err as Error).message}`, { cause: err });
  }
  return { changed: true, bad, backlog };
}

function mergeSession(map: Map<string, SessionAgg>, p: ReturnType<typeof parseEntry>["session"] & {}) {
  let s = map.get(p.id);
  if (!s) {
    s = { id: p.id, cwd: null, branch: null, version: null, first: null, last: null, title: null, mainAgent: null, ccCost: null };
    map.set(p.id, s);
  }
  s.cwd ??= p.cwd ?? null;
  s.branch = p.branch ?? s.branch;
  s.version = p.version ?? s.version;
  s.title = p.title ?? s.title;
  s.mainAgent = p.mainAgent ?? s.mainAgent;
  s.ccCost = p.ccCost ?? s.ccCost;
  if (p.ts) {
    if (!s.first || p.ts < s.first) s.first = p.ts;
    if (!s.last || p.ts > s.last) s.last = p.ts;
  }
}

async function saveAgent(db: Database, f: LogFile) {
  const meta = (await readJson<AgentMeta>(f.path.replace(/\.jsonl$/, ".meta.json"))) ?? {};
  db.query(SQL.agent).run({
    id: f.agentId!,
    session_id: f.sessionId,
    agent_type: meta.agentType ?? null,
    description: meta.description ?? null,
    tool_use_id: meta.toolUseId ?? null,
    spawn_depth: meta.spawnDepth ?? null,
  });
}

/** Rows re-priced per transaction: bounds memory on a pricing change over millions of rows. */
const RECOMPUTE_BATCH = 2000;
type StaleRow = Pick<RequestRow, "model" | "input" | "cache_5m" | "cache_1h" | "cache_read" | "output" | "web_search" | "speed" | "geo"> & { rid: number };

/** Re-prices rows stored under an older pricing table, one rowid-ordered batch per transaction; call it under withWriteLock. */
function recompute(db: Database, pricing: Pricing): number {
  const stale = db.query<StaleRow, { version: string; after: number; limit: number }>(
    `SELECT rowid AS rid, model, input, cache_5m, cache_1h, cache_read, output, web_search, speed, geo FROM requests
      WHERE pricing_version != $version AND rowid > $after ORDER BY rowid LIMIT $limit`,
  );
  const update = db.query("UPDATE requests SET cost_usd = $cost_usd, pricing_version = $version WHERE rowid = $rid");
  let total = 0;
  for (let after = 0; ; ) {
    const batch = stale.all({ version: pricing.version, after, limit: RECOMPUTE_BATCH });
    if (!batch.length) return total;
    db.transaction(() => {
      for (const r of batch) update.run({ cost_usd: requestCost(r, ratesFor(pricing.table, r.model)) ?? null, version: pricing.version, rid: r.rid });
    })();
    total += batch.length;
    after = batch.at(-1)!.rid;
  }
}

// requests has no INTEGER PRIMARY KEY, so a new row always gets rowid MAX(rowid)+1: rows above the pre-sync max are exactly
// this sync's inserts (an upsert of a streaming copy keeps its rowid). O(log n + new) instead of COUNT(*) twice.
const maxRowid = (db: Database) => db.query<{ m: number | null }, []>("SELECT MAX(rowid) AS m FROM requests").get()!.m ?? 0;
const insertedSince = (db: Database, rowid: number) => db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM requests WHERE rowid > ?").get(rowid)!.n;

/** Per connection: the pricing version every row is priced under, and the unpriced models then; both survive idle ticks. */
const priceState = new WeakMap<Database, { version: string; unpriced: string[] }>();

const UNPRICED = "SELECT DISTINCT model FROM requests WHERE cost_usd IS NULL AND rowid > ? ORDER BY model";

/**
 * Re-prices and re-lists unpriced models only when the pricing changed (full pass) or rows were added (only rows above
 * `before`, merged into the last list: an upsert never changes a row's model, so older rows' status cannot move). An idle
 * tick reuses the last answer. ponytail: a forgotten session's model stays listed until the next pricing change or restart.
 */
async function repriceIfNeeded(db: Database, pricing: Pricing, added: number, before: number): Promise<{ recomputed: number; unpriced: string[] }> {
  const prev = priceState.get(db);
  if (prev && prev.version === pricing.version) {
    if (added === 0) return { recomputed: 0, unpriced: prev.unpriced };
    const fresh = db.query<{ model: string }, [number]>(UNPRICED).all(before).map((r) => r.model);
    const unpriced = [...new Set([...prev.unpriced, ...fresh])].sort();
    priceState.set(db, { version: pricing.version, unpriced });
    return { recomputed: 0, unpriced };
  }
  const recomputed = await withWriteLock(db, () => recompute(db, pricing));
  const unpriced = db.query<{ model: string }, [number]>(UNPRICED).all(0).map((r) => r.model);
  priceState.set(db, { version: pricing.version, unpriced });
  return { recomputed, unpriced };
}

/** Audit ingest for sync: a failure there becomes a warning, so it never fails transcript sync. */
async function syncPolicyAudit(db: Database, warnings: string[]): Promise<PolicyAuditResult | null> {
  try {
    // Also holds BEGIN across file reads, so session writes must queue behind it too.
    const r = await withWriteLock(db, () => ingestPolicyAudit(db));
    if (r.badLines) warnings.push(`${r.badLines} unparseable policy audit lines skipped`);
    return r;
  } catch (err) {
    warnings.push(`policy audit not ingested: ${(err as Error).message}`);
    return null;
  }
}

/** The names the host generated for its sessions, so an owner's /rename is told apart exactly; null (custom titles skipped) when the host state can't be read. */
function generatedSessionNames(warnings: string[]): ReadonlySet<string> | null {
  try {
    return new Set(loadState().managers.flatMap((m) => (typeof m.sessionName === "string" ? [m.sessionName] : [])));
  } catch (err) {
    warnings.push(`session renames not read: ${(err as Error).message}`);
    return null;
  }
}

/** Time one sync may spend re-reading files a migration marked, so neither the dashboard's start nor a tick waits for all of them. */
const REREAD_BUDGET_MS = 1_500;
const EXPIRE_EVERY_MS = 3_600_000;
/** Per connection: when old call detail was last cleared (it is a full scan, so not every tick). */
const expiredAt = new WeakMap<Database, number>();

async function expireDetail(db: Database, since: string) {
  if (Date.now() - (expiredAt.get(db) ?? 0) < EXPIRE_EVERY_MS) return;
  await withWriteLock(db, () => db.query(SQL.expireDetail).run(since));
  expiredAt.set(db, Date.now());
}

/**
 * Incrementally ingests every Claude Code transcript, then the policy audit, into the analytics DB; `config` spares a re-read.
 * `rereadMs` caps the migration backlog done now (at least one file); the rest waits for later syncs.
 */
export async function sync(db: Database, opts: { config?: Config; rereadMs?: number } = {}): Promise<SyncResult> {
  const t0 = performance.now();
  const [pricing, config] = await Promise.all([loadPricing(), opts.config ?? loadConfig()]);
  const root = join(claudeDir(), "projects");
  const files = existsSync(root) ? await listLogFiles(root) : [];
  const before = maxRowid(db);
  const warnings: string[] = [];
  const generatedNames = generatedSessionNames(warnings);
  let changed = 0;
  let badLines = 0;
  let rereadSpent = 0;
  const detailSince = new Date(Date.now() - CALL_DETAIL_DAYS * 86_400_000).toISOString();
  const shared = { storePromptText: config.storePromptText, generatedNames, logDetail: logDetailOf(config), detailSince };
  for (const f of files) {
    // One lock turn per file, so a dashboard write waits for at most one file's commit, never the whole sync.
    const t = performance.now();
    const r = await withWriteLock(db, () => ingestFile(db, f, pricing, { agentId: f.agentId, ...shared }, rereadSpent <= (opts.rereadMs ?? REREAD_BUDGET_MS)));
    if (r.backlog) rereadSpent += performance.now() - t;
    if (r.changed) changed++;
    badLines += r.bad;
  }
  // Nothing changed means nothing inserted: skip even the rowid range count.
  const newRequests = changed ? insertedSince(db, before) : 0;
  const { recomputed, unpriced } = await repriceIfNeeded(db, pricing, newRequests, before);
  const policyAudit = await syncPolicyAudit(db, warnings);
  await expireDetail(db, detailSince);
  return { files: files.length, changed, newRequests, badLines, recomputed, unpriced, policyAudit, warnings, ms: Math.round(performance.now() - t0) };
}
