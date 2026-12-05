import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { normalizeMarketUrl } from "./market.fetch.ts";
import { asPublishError, marketAuthed } from "./market.post.ts";
import type { MarketDeps, MarketEntry } from "./market.types.ts";

// One agent-market publish token per market, in <appDir>/market-credentials.json (0600; a guarded secret path, see
// policy.eval.paths.ts). Views carry `set`, `last4` and `handle` only: the token is never returned, logged or put in argv.

export interface MarketCredential {
  token: string;
  /** The market account's handle, read from /v1/me when the token was saved. */
  handle?: string;
  savedAt: string;
}
type CredentialFile = Record<string, MarketCredential>;

/** What the API and CLI show of a token. */
export interface CredentialView { set: boolean; last4: string | null; handle: string | null }

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
/** A token shorter than this shows no tail: four characters would give away too much of it. */
const MIN_TAIL_TOKEN_CHARS = 12;
const TAIL_CHARS = 4;
const TOKEN_MAX = 512;
/** Printable ASCII without spaces: what agent-market issues (`amk_…`), and nothing that could break a header. */
const TOKEN_RE = /^[\x21-\x7e]+$/;

export const credentialsPath = (): string => join(appDir(), "market-credentials.json");

function load(): CredentialFile {
  const path = credentialsPath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new CliError(`cannot read ${path}: ${(err as Error).message}`, 1, "server");
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as CredentialFile;
  } catch {
    throw new CliError(`${path} is not valid JSON; fix or delete it`, 1, "server"); // never echo the content: it holds tokens
  }
}

/**
 * Writes the file through a fresh temp file created exclusively with mode 0600 (`wx`: an existing path, symlink included,
 * is refused rather than followed), then renamed over the target (a symlink there is replaced, never written through).
 */
function save(file: CredentialFile): void {
  const path = credentialsPath();
  assertTestWriteSafe(path);
  if (!Object.keys(file).length) return rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true, mode: DIR_MODE });
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const fd = openSync(tmp, "wx", FILE_MODE);
    try {
      writeSync(fd, `${JSON.stringify(file, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(tmp, FILE_MODE); // the umask can only narrow the create mode; this makes 0600 certain
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** A token as typed or piped: trimmed; refused when empty, too long or holding spaces or control characters. */
export function parseMarketToken(raw: unknown): string {
  const token = typeof raw === "string" ? raw.trim() : "";
  if (!token) throw new CliError("token: paste the publish token from the market's Settings > Tokens");
  if (token.length > TOKEN_MAX || !TOKEN_RE.test(token)) throw new CliError("token: not a market token (no spaces, at most 512 characters)");
  return token;
}

const viewOf = (c: MarketCredential | undefined): CredentialView => ({
  set: Boolean(c), last4: c && c.token.length >= MIN_TAIL_TOKEN_CHARS ? c.token.slice(-TAIL_CHARS) : null, handle: c?.handle ?? null,
});

/** The stored credential of `marketUrl`, or undefined. For the publish code only: never hand it to a view. */
export const readMarketCredential = (marketUrl: string): MarketCredential | undefined => load()[normalizeMarketUrl(marketUrl)];

export const marketTokenView = (marketUrl: string): CredentialView => viewOf(readMarketCredential(marketUrl));

/** The token of `market`, or a CliError ("no-token") telling the owner how to add one. */
export function requireMarketToken(market: Pick<MarketEntry, "url" | "name">): MarketCredential {
  const c = readMarketCredential(market.url);
  if (!c) throw new CliError(`no publish token for ${market.name}; add the token from the market's Settings > Tokens first`, 1, "invalid", "no-token");
  return c;
}

/** Saves `token` for `marketUrl` (replacing any earlier one) with the handle it belongs to. */
export function saveMarketToken(marketUrl: string, token: string, handle?: string, now = new Date()): CredentialView {
  const file = load();
  const c: MarketCredential = { token: parseMarketToken(token), ...(handle ? { handle } : {}), savedAt: now.toISOString() };
  save({ ...file, [normalizeMarketUrl(marketUrl)]: c });
  return viewOf(c);
}

/** Forgets the token of `marketUrl`; true when there was one. */
export function removeMarketToken(marketUrl: string): boolean {
  const file = load();
  const key = normalizeMarketUrl(marketUrl);
  if (!Object.hasOwn(file, key)) return false;
  delete file[key];
  save(file);
  return true;
}

/** Checks `token` against the market (GET /v1/me) and saves it with the account's handle; a refused token is not saved. */
export async function connectMarketToken(market: MarketEntry, raw: string, deps: MarketDeps = {}): Promise<CredentialView> {
  const token = parseMarketToken(raw);
  const { json } = await marketAuthed(market.url, "/v1/me", { token, deps }).catch((err) => {
    throw asPublishError(err, `check the token on ${market.name}`);
  });
  const handle = (json as { handle?: unknown } | undefined)?.handle;
  if (typeof handle !== "string" || !handle) throw new CliError(`${market.name}: /v1/me returned no handle`, 1, "conflict");
  return saveMarketToken(market.url, token, handle, deps.now?.());
}
