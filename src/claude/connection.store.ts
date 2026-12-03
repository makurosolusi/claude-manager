import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { sha256 } from "../storage/json.file.ts";
import { userSettingsPath } from "./claude.paths.ts";
import { parseBaseUrl, parseToken, tokenReuseProblem } from "./connection.parse.ts";

// How Claude Code children started by claude-manager reach the API. Kept in a claude-manager file (never Claude's settings,
// so a plain `claude` in the owner's terminal is untouched). The token lives only here, mode 0600; no view carries it.

export type ConnectionMode = "account" | "custom";
export interface StoredConnection { mode: ConnectionMode; baseUrl?: string; token?: string }
/** What the API returns: the token itself never, only whether it is set and its last characters. */
export interface ConnectionView { mode: ConnectionMode; configured: boolean; baseUrl: string | null; tokenSet: boolean; tokenLast4: string | null; etag: string;
  /** ANTHROPIC_API_KEY is set in the host's environment: in Claude account mode Claude Code uses it instead of the login. */
  envApiKey: boolean;
  /** Connection variables the user's settings.json defines under `env`; Claude Code may apply them over this setting. */
  settingsEnv: string[] }
export interface ConnectionInput { mode: unknown; baseUrl?: unknown; token?: unknown }

/** A token shorter than this shows no tail: four characters would give away too much of it. */
const MIN_TAIL_TOKEN_CHARS = 12;
const TAIL_CHARS = 4;
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const STALE_TMP_MS = 60_000;

export const connectionPath = (): string => join(appDir(), "claude-connection.json");

/** The file changed since the caller read it (the API answers 412). Own class: config.apply would pull the config store into every spawn path. */
export class StaleConnectionError extends Error {
  constructor() {
    super("connection changed outside this page; reload");
    this.name = "StaleConnectionError";
  }
}

const bad = (message: string) => new CliError(message);

/** The raw file text (undefined when absent) and its parse; a malformed file is a 409 that names the file, never its content. */
function load(): { text: string | undefined; conn: StoredConnection | null } {
  const path = connectionPath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { text: undefined, conn: null };
    throw new CliError(`cannot read ${path}: ${(err as Error).message}`, 1, "conflict");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CliError(`${path} is not valid JSON; fix or delete it`, 1, "conflict");
  }
  const o = parsed as Partial<StoredConnection> | null;
  if (!o || (o.mode !== "account" && o.mode !== "custom")) throw new CliError(`${path}: mode must be "account" or "custom"`, 1, "conflict");
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return { text, conn: { mode: o.mode, baseUrl: str(o.baseUrl), token: str(o.token) } };
}

/** The stored connection, or null when never configured (children then inherit the environment as before). */
export const readConnection = (): StoredConnection | null => load().conn;

const WATCHED_ENV = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_CUSTOM_HEADERS"];

/** Names among WATCHED_ENV that the user settings file defines under `env`; names only, never values. */
function settingsEnvNames(): string[] {
  let env: unknown;
  try {
    env = (JSON.parse(readFileSync(userSettingsPath(), "utf8")) as { env?: unknown }).env;
  } catch {
    return []; // missing or broken file: Claude Code reports a broken settings file itself; nothing to warn about here
  }
  return typeof env === "object" && env !== null ? WATCHED_ENV.filter((k) => k in env) : [];
}

export function viewOf(conn: StoredConnection | null, text: string | undefined): ConnectionView {
  const token = conn?.token;
  return {
    mode: conn?.mode ?? "account", configured: conn !== null, baseUrl: conn?.baseUrl ?? null, tokenSet: Boolean(token),
    tokenLast4: token && token.length >= MIN_TAIL_TOKEN_CHARS ? token.slice(-TAIL_CHARS) : null, etag: text === undefined ? "none" : sha256(text),
    envApiKey: Boolean(process.env.ANTHROPIC_API_KEY), settingsEnv: settingsEnvNames(),
  };
}

export function connectionView(): ConnectionView {
  const { text, conn } = load();
  return viewOf(conn, text);
}

/** Removes leftover `<file>.*.tmp` from a crashed write (older than a minute, so a write in flight is safe). */
function sweepStaleTmp(path: string): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}.`;
  for (const name of readdirSync(dir)) {
    const f = join(dir, name);
    if (name.startsWith(prefix) && name.endsWith(".tmp") && Date.now() - statSync(f).mtimeMs > STALE_TMP_MS) rmSync(f, { force: true });
  }
}

function writeAtomic(path: string, data: string): void {
  assertTestWriteSafe(path);
  mkdirSync(dirname(path), { recursive: true, mode: DIR_MODE });
  sweepStaleTmp(path);
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, data, { mode: FILE_MODE });
    chmodSync(tmp, FILE_MODE); // the umask can only narrow the create mode; this makes 0600 certain
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Saves the mode and, for "custom", the URL and token. `token` undefined keeps the saved one, null removes it.
 * `etag` is the one the caller read; a changed file is a 412. Switching to "account" keeps the URL and token for later.
 */
export function saveConnection(input: ConnectionInput, etag: string): ConnectionView {
  const { text, conn } = load();
  if (viewOf(conn, text).etag !== etag) throw new StaleConnectionError();
  if (input.mode !== "account" && input.mode !== "custom") throw bad('mode: expected "account" or "custom"');
  const baseUrl = input.baseUrl === undefined ? conn?.baseUrl : parseBaseUrl(input.baseUrl);
  const token = input.token === undefined ? conn?.token : input.token === null ? undefined : parseToken(input.token);
  if (input.token === undefined && conn?.token) {
    const problem = tokenReuseProblem(baseUrl, conn.baseUrl);
    if (problem) throw bad(problem);
  }
  if (input.mode === "custom" && (!baseUrl || !token)) throw bad("custom API needs both a base URL and a token");
  const next: StoredConnection = { mode: input.mode, ...(baseUrl ? { baseUrl } : {}), ...(token ? { token } : {}) };
  const out = `${JSON.stringify(next, null, 2)}\n`;
  writeAtomic(connectionPath(), out);
  return viewOf(next, out);
}
