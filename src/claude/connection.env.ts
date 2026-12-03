import { CliError } from "../cli.error.ts";
import { readConnection, type StoredConnection } from "./connection.store.ts";

/** Variables that redirect or re-sign requests; both modes drop them. */
export const ROUTING_ENV_NAMES = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"] as const;
/** Also dropped for a custom endpoint, so the owner's real key is never sent to it. */
export const CUSTOM_ONLY_DROP = "ANTHROPIC_API_KEY";

type Env = Record<string, string | undefined>;

/**
 * The child env for a saved connection. Never configured (null) = unchanged. "account" drops the routing variables
 * (base URL, auth token, custom headers, Bedrock, Vertex) so the child uses the Claude login; ANTHROPIC_API_KEY is
 * kept, as the owner may rely on it (the page says so when it is set). "custom" drops them and ANTHROPIC_API_KEY too,
 * then sets the proxy URL and token. Pure; the input is not modified.
 */
export function connectionEnv(env: Env, conn: StoredConnection | null): Env {
  if (!conn) return env;
  const out: Env = { ...env };
  for (const k of ROUTING_ENV_NAMES) delete out[k];
  if (conn.mode === "custom") delete out[CUSTOM_ONLY_DROP];
  if (conn.mode === "custom") {
    if (!conn.baseUrl || !conn.token) throw new CliError("claude-connection.json: custom API needs baseUrl and token; fix it on the Claude page", 1, "conflict");
    out.ANTHROPIC_BASE_URL = conn.baseUrl;
    out.ANTHROPIC_AUTH_TOKEN = conn.token;
  }
  return out;
}

/** `connectionEnv` with the saved file, read at every spawn so a change applies to the next child. */
export const withConnection = (env: Env): Env => connectionEnv(env, readConnection());
