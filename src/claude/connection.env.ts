import { CliError } from "../cli.error.ts";
import { readConnection, type StoredConnection } from "./connection.store.ts";

/** Variables that decide where Claude Code sends requests and how it signs them. */
export const CONNECTION_ENV_NAMES = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

type Env = Record<string, string | undefined>;

/**
 * The child env for a saved connection. Never configured (null) = unchanged. "account" drops the three variables so the
 * child uses the Claude login. "custom" drops them and sets the proxy URL and token; ANTHROPIC_API_KEY goes too, so the
 * owner's real key is never sent to the proxy. Pure; the input is not modified.
 */
export function connectionEnv(env: Env, conn: StoredConnection | null): Env {
  if (!conn) return env;
  const out: Env = { ...env };
  for (const k of CONNECTION_ENV_NAMES) delete out[k];
  if (conn.mode === "custom") {
    if (!conn.baseUrl || !conn.token) throw new CliError("claude-connection.json: custom API needs baseUrl and token; fix it on the Claude page", 1, "conflict");
    out.ANTHROPIC_BASE_URL = conn.baseUrl;
    out.ANTHROPIC_AUTH_TOKEN = conn.token;
  }
  return out;
}

/** `connectionEnv` with the saved file, read at every spawn so a change applies to the next child. */
export const withConnection = (env: Env): Env => connectionEnv(env, readConnection());
