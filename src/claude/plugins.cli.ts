import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { withConfigLock } from "../config/config.apply.ts";
import type { PluginRow, PluginsView } from "../server/claude.types.ts";
import { HttpError } from "../server/filter.params.ts";
import { maskDeep } from "./secret.mask.ts";

// Plugin list and actions through the `claude plugin` CLI (PLAN/17 §5, §6). The CLI owns dependency checks, precedence and
// cache cleanup, so enabledPlugins is never edited here. Logs and errors carry the verb and id only, never a value.

export type PluginVerb = "enable" | "disable" | "install" | "uninstall";
export type PluginScope = "user" | "project" | "local";
export interface RunResult { code: number | null; stdout: string; timedOut: boolean }
export type Runner = (argv: string[], opts: { cwd: string; timeoutMs: number }) => Promise<RunResult>;
export interface PluginDeps { runner: Runner; which: () => string | null; now: () => number; pluginsDir: () => string; home: () => string }

export const PLUGIN_VERBS: readonly PluginVerb[] = ["enable", "disable", "install", "uninstall"];
export const PLUGIN_SCOPES: readonly PluginScope[] = ["user", "project", "local"];
/** `<name>@<marketplace>`; the CLI argument, so it is validated before it reaches argv. */
export const PLUGIN_ID_RE = /^[\w.-]{1,64}@[\w.-]{1,64}$/;
const LIST_TIMEOUT_MS = 30_000;
const ACTION_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 180_000;
export const LIST_CACHE_MS = 60_000;
const MAX_PLUGINS = 100;
const HTTP = { badRequest: 400, conflict: 409, internal: 500, unavailable: 503, gatewayTimeout: 504 } as const;
const ALREADY_IN_GOAL_STATE = "already_in_goal_state";
const TERMINAL_HINT = "this plugin runs an install command; install it from a terminal";

/** An HttpError that can carry extra JSON fields (503 adds `action: "install-claude"`). */
export class PluginError extends HttpError {
  constructor(status: number, message: string, readonly extra: Record<string, unknown> = {}) {
    super(status, message);
  }
}

/** Default runner: Bun.spawn, stdout captured, stderr dropped (it can echo env), killed when the timeout hits. */
export const spawnRunner: Runner = async (argv, { cwd, timeoutMs }) => {
  const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  try {
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    return { code: proc.exitCode, stdout, timedOut };
  } finally {
    clearTimeout(timer);
  }
};

export const defaultDeps = (): PluginDeps => ({
  runner: spawnRunner,
  which: () => Bun.which("claude"),
  now: () => Date.now(),
  pluginsDir: () => process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(claudeDir(), "plugins"),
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
    errors: strings(p.errors), notes: strings(p.notes), mcp: mcpLines(p.mcpServers),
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
async function readMarketplaces(dir: string): Promise<PluginsView["marketplaces"]> {
  try {
    const raw: unknown = await Bun.file(join(dir, "known_marketplaces.json")).json();
    if (!isObj(raw)) return [];
    return Object.entries(raw).slice(0, MAX_PLUGINS).map(([name, v]) => ({ name, source: maskDeep(isObj(v) && "source" in v ? v.source : v) }));
  } catch {
    return []; // ENOENT (no marketplace yet) or invalid JSON: nothing trustworthy to show
  }
}

export interface ActionRequest { action: PluginVerb; id: string; scope: PluginScope; confirm?: boolean; cwd: string | null }
export interface ActionOutcome { outcome: "ok"; message: string }

/** The plugin service; deps are injectable so tests never run the real `claude`. */
export function makePluginService(deps: PluginDeps = defaultDeps()) {
  let cache: { at: number; view: PluginsView } | null = null;

  async function list(refresh = false): Promise<PluginsView> {
    if (!refresh && cache && deps.now() - cache.at < LIST_CACHE_MS) return cache.view;
    const bin = deps.which();
    const base = { installed: [], available: [], marketplaces: await readMarketplaces(deps.pluginsDir()), cachedAt: null };
    if (!bin) return { cli: "missing", ...base };
    const res = await deps.runner([bin, "plugin", "list", "--json", "--available"], { cwd: deps.home(), timeoutMs: LIST_TIMEOUT_MS });
    const doc = res.timedOut || res.code !== 0 ? null : parseJson(res.stdout);
    if (!isObj(doc)) return { cli: "failed", ...base };
    const view: PluginsView = {
      cli: "ok", installed: parseInstalled(doc.installed), available: parseAvailable(doc.available),
      marketplaces: base.marketplaces, cachedAt: new Date(deps.now()).toISOString(),
    };
    cache = { at: deps.now(), view };
    return view;
  }

  function validate(req: ActionRequest): void {
    if (!PLUGIN_VERBS.includes(req.action)) throw new PluginError(HTTP.badRequest, `action: expected one of ${PLUGIN_VERBS.join(", ")}`);
    if (!PLUGIN_ID_RE.test(req.id)) throw new PluginError(HTTP.badRequest, "id: expected <name>@<marketplace>");
    if (!PLUGIN_SCOPES.includes(req.scope)) throw new PluginError(HTTP.badRequest, `scope: expected one of ${PLUGIN_SCOPES.join(", ")}`);
    if (req.action === "uninstall" && req.confirm !== true) throw new PluginError(HTTP.badRequest, "uninstall needs { confirm: true } (plugin data is kept)");
    if (req.id.endsWith("@inline")) throw new PluginError(HTTP.conflict, "inline plugins are not managed here (this keeps the cm-smart mod on)");
    if (req.scope !== "user" && !req.cwd) throw new PluginError(HTTP.badRequest, `scope ${req.scope} needs a project: pick one first`);
  }

  /** Runs `claude plugin <verb> <id> -s <scope> --json` under the config lock; the list cache is dropped either way. */
  async function act(req: ActionRequest): Promise<ActionOutcome> {
    validate(req);
    const bin = deps.which();
    if (!bin) throw new PluginError(HTTP.unavailable, "Claude Code CLI not found on PATH", { action: "install-claude" });
    const what = `plugin ${req.action} ${req.id}`;
    // Never -y or --accept-command: a plugin that wants to run an install command must be installed from a terminal.
    const argv = [bin, "plugin", req.action, req.id, "-s", req.scope, ...(req.action === "uninstall" ? ["--keep-data"] : []), "--json"];
    const timeoutMs = req.action === "install" ? INSTALL_TIMEOUT_MS : ACTION_TIMEOUT_MS;
    try {
      const res = await withConfigLock(() => deps.runner(argv, { cwd: req.cwd ?? deps.home(), timeoutMs }));
      return interpret(what, res, timeoutMs);
    } finally {
      cache = null;
    }
  }

  return { list, act };
}

function interpret(what: string, res: RunResult, timeoutMs: number): ActionOutcome {
  if (res.timedOut) throw new PluginError(HTTP.gatewayTimeout, `${what}: timed out after ${timeoutMs / 1000}s`);
  const lines = res.stdout.trim().split("\n");
  const last = parseJson(lines[lines.length - 1] ?? "");
  if (!isObj(last)) {
    if (res.code === 0) return { outcome: "ok", message: `${what}: done` };
    throw new PluginError(HTTP.internal, `${what}: claude exited with code ${res.code} and no JSON result`);
  }
  const message = String(maskDeep(str(last.message) || what));
  if (last.shownCommand) throw new PluginError(HTTP.conflict, TERMINAL_HINT);
  if (last.failureCode === ALREADY_IN_GOAL_STATE || last.outcome === "ok") return { outcome: "ok", message };
  throw new PluginError(HTTP.conflict, `${what}: ${message}`);
}

export type PluginService = ReturnType<typeof makePluginService>;
