import { CliError } from "../cli.error.ts";
import type { ConnApi, TierModels } from "./connections.types.ts";

// Pure input checks for the connection; also used by the Claude page, so no node: imports here.

export const MAX_URL_CHARS = 2048;
export const MAX_TOKEN_BYTES = 4096;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const bad = (message: string) => new CliError(message);

/** A normalised https (or http on this machine) base URL without credentials, query or trailing slash; 400 otherwise. */
export function parseBaseUrl(v: unknown): string {
  if (typeof v !== "string" || !v.trim() || v.length > MAX_URL_CHARS) throw bad("baseUrl: expected a URL like https://proxy.example.com");
  let u: URL;
  try {
    u = new URL(v.trim());
  } catch {
    throw bad("baseUrl: not a valid URL; use https://host");
  }
  if (u.username || u.password) throw bad("baseUrl: put the token in the token field, not in the URL");
  if (u.search || u.hash) throw bad("baseUrl: no query or fragment");
  const local = LOCAL_HOSTS.has(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw bad("baseUrl: use https (http is only allowed for localhost)");
  return u.toString().replace(/[/?#]+$/, "");
}

/** A token with no spaces or control characters, at most MAX_TOKEN_BYTES; the message never quotes it. */
export function parseToken(v: unknown): string {
  if (typeof v !== "string" || !v) throw bad("token: expected the auth token");
  if (Buffer.byteLength(v) > MAX_TOKEN_BYTES) throw bad(`token: at most ${MAX_TOKEN_BYTES} bytes`);
  if (/[\s\u0000-\u001f\u007f]/.test(v)) throw bad("token: must not contain spaces or control characters");
  return v;
}

const TIERS = ["opus", "sonnet", "haiku"] as const;
const MAX_MODEL_CHARS = 200;

/** `v` as a ConnApi, or undefined when it is not one. */
export const apiOf = (v: unknown): ConnApi | undefined => (v === "anthropic" || v === "openai" ? v : undefined);

/** `v` as a tier map when it is an object with only opus/sonnet/haiku keys of 1-200 characters without whitespace or control characters; else undefined. */
export function modelsOf(v: unknown): TierModels | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const out: TierModels = {};
  for (const [k, m] of Object.entries(v)) {
    if (!(TIERS as readonly string[]).includes(k) || typeof m !== "string" || !m || m.length > MAX_MODEL_CHARS || /[\s\u0000-\u001f\u007f]/.test(m)) return undefined;
    out[k as (typeof TIERS)[number]] = m;
  }
  return out;
}

/** The api of a PUT body; 400 naming the field otherwise. */
export function parseApi(v: unknown): ConnApi {
  const api = apiOf(v);
  if (!api) throw bad('api: expected "anthropic" or "openai"');
  return api;
}

/** The tier map of a PUT body; 400 naming the field otherwise. */
export function parseModels(v: unknown): TierModels {
  const models = modelsOf(v);
  if (!models) throw bad(`models: expected an object with opus, sonnet or haiku names of 1 to ${MAX_MODEL_CHARS} characters, no spaces`);
  return models;
}

/** The host (with port) of a base URL; "" when it is not a URL. A different host means a different party receives the token. */
export function hostOf(url: string | null | undefined): string {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return ""; // a stored URL that no longer parses never matches anything
  }
}

/** Why a saved token may not be reused with `baseUrl`, or null: the host changed, so the token must be typed again. */
export function tokenReuseProblem(baseUrl: string | undefined, savedUrl: string | undefined): string | null {
  return baseUrl && hostOf(baseUrl) !== hostOf(savedUrl) ? "token: the base URL's host changed; enter the token again" : null;
}
