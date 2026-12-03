import { CliError } from "../cli.error.ts";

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
