import { CliError } from "../cli.error.ts";
import { readConnection, type StoredConnection } from "./connection.store.ts";
import type { ConnEntry } from "./connections.types.ts";

/** Variables that redirect or re-sign requests; both modes drop them. */
export const ROUTING_ENV_NAMES = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"] as const;
/** Also dropped for a token entry, so the owner's real key is never sent to a proxy. */
export const CUSTOM_ONLY_DROP = "ANTHROPIC_API_KEY";

type Env = Record<string, string | undefined>;

/**
 * The child env for one list entry. Routing variables (base URL, auth token, custom headers, Bedrock, Vertex) are dropped
 * so only a registered connection is ever used; a login entry keeps ANTHROPIC_API_KEY (the owner may rely on it, the page
 * says so), a token entry drops it too and sets its proxy URL and token. Pure; the input is not modified.
 */
export function entryEnv(env: Env, e: ConnEntry): Env {
  const out: Env = { ...env };
  for (const k of ROUTING_ENV_NAMES) delete out[k];
  if (e.kind === "login") return out;
  delete out[CUSTOM_ONLY_DROP];
  if (!e.baseUrl || !e.token) throw new CliError(`claude-connection.json: connection "${e.name}" needs a base URL and a token; fix it in Settings › Claude › Connections`, 1, "conflict");
  out.ANTHROPIC_BASE_URL = e.baseUrl;
  out.ANTHROPIC_AUTH_TOKEN = e.token;
  return out;
}

/** Compatibility (v1 shape; host spawns move to entryEnv): null = unchanged env, "account" = login, "custom" = token. */
export function connectionEnv(env: Env, conn: StoredConnection | null): Env {
  if (!conn) return env;
  const e: ConnEntry = conn.mode === "custom"
    ? { id: "v1", name: "Default", kind: "token", ...(conn.baseUrl ? { baseUrl: conn.baseUrl } : {}), ...(conn.token ? { token: conn.token } : {}), tokenSetAt: "" }
    : { id: "v1", name: "Claude login", kind: "login", tokenSetAt: "" };
  return entryEnv(env, e);
}

/** Compatibility: `connectionEnv` with the entry the next spawn would pick, read at every spawn. */
export const withConnection = (env: Env): Env => connectionEnv(env, readConnection());
