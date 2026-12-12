import { CliError } from "../cli.error.ts";
import { MIN_TAIL_TOKEN_CHARS } from "./connection.fingerprint.ts";
import { parseBaseUrl, parseToken, tokenReuseProblem } from "./connection.parse.ts";
import { loadList, MIGRATED_LOGIN_ID, MIGRATED_TOKEN_ID, writeList } from "./connection.store.ts";
import { pickConnection, tryOrder } from "./connections.pick.ts";
import { settingsEnvFindings } from "./connections.settings.ts";
import { readState } from "./connections.state.ts";
import type { ConnEntry, ConnList } from "./connections.types.ts";

// Compatibility for callers of the single-connection API (claude.auth*, oneshot, host spawns, the old card and tests)
// until they move to the list (T2 host, T3 web). Remove with the last caller.

export type ConnectionMode = "account" | "custom";
export interface StoredConnection { mode: ConnectionMode; baseUrl?: string; token?: string }
/** The old card's view; never the token. */
export interface ConnectionView { mode: ConnectionMode; configured: boolean; baseUrl: string | null; tokenSet: boolean; tokenLast4: string | null; etag: string; envApiKey: boolean; settingsEnv: string[] }
export interface ConnectionInput { mode: unknown; baseUrl?: unknown; token?: unknown }

const storedOf = (e: ConnEntry): StoredConnection =>
  e.kind === "login" ? { mode: "account" } : { mode: "custom", ...(e.baseUrl ? { baseUrl: e.baseUrl } : {}), ...(e.token ? { token: e.token } : {}) };

/** The entry the next spawn would use (the first in try order when none is usable), or null with an empty list. */
function nextEntry(list: ConnList): ConnEntry | null {
  if (!list.entries.length) return null;
  return pickConnection(list, readState()).entry ?? tryOrder(list)[0]!;
}

/** The connection the next spawn uses, in the v1 shape; null when the list is empty (children inherit the env). */
export const readConnection = (): StoredConnection | null => {
  const e = nextEntry(loadList().list);
  return e ? storedOf(e) : null;
};

/** The old card's view of the next connection. */
export function connectionView(): ConnectionView {
  const { list, etag } = loadList();
  const e = nextEntry(list);
  const token = e?.token;
  return {
    mode: e?.kind === "token" ? "custom" : "account", configured: e !== null, baseUrl: e?.baseUrl ?? null, tokenSet: Boolean(token),
    tokenLast4: token && token.length >= MIN_TAIL_TOKEN_CHARS ? token.slice(-4) : null, etag,
    envApiKey: Boolean(process.env.ANTHROPIC_API_KEY), settingsEnv: settingsEnvFindings(null).flatMap((f) => f.names),
  };
}

/** Saves a one-entry list from the v1 input ("custom" = token entry "Default", "account" = login); `token` undefined keeps it. */
export function saveConnection(input: ConnectionInput, etag: string, now = new Date()): ConnectionView {
  const { list } = loadList();
  const at = now.toISOString();
  if (input.mode !== "account" && input.mode !== "custom") throw new CliError('mode: expected "account" or "custom"');
  let entry: ConnEntry = { id: MIGRATED_LOGIN_ID, name: "Claude login", kind: "login", tokenSetAt: at };
  if (input.mode === "custom") {
    const old = list.entries.find((e) => e.kind === "token");
    const baseUrl = parseBaseUrl(input.baseUrl ?? old?.baseUrl);
    if (input.token === undefined && old) {
      const problem = tokenReuseProblem(baseUrl, old.baseUrl);
      if (problem) throw new CliError(problem);
    }
    const token = parseToken(input.token ?? old?.token);
    entry = { id: old?.id ?? MIGRATED_TOKEN_ID, name: old?.name ?? "Default", kind: "token", baseUrl, token, tokenSetAt: input.token === undefined ? (old?.tokenSetAt ?? at) : at };
  }
  writeList({ version: 2, mode: "auto", setAt: at, source: "ui", entries: [entry] }, etag);
  return connectionView();
}
