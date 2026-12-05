import { hidden } from "../machine/process.group.ts";
import { join } from "node:path";
import { pluginsRoot } from "../app.paths.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { MOD_PLUGIN_NAME } from "../mod/mod.manifest.ts";
import type { PluginRow, PluginsView } from "../server/claude.types.ts";
import { HttpError } from "../server/filter.params.ts";
import { resolveClaudeBin } from "./claude.bin.ts";
import { cliFailure, readTail } from "./plugins.stderr.ts";
import { maskDeep } from "./secret.mask.ts";

// Plugin list and actions through the `claude plugin` CLI (PLAN/17 §5, §6). The CLI owns dependency checks, precedence and
// cache cleanup, so enabledPlugins is never edited here. Logs and errors carry the verb and id only, never a value.

export type PluginVerb = "enable" | "disable" | "install" | "uninstall" | "update";
export type PluginScope = "user" | "project" | "local";
export interface RunResult { code: number | null; stdout: string; stderr?: string; timedOut: boolean }
export type Runner = (argv: string[], opts: { cwd: string; timeoutMs: number }) => Promise<RunResult>;
/** The running CLI call: a plugin verb, or a marketplace update (plugins.update.ts). */
export interface Busy { action: PluginVerb | "marketplace-update"; id: string }
/** The list answer: the shared view plus an optional failure reason and the running action (busy is never cached). */
export type PluginsResponse = PluginsView & { message?: string; busy?: Busy | null };
export interface PluginDeps { runner: Runner; which: () => string | null; now: () => number; pluginsDir: () => string; home: () => string }

export const PLUGIN_VERBS: readonly PluginVerb[] = ["enable", "disable", "install", "uninstall", "update"];
export const PLUGIN_SCOPES: readonly PluginScope[] = ["user", "project", "local"];
/** `<name>@<marketplace>`; the CLI argument, so it is validated before it reaches argv (no leading `-`). */
export const PLUGIN_ID_RE = /^\w[\w.-]{0,63}@\w[\w.-]{0,63}$/;
const LIST_TIMEOUT_MS = 30_000;
const ACTION_TIMEOUT_MS = 60_000;
/** Install, update and marketplace update fetch code, so they get the long timeout. */
export const INSTALL_TIMEOUT_MS = 180_000;
export const LIST_CACHE_MS = 60_000;
export const FAIL_CACHE_MS = 15_000;
export const OLD_CLI_MESSAGE = "Needs Claude Code 2.1.268 or newer (run `claude update`)";
const KILL_GRACE_MS = 3_000;
const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_PLUGINS = 100;
export const HTTP = { badRequest: 400, notFound: 404, conflict: 409, internal: 500, unavailable: 503, gatewayTimeout: 504 } as const;
const ALREADY_IN_GOAL_STATE = "already_in_goal_state";
const terminalHint = (verb: string) => `this plugin runs an install command; ${verb === "update" ? "update" : "install"} it from a terminal`;

/** An HttpError that can carry extra JSON fields (503 adds `action: "install-claude"`). */
export class PluginError extends HttpError {
  constructor(status: number, message: string, readonly extra: Record<string, unknown> = {}) {
    super(status, message);
  }
}

/**
 * Runner: stdout captured (capped), stderr kept as its last 4 KiB (callers mask and shorten it). On timeout or overflow the child gets SIGTERM, then
 * SIGKILL after `graceMs`, so a CLI that ignores TERM cannot outlive the request.
 */
export function makeSpawnRunner({ graceMs = KILL_GRACE_MS, maxBytes = MAX_STDOUT_BYTES } = {}): Runner {
  return async (argv, { cwd, timeoutMs }) => {
    const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...hidden() });
    const errTail = readTail(proc.stderr).catch(() => ""); // only a masked 200-char tail ever leaves plugins.stderr.ts
    let timedOut = false;
    let hard: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      proc.kill("SIGTERM");
      hard ??= setTimeout(() => proc.kill("SIGKILL"), graceMs);
      void proc.exited.then(() => clearTimeout(hard));
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    try {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of proc.stdout) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          stop();
          throw new PluginError(HTTP.internal, `plugin ${argv[2]}: claude printed more than ${maxBytes} bytes; killed`);
        }
        chunks.push(chunk);
      }
      await proc.exited;
      return { code: proc.exitCode, stdout: Buffer.concat(chunks).toString("utf8"), stderr: await errTail, timedOut };
    } finally {
      clearTimeout(timer);
    }
  };
}
export const spawnRunner: Runner = makeSpawnRunner();

export const defaultDeps = (): PluginDeps => ({
  runner: spawnRunner,
  which: () => {
    const r = resolveClaudeBin();
    return r.found ? r.path : null;
  },
  now: () => Date.now(),
  pluginsDir: pluginsRoot,
  home: () => process.env.HOME ?? "/",
});

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(maskDeep(typeof x === "string" ? x : JSON.stringify(x)))) : []);

/** One line per MCP server: its name and its masked config (env, headers and secret-shaped values are replaced). */
function mcpLines(v: unknown): string[] {
  const entries: [string, unknown][] = Array.isArray(v)
    ? v.map((s, i) => [isObj(s) ? str(s.name) || `server-${i}` : `server-${i}`, s])
    : isObj(v) ? Object.entries(v) : [];
  return entries.map(([name, cfg]) => `${name}: ${JSON.stringify(maskDeep(cfg))}`);
}

function parseInstalled(v: unknown): PluginRow[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObj).slice(0, MAX_PLUGINS).map((p) => ({
    id: str(p.id), version: str(p.version), scope: str(p.scope), enabled: p.enabled === true,
    errors: strings(p.errors), notes: strings(p.notes), mcp: mcpLines(p.mcpServers), projectPath: str(p.projectPath) || null,
  }));
}

function parseAvailable(v: unknown): PluginsView["available"] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObj).slice(0, MAX_PLUGINS).map((p) => ({
    id: str(p.pluginId), marketplace: str(p.marketplaceName),
    description: str(p.description) || null, version: str(p.version) || null,
  }));
}

/** Parses a whole-stdout JSON document, falling back to the last line (the CLI may print notices first). */
function parseJson(stdout: string): unknown {
  const lines = stdout.trim().split("\n");
  for (const text of [stdout, lines[lines.length - 1] ?? ""]) {
    try {
      return JSON.parse(text);
    } catch {
      // not JSON in this form: try the next one; the caller treats null as "unparseable"
    }
  }
  return null;
}

/** The marketplaces claude knows, masked; a missing or broken file is an empty list (the page shows plugins either way). */
export async function readMarketplaces(dir: string): Promise<PluginsView["marketplaces"]> {
  try {
    const raw: unknown = await Bun.file(join(dir, "known_marketplaces.json")).json();
    if (!isObj(raw)) return [];
    return Object.entries(raw).slice(0, MAX_PLUGINS).map(([name, v]) => ({ name, source: maskDeep(isObj(v) && "source" in v ? v.source : v) }));
  } catch {
    return []; // ENOENT (no marketplace yet) or invalid JSON: nothing trustworthy to show
  }
}

/** `projectPath` only picks among the listed rows; the cwd always comes from the listed row. `cwd` is the selected project (install only). */
export interface ActionRequest { action: PluginVerb; id: string; scope: PluginScope; confirm?: boolean; cwd: string | null; projectPath?: string }
export interface ActionOutcome { outcome: "ok"; message: string }

/** The plugin service; deps are injectable so tests never run the real `claude`. */
export function makePluginService(deps: PluginDeps = defaultDeps()) {
  let cache: { at: number; ttl: number; view: PluginsResponse } | null = null;
  let inflight: { p: Promise<PluginsResponse>; gen: number } | null = null;
  let gen = 0; // bumped by every action so a list that started before it never fills the cache
  let busy: Busy | null = null;

  async function load(): Promise<PluginsResponse> {
    const started = gen;
    const bin = deps.which();
    const base = { installed: [], available: [], marketplaces: await readMarketplaces(deps.pluginsDir()), cachedAt: null };
    if (!bin) return { cli: "missing", ...base };
    const failed = (message?: string): PluginsResponse => ({ cli: "failed", ...base, ...(message ? { message } : {}) });
    let view: PluginsResponse;
    try {
      const res = await deps.runner([bin, "plugin", "list", "--json", "--available"], { cwd: deps.home(), timeoutMs: LIST_TIMEOUT_MS });
      const doc = res.timedOut ? null : parseJson(res.stdout);
      if (isObj(doc) && res.code === 0) {
        view = { cli: "ok", installed: parseInstalled(doc.installed), available: parseAvailable(doc.available), marketplaces: base.marketplaces, cachedAt: new Date(deps.now()).toISOString() };
      } else {
        view = failed(!res.timedOut && res.code !== 0 && !isObj(doc) ? cliFailure(res, OLD_CLI_MESSAGE) : undefined);
      }
    } catch (err) {
      view = failed(err instanceof PluginError ? err.message : "could not run the Claude Code CLI");
    }
    if (started === gen) cache = { at: deps.now(), ttl: view.cli === "ok" ? LIST_CACHE_MS : FAIL_CACHE_MS, view };
    return view;
  }

  /** One spawn at a time: concurrent callers await the same promise. Failures are cached for FAIL_CACHE_MS. */
  function list(refresh = false): Promise<PluginsResponse> {
    if (!refresh && cache && deps.now() - cache.at < cache.ttl) return Promise.resolve(cache.view);
    // A list started before the last action is not joined (its answer predates the action) but is left to finish.
    if (inflight && inflight.gen === gen) return inflight.p;
    // Clears only itself, so an older list's `.finally` can never drop a newer in-flight one.
    const p = load().finally(() => { if (inflight?.p === p) inflight = null; });
    inflight = { p, gen };
    return p;
  }

  function validate(req: ActionRequest): void {
    if (!PLUGIN_VERBS.includes(req.action)) throw new PluginError(HTTP.badRequest, `action: expected one of ${PLUGIN_VERBS.join(", ")}`);
    if (!PLUGIN_ID_RE.test(req.id)) throw new PluginError(HTTP.badRequest, "id: expected <name>@<marketplace>");
    if (!PLUGIN_SCOPES.includes(req.scope)) throw new PluginError(HTTP.badRequest, `scope: expected one of ${PLUGIN_SCOPES.join(", ")}`);
    if (req.action === "uninstall" && req.confirm !== true) throw new PluginError(HTTP.badRequest, "uninstall needs { confirm: true } (plugin data is kept)");
    if (req.id.startsWith(`${MOD_PLUGIN_NAME}@`)) throw new PluginError(HTTP.conflict, "this is claude-manager's own mod");
    if (req.id.endsWith("@inline")) throw new PluginError(HTTP.conflict, "inline plugins are not managed here");
    if (req.action === "install" && req.scope !== "user" && !req.cwd) throw new PluginError(HTTP.badRequest, `scope ${req.scope} needs a project: pick one first`);
  }

  /** User scope runs in HOME; install in a project scope runs in the selected project; every other project/local action in the listed row's own project. */
  async function cwdFor(req: ActionRequest): Promise<string> {
    if (req.scope === "user") return deps.home();
    if (req.action === "install") return req.cwd!; // validate() guarantees it
    const view = await list(true);
    if (view.cli !== "ok") throw new PluginError(HTTP.conflict, view.message ?? "could not list plugins to find the project");
    const rows = view.installed.filter((p) => p.id === req.id && p.scope === req.scope && (!req.projectPath || p.projectPath === req.projectPath));
    if (rows.length > 1) throw new PluginError(HTTP.conflict, `${req.id} is installed in several projects: pass projectPath`);
    if (!rows[0]?.projectPath) throw new PluginError(HTTP.conflict, `${req.id} is not installed at scope ${req.scope} in a known project`);
    return rows[0].projectPath;
  }

  /** One CLI call at a time (409 while another runs); the list cache is dropped either way. 503 when the CLI is missing. */
  async function exclusive<T>(what: Busy, fn: (bin: string) => Promise<T>): Promise<T> {
    const bin = deps.which();
    if (!bin) throw new PluginError(HTTP.unavailable, "Claude Code CLI not found on PATH", { action: "install-claude" });
    if (busy) throw new PluginError(HTTP.conflict, `plugin ${busy.action} ${busy.id} is still running`);
    busy = what;
    try {
      return await fn(bin);
    } finally {
      busy = null;
      cache = null;
      gen++; // an in-flight list can no longer fill the cache or be joined; it is not dropped here (see list)
    }
  }

  /** Runs `claude plugin <verb> <id> -s <scope> --json`; the config lock is held around the CLI call only. */
  async function act(req: ActionRequest): Promise<ActionOutcome> {
    validate(req);
    const what = `plugin ${req.action} ${req.id}`;
    const timeoutMs = req.action === "install" || req.action === "update" ? INSTALL_TIMEOUT_MS : ACTION_TIMEOUT_MS;
    return exclusive({ action: req.action, id: req.id }, async (bin) => {
      // Never -y or --accept-command: a plugin that wants to run an install command must be installed from a terminal.
      const argv = [bin, "plugin", req.action, req.id, "-s", req.scope, ...(req.action === "uninstall" ? ["--keep-data"] : []), "--json"];
      const cwd = await cwdFor(req);
      // The CLI writes the same settings files our writers touch, so it shares their lock (an install can hold it up to 180 s).
      return interpret(what, await withConfigLock(() => deps.runner(argv, { cwd, timeoutMs })), timeoutMs, OLD_CLI_MESSAGE, req.action);
    });
  }

  return { list, act, exclusive, deps, busy: () => busy };
}

/** Maps a CLI `--json` answer; `oldCli` is the 409 text for a non-zero exit without JSON (an option the CLI doesn't know). */
export function interpret(what: string, res: RunResult, timeoutMs: number, oldCli = OLD_CLI_MESSAGE, verb = ""): ActionOutcome {
  if (res.timedOut) throw new PluginError(HTTP.gatewayTimeout, `${what}: timed out after ${timeoutMs / 1000}s`);
  const lines = res.stdout.trim().split("\n");
  const last = parseJson(lines[lines.length - 1] ?? "");
  if (!isObj(last)) {
    if (res.code === 0) return { outcome: "ok", message: `${what}: done` };
    throw new PluginError(HTTP.conflict, `${what}: ${cliFailure(res, oldCli)}`);
  }
  const message = String(maskDeep(str(last.message) || what));
  if (last.shownCommand) throw new PluginError(HTTP.conflict, terminalHint(verb));
  if (last.failureCode === ALREADY_IN_GOAL_STATE || last.outcome === "ok") return { outcome: "ok", message };
  throw new PluginError(HTTP.conflict, `${what}: ${message}`);
}

export type PluginService = ReturnType<typeof makePluginService>;
