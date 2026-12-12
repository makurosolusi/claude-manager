import { fingerprint } from "../claude/connection.fingerprint.ts";
import { loadList, writeList } from "../claude/connection.store.ts";
import type { ConnEntry, Fingerprint } from "../claude/connections.types.ts";
import { CliError } from "../cli.error.ts";
import type { ConnectionsPort, Env } from "./connections.port.ts";

// The host's own inherited credentials (shell, launchd): chats never use them (connection.env.ts `stripInherited`), so the
// owner sees them by fingerprint and can move the token into the list in one click. Values never leave this file.

/** Where a token from the host env is sent when the env names no base URL. */
export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const TOKEN_NAMES = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

/** One credential in the host env: its name, masked fingerprint and the base URL's host (no path, no credentials). */
export interface HostEnvFound { name: string; fp: Fingerprint; baseUrlHost?: string }

const hostOf = (url: string | undefined): string | undefined => {
  if (!url) return undefined;
  try {
    return new URL(url).host;
  } catch {
    return "(not a URL)"; // shown as is: the owner fixes the variable, nothing is sent anywhere
  }
};

/** The credentials the host env holds (fingerprints only). */
export function hostEnvFound(env: Env): HostEnvFound[] {
  const baseUrlHost = hostOf(env.ANTHROPIC_BASE_URL);
  return TOKEN_NAMES.flatMap((name) => (env[name] ? [{ name, fp: fingerprint(env[name]!), ...(baseUrlHost ? { baseUrlHost } : {}) }] : []));
}

/** Host-env credentials no listed entry carries (by fingerprint): chats ignore them, the owner can move them. */
export function hostEnvUnlisted(env: Env, port: ConnectionsPort): HostEnvFound[] {
  const listed = new Set(port.list().entries.map((e) => port.fp(e)));
  return hostEnvFound(env).filter((f) => !listed.has(f.fp));
}

/** Names of host-env credentials no listed entry carries. */
export const hostEnvIgnored = (env: Env, port: ConnectionsPort): string[] => hostEnvUnlisted(env, port).map((f) => f.name);

/**
 * The owner's "Move to Connections": a token entry from the host env's ANTHROPIC_AUTH_TOKEN and ANTHROPIC_BASE_URL
 * (Anthropic's API when unset), appended to the list (backup first). 409 without a token, for an API key alone (it is
 * sent as x-api-key, which a token entry cannot do: add it by hand), or when the token is already listed.
 */
export function importHostEnv(env: Env, now = new Date()): { id: string; name: string; fp: Fingerprint } {
  const token = env.ANTHROPIC_AUTH_TOKEN;
  if (!token) {
    throw new CliError(env.ANTHROPIC_API_KEY
      ? "the host env has only ANTHROPIC_API_KEY; an API key can't become a token connection, add it by hand in Settings › Claude › Connections"
      : "the host env has no ANTHROPIC_AUTH_TOKEN to move", 1, "conflict");
  }
  const { list, etag } = loadList();
  const fp = fingerprint(token);
  const dup = list.entries.find((e) => e.token && fingerprint(e.token) === fp);
  if (dup) throw new CliError(`that token is already listed as ${dup.name}`, 1, "conflict");
  const entry: ConnEntry = { id: crypto.randomUUID(), name: "Host environment", kind: "token", baseUrl: env.ANTHROPIC_BASE_URL || DEFAULT_ANTHROPIC_BASE_URL, token, tokenSetAt: now.toISOString() };
  writeList({ ...list, setAt: now.toISOString(), source: "ui", entries: [...list.entries, entry] }, etag);
  return { id: entry.id, name: entry.name, fp };
}
