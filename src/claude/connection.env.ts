import { CliError } from "../cli.error.ts";
import type { ConnEntry } from "./connections.types.ts";
import { CONNECTION_ENV_NAMES } from "./connection.env.names.ts";

/**
 * Credentials and routing a child must never inherit from the host's own env (shell, launchd, project .env): only a
 * listed connection sets them (owner rule; the noc-1 case was an expired shell token outliving the saved one). Other
 * settings (Bedrock, Vertex, custom headers) are the owner's machine setup and pass through.
 */
export const INHERITED_CREDENTIAL_NAMES = CONNECTION_ENV_NAMES;

type Env = Record<string, string | undefined>;

/** `env` without INHERITED_CREDENTIAL_NAMES. Pure; the input is not modified. */
export function stripInherited(env: Env): Env {
  const out: Env = { ...env };
  for (const k of INHERITED_CREDENTIAL_NAMES) delete out[k];
  return out;
}

/** The env asks Claude Code for Bedrock or Vertex: the list's base URL and token are then not what it uses. */
export const cloudRouted = (env: Env): boolean => ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"].some((k) => !!env[k] && env[k] !== "0");

/**
 * The child env for one list entry: inherited credentials dropped (`stripInherited`), then a token entry's proxy URL and
 * token; a login entry adds nothing (the Claude login). Pure; the input is not modified.
 */
export function entryEnv(env: Env, e: ConnEntry): Env {
  const out = stripInherited(env);
  if (e.kind === "login") return out;
  if (!e.baseUrl || !e.token) throw new CliError(`claude-connection.json: connection "${e.name}" needs a base URL and a token; fix it in Settings › Claude › Connections`, 1, "conflict");
  out.ANTHROPIC_BASE_URL = e.baseUrl;
  out.ANTHROPIC_AUTH_TOKEN = e.token;
  return out;
}
